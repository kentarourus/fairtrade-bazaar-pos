import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  AuditLogEntry,
  BazaarSettings,
  BazaarWorkspaceSummary,
  CashCountRecord,
  OutboxEntry,
  Product,
  SaleItem,
  SaleRecord,
} from '../types';
import { DEFAULT_SETTINGS } from '../data/presets';
import { getBusinessDateString } from './csv';
import { normalizeJan } from './jan';

/**
 * 売上明細の1商品に対応するマスタ商品を多キー（ID → JAN → 商品番号 → 商品名+種類 → 商品名）で照合する。
 * スプレッドシート経由で読み込まれた売上（productId に品番や商品名が入っているケース）でも確実に一致させる。
 */
export function findMatchingProductForSaleItem(
  products: Product[],
  item: Pick<SaleItem, 'productId' | 'jan' | 'productCode' | 'name' | 'variant'>
): Product | undefined {
  if (!products.length) return undefined;
  const pid = (item.productId || '').trim();
  if (pid) {
    const byId = products.find((p) => p.id === pid);
    if (byId) return byId;
  }
  const jan = normalizeJan(item.jan || '');
  if (jan) {
    const byJan = products.find((p) => normalizeJan(p.jan || '') === jan);
    if (byJan) return byJan;
  }
  const code = (item.productCode || '').trim();
  if (code) {
    const byCode = products.find((p) => (p.productCode || '').trim() === code);
    if (byCode) return byCode;
  }
  if (pid) {
    const byPidCode = products.find((p) => (p.productCode || '').trim() === pid);
    if (byPidCode) return byPidCode;
    const byPidJan = products.find((p) => {
      const pJan = normalizeJan(p.jan || '');
      return Boolean(pJan && pJan === normalizeJan(pid));
    });
    if (byPidJan) return byPidJan;
  }
  const name = (item.name || '').trim();
  const variant = (item.variant || '').trim();
  if (name) {
    const byNameVariant = products.find(
      (p) => p.name.trim() === name && (p.variant || '').trim() === variant
    );
    if (byNameVariant) return byNameVariant;
    const byName = products.find((p) => p.name.trim() === name);
    if (byName) return byName;
  }
  if (pid) {
    const byPidName = products.find((p) => p.name.trim() === pid);
    if (byPidName) return byPidName;
  }
  return undefined;
}

interface PosDbSchema extends DBSchema {
  products: {
    key: string;
    value: Product;
    indexes: { 'by-jan': string };
  };
  sales: {
    key: string;
    value: SaleRecord;
    indexes: { 'by-timestamp': number };
  };
  outbox: {
    key: string;
    value: OutboxEntry;
    indexes: { 'by-created': number };
  };
  cashCounts: {
    key: string;
    value: CashCountRecord;
    indexes: { 'by-date': string };
  };
  auditLogs: {
    key: string;
    value: AuditLogEntry;
    indexes: { 'by-timestamp': number };
  };
  meta: {
    key: string;
    value: unknown;
  };
}

export const SINGLE_WORKSPACE_ID = 'default';

const LEGACY_DB_NAME = 'fairtrade-bazaar-pos';
const DB_VERSION = 2;
const WORKSPACES_REGISTRY_KEY = 'ftbpos.workspaces.v1';
const ACTIVE_WORKSPACE_KEY = 'ftbpos.activeWorkspaceId.v1';
const PRE_RESTORE_SNAPSHOT_KEY = 'ftbpos.preRestoreSnapshot.v1';

let activeWorkspaceId = SINGLE_WORKSPACE_ID;
const dbCache = new Map<string, Promise<IDBPDatabase<PosDbSchema>>>();

function storageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  } catch {
    // ignore quota / storage restrictions
  }
}

export function getActiveWorkspaceId(): string {
  const stored = storageGet(ACTIVE_WORKSPACE_KEY);
  if (stored && stored.trim()) {
    activeWorkspaceId = stored.trim();
  }
  return activeWorkspaceId;
}

export function setActiveWorkspaceId(workspaceId: string): void {
  activeWorkspaceId = workspaceId.trim() || 'default';
  storageSet(ACTIVE_WORKSPACE_KEY, activeWorkspaceId);
}

export function listSavedWorkspaces(): BazaarWorkspaceSummary[] {
  const raw = storageGet(WORKSPACES_REGISTRY_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as BazaarWorkspaceSummary[];
    if (!Array.isArray(parsed)) return [];
    return parsed.sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
  } catch {
    return [];
  }
}

export function upsertSavedWorkspace(summary: BazaarWorkspaceSummary): void {
  storageSet(WORKSPACES_REGISTRY_KEY, JSON.stringify([summary]));
}

export function removeSavedWorkspaceEntry(workspaceId: string): void {
  const next = listSavedWorkspaces().filter((w) => w.id !== workspaceId);
  storageSet(WORKSPACES_REGISTRY_KEY, JSON.stringify(next));
}

function resolveDbName(workspaceId = getActiveWorkspaceId()): string {
  if (!workspaceId || workspaceId === 'default') return LEGACY_DB_NAME;
  return `${LEGACY_DB_NAME}::${workspaceId}`;
}

export async function closeAllDbConnections(): Promise<void> {
  for (const [, p] of dbCache.entries()) {
    try {
      const db = await p;
      db.close();
    } catch {
      // ignore
    }
  }
  dbCache.clear();
}

function getDb(workspaceId = getActiveWorkspaceId()): Promise<IDBPDatabase<PosDbSchema>> {
  const dbName = resolveDbName(workspaceId);
  const cached = dbCache.get(dbName);
  if (cached) return cached;

  const promise = openDB<PosDbSchema>(dbName, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains('products')) {
        const pStore = db.createObjectStore('products', { keyPath: 'id' });
        pStore.createIndex('by-jan', 'jan', { unique: false });
      }
      if (!db.objectStoreNames.contains('sales')) {
        const sStore = db.createObjectStore('sales', { keyPath: 'id' });
        sStore.createIndex('by-timestamp', 'timestamp', { unique: false });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        const oStore = db.createObjectStore('outbox', { keyPath: 'id' });
        oStore.createIndex('by-created', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('cashCounts')) {
        const cStore = db.createObjectStore('cashCounts', { keyPath: 'id' });
        cStore.createIndex('by-date', 'businessDate', { unique: false });
      }
      if (!db.objectStoreNames.contains('auditLogs')) {
        const aStore = db.createObjectStore('auditLogs', { keyPath: 'id' });
        aStore.createIndex('by-timestamp', 'timestamp', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta');
      }
    },
  });

  dbCache.set(dbName, promise);
  return promise;
}

function hydrateProduct(p: Product): Product {
  return {
    ...p,
    company: p.company || 'その他',
    group: p.group || p.category || 'その他',
    variant: p.variant ?? '',
    costPrice: p.costPrice !== undefined ? Math.max(0, Math.round(Number(p.costPrice) || 0)) : undefined,
  };
}

function hydrateSale(s: SaleRecord): SaleRecord {
  return {
    ...s,
    registerId: s.registerId || 'R1',
    operatorName: s.operatorName || '担当A',
    businessDate: s.businessDate || getBusinessDateString(s.timestamp),
    items: (s.items || []).map((i) => ({
      ...i,
      company: i.company || 'その他',
      group: i.group || i.category || 'その他',
      variant: i.variant ?? '',
    })),
  };
}

function sortProductsList(list: Product[]): Product[] {
  return list.sort((a, b) => {
    const ka = `${a.company}|${a.group}|${a.variant || a.name}`;
    const kb = `${b.company}|${b.group}|${b.variant || b.name}`;
    return ka.localeCompare(kb, 'ja');
  });
}

export async function dbGetAllProducts(workspaceId?: string): Promise<Product[]> {
  const db = await getDb(workspaceId);
  const list = (await db.getAll('products')).map(hydrateProduct);
  return sortProductsList(list);
}

export async function dbPutProduct(product: Product, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.put('products', hydrateProduct(product));
}

export async function dbPutProducts(
  products: Product[],
  replace = false,
  workspaceId?: string
): Promise<void> {
  const db = await getDb(workspaceId);
  const tx = db.transaction('products', 'readwrite');
  if (replace) await tx.store.clear();
  for (const product of products) {
    await tx.store.put(hydrateProduct(product));
  }
  await tx.done;
}

// Read and reconcile inside one transaction, including edits made during a network request.
export async function dbReconcileProducts(
  reconcile: (current: Product[], pending: OutboxEntry[]) => Product[], workspaceId?: string
) {
  const db = await getDb(workspaceId);
  const tx = db.transaction(['products', 'outbox'], 'readwrite');
  const store = tx.objectStore('products');
  const current = await store.getAll();
  const next = reconcile(current, await tx.objectStore('outbox').getAll());
  const ids = new Set(next.map(p => p.id));
  for (const p of current) if (!ids.has(p.id)) await store.delete(p.id);
  for (const p of next) await store.put(hydrateProduct(p));
  await tx.done;
  return next;
}

export async function dbClearProductJans(sync: boolean, workspaceId?: string) {
  const db = await getDb(workspaceId);
  const tx = db.transaction(['products', 'outbox'], 'readwrite');
  const products = tx.objectStore('products');
  const pending: OutboxEntry[] = [];
  const changed: Product[] = [];
  const now = Date.now();
  for (const original of await products.getAll()) {
    if (!original.jan) continue;
    const product: Product = { ...original, jan: '', janSource: 'pages', updatedAt: Math.max(now, original.updatedAt + 1) };
    await products.put(product);
    changed.push(product);
    if (sync) {
      const entry: OutboxEntry = {
        id: 'ob-jan-' + crypto.randomUUID(), action: 'upsertProduct', entityId: product.id,
        payload: { product }, baseUpdatedAt: original.updatedAt, createdAt: now,
        retryCount: 0, nextRetryAt: 0,
      };
      await tx.objectStore('outbox').put(entry);
      pending.push(entry);
    }
  }
  await tx.done;
  return { changed, pending };
}

export async function dbDeleteProduct(id: string, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.delete('products', id);
}

export async function dbClearProducts(workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.clear('products');
}

export async function dbGetAllSales(workspaceId?: string): Promise<SaleRecord[]> {
  const db = await getDb(workspaceId);
  const list = (await db.getAll('sales')).map(hydrateSale);
  return list.sort((a, b) => b.timestamp - a.timestamp);
}

export async function dbPutSale(sale: SaleRecord, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.put('sales', hydrateSale(sale));
}

// A delayed receipt must never overwrite a cancellation or recreate a deleted sale.
export async function dbMarkSalesSynced(sent: Map<string, SaleRecord['status']>, now: number, workspaceId?: string) {
  const db = await getDb(workspaceId);
  const tx = db.transaction('sales', 'readwrite');
  for (const [id, status] of sent) {
    const current = await tx.store.get(id);
    if (current && current.status === status && !current.sheetSynced) {
      await tx.store.put({...current, sheetSynced: true, sheetSyncedAt: now});
    }
  }
  await tx.done;
}

export async function dbPutSales(sales: SaleRecord[], workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  const tx = db.transaction('sales', 'readwrite');
  for (const sale of sales) {
    await tx.store.put(hydrateSale(sale));
  }
  await tx.done;
}

export async function dbClearSales(workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.clear('sales');
}

/**
 * Atomically executes receipt numbering (prefixed with registerId, e.g. R1-0001),
 * stock verification & deduction, and sale persistence inside a single IndexedDB transaction.
 */
export async function dbCommitSaleAtomic(
  params: {
    items: SaleRecord['items'];
    totalAmount: number;
    receivedAmount: number;
    changeAmount: number;
    countries: string[];
    impactMessage: string;
    timestamp: number;
    businessDate: string;
    registerId?: string;
    operatorName?: string;
  },
  workspaceId?: string,
  queueSale = false
): Promise<{ sale: SaleRecord; products: Product[]; pending?: OutboxEntry }> {
  const db = await getDb(workspaceId);
  const tx = db.transaction(['products', 'sales', 'meta', 'outbox'], 'readwrite');
  const pStore = tx.objectStore('products');
  const sStore = tx.objectStore('sales');
  const mStore = tx.objectStore('meta');

  const [allProductsRaw, existingSeq, existingSalesCount] = await Promise.all([
    pStore.getAll(),
    mStore.get('receiptSeq') as Promise<number | undefined>,
    sStore.count(),
  ]);

  const allProducts = allProductsRaw.map(hydrateProduct);
  const prodById = new Map(allProducts.map((p) => [p.id, p]));

  const qtyById = new Map<string, number>();
  for (const item of params.items) {
    qtyById.set(item.productId, (qtyById.get(item.productId) ?? 0) + item.quantity);
  }

  for (const [productId, reqQty] of qtyById.entries()) {
    const prod = prodById.get(productId);
    if (!prod || prod.stock < reqQty) {
      const name =
        prod?.name ?? params.items.find((i) => i.productId === productId)?.name ?? productId;
      await tx.done;
      throw new Error(`「${name}」の在庫が不足しています`);
    }
  }

  const nextSeq = Math.max(existingSeq ?? 0, existingSalesCount) + 1;
  const regPrefix = (params.registerId || 'R1').replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'R1';
  const receiptNo = `${regPrefix}-${String(nextSeq).padStart(4, '0')}`;

  const sale: SaleRecord = hydrateSale({
    id: `sale-${params.timestamp}-${regPrefix}-${nextSeq}-${Math.random().toString(36).slice(2, 6)}`,
    receiptNo,
    registerId: regPrefix,
    operatorName: params.operatorName || '担当A',
    timestamp: params.timestamp,
    businessDate: params.businessDate,
    items: params.items,
    totalAmount: params.totalAmount,
    receivedAmount: params.receivedAmount,
    changeAmount: params.changeAmount,
    status: 'completed',
    countries: params.countries,
    impactMessage: params.impactMessage,
    sheetSynced: false,
  });

  const updatedProducts: Product[] = [];
  for (const prod of allProducts) {
    const qty = qtyById.get(prod.id);
    if (qty) {
      const updated: Product = {
        ...prod,
        stock: Math.max(0, prod.stock - qty),
        updatedAt: params.timestamp,
      };
      await pStore.put(updated);
      updatedProducts.push(updated);
    } else {
      updatedProducts.push(prod);
    }
  }

  await sStore.put(sale);
  await mStore.put(nextSeq, 'receiptSeq');
  let pending: OutboxEntry | undefined;
  if (queueSale) {
    const products = updatedProducts.filter(p => qtyById.has(p.id)).map(({imageDataUrl, ...p}) => p);
    pending = {
      id: 'ob-' + sale.id, action: 'recordSale', entityId: sale.id, payload: {sale, products},
      createdAt: Date.now(), retryCount: 0, nextRetryAt: 0,
    };
    await tx.objectStore('outbox').add(pending);
  }
  await tx.done;

  return { sale, pending, products: sortProductsList(updatedProducts) };
}

/**
 * Atomically marks a completed sale as cancelled and restores product stock
 * inside a single IndexedDB readwrite transaction (prevents double-cancellation).
 */
export async function dbCancelSaleAtomic(
  saleId: string,
  cancelledAt: number,
  cancelledBy?: string,
  workspaceId?: string
): Promise<{ sale: SaleRecord; products: Product[]; restoredProductIds: string[] } | null> {
  const db = await getDb(workspaceId);
  const tx = db.transaction(['products', 'sales'], 'readwrite');
  const pStore = tx.objectStore('products');
  const sStore = tx.objectStore('sales');

  const existingRaw = await sStore.get(saleId);
  if (!existingRaw) {
    await tx.done;
    return null;
  }
  const existing = hydrateSale(existingRaw);
  if (existing.status === 'cancelled') {
    await tx.done;
    return null;
  }

  const updatedSale: SaleRecord = {
    ...existing,
    status: 'cancelled',
    cancelledAt,
    cancelledBy: cancelledBy || existing.operatorName,
    sheetSynced: false,
  };

  const allProducts = (await pStore.getAll()).map(hydrateProduct);
  const restoreMap = new Map<string, number>();
  for (const item of existing.items) {
    const matched = findMatchingProductForSaleItem(allProducts, item);
    const targetId = matched ? matched.id : item.productId;
    restoreMap.set(targetId, (restoreMap.get(targetId) ?? 0) + item.quantity);
  }

  const updatedProducts: Product[] = [];
  const restoredProductIds: string[] = [];

  for (const prod of allProducts) {
    const addBack = restoreMap.get(prod.id);
    if (addBack) {
      const updated: Product = {
        ...prod,
        stock: prod.stock + addBack,
        updatedAt: cancelledAt,
      };
      await pStore.put(updated);
      updatedProducts.push(updated);
      restoredProductIds.push(prod.id);
    } else {
      updatedProducts.push(prod);
    }
  }

  await sStore.put(updatedSale);
  await tx.done;

  return {
    sale: updatedSale,
    products: sortProductsList(updatedProducts),
    restoredProductIds,
  };
}

/**
 * Atomically restores products, sales, settings (and optional cashCounts) inside a
 * single IndexedDB transaction. Any error automatically aborts and rolls back all changes!
 * Also stores a pre-restore snapshot for manual recovery if desired.
 */
export async function dbRestoreBackupAtomic(
  data: {
    settings?: BazaarSettings;
    products: Product[];
    sales: SaleRecord[];
    cashCounts?: CashCountRecord[];
  },
  workspaceId?: string
): Promise<{ products: Product[]; sales: SaleRecord[]; settings?: BazaarSettings }> {
  if (!Array.isArray(data.products) || !Array.isArray(data.sales)) {
    throw new Error('バックアップデータが不正です（products / sales が配列ではありません）。');
  }
  for (const p of data.products) {
    if (!p || typeof p.id !== 'string' || !p.id.trim() || typeof p.name !== 'string' || !p.name.trim()) {
      throw new Error('バックアップ内の商品データに必須項目（id / name）が欠けています。復元を中止しました。');
    }
    if (typeof p.price !== 'number' || Number.isNaN(p.price) || p.price < 0) {
      throw new Error(`商品「${p.name}」の価格データが不正です。復元を中止しました。`);
    }
  }
  for (const s of data.sales) {
    if (!s || typeof s.id !== 'string' || !s.id.trim() || !Array.isArray(s.items)) {
      throw new Error('バックアップ内の売上データに破損があります。復元を中止しました。');
    }
  }

  // Save pre-restore safety snapshot before modifying IndexedDB
  const [prevProducts, prevSales, prevSettings] = await Promise.all([
    dbGetAllProducts(workspaceId),
    dbGetAllSales(workspaceId),
    dbGetSettings(workspaceId),
  ]);
  try {
    const slimProducts = prevProducts.map(({ imageDataUrl: _img, ...rest }) => rest);
    storageSet(
      PRE_RESTORE_SNAPSHOT_KEY,
      JSON.stringify({
        savedAt: Date.now(),
        workspaceId: workspaceId || getActiveWorkspaceId(),
        settings: prevSettings,
        products: slimProducts,
        sales: prevSales,
      })
    );
  } catch {
    // ignore storage quota
  }

  const db = await getDb(workspaceId);
  const storeNames: Array<'products' | 'sales' | 'meta' | 'cashCounts'> = [
    'products',
    'sales',
    'meta',
    'cashCounts',
  ];
  const tx = db.transaction(storeNames, 'readwrite');
  try {
    const pStore = tx.objectStore('products');
    const sStore = tx.objectStore('sales');
    const mStore = tx.objectStore('meta');
    const cStore = tx.objectStore('cashCounts');

    await pStore.clear();
    await sStore.clear();

    const hydratedProducts = data.products.map(hydrateProduct);
    for (const p of hydratedProducts) {
      await pStore.put(p);
    }

    const hydratedSales = data.sales.map(hydrateSale);
    for (const s of hydratedSales) {
      await sStore.put(s);
    }

    if (Array.isArray(data.cashCounts)) {
      await cStore.clear();
      for (const c of data.cashCounts) {
        if (c && c.id) await cStore.put(c);
      }
    }

    let mergedSettings: BazaarSettings | undefined;
    if (data.settings) {
      mergedSettings = {
        ...DEFAULT_SETTINGS,
        ...data.settings,
        dailyFloats: {
          ...(data.settings.dailyFloats ?? {}),
        },
        operators:
          Array.isArray(data.settings.operators) && data.settings.operators.length > 0
            ? data.settings.operators
            : DEFAULT_SETTINGS.operators,
        impactTiers:
          data.settings.impactTiers && data.settings.impactTiers.length > 0
            ? data.settings.impactTiers
            : DEFAULT_SETTINGS.impactTiers,
        spreadsheet: {
          ...DEFAULT_SETTINGS.spreadsheet,
          ...(data.settings.spreadsheet ?? {}),
        },
      };
      await mStore.put(mergedSettings, 'settings');
    }

    await mStore.put(true, 'initialized');
    await mStore.put(hydratedSales.length, 'receiptSeq');
    await tx.done;

    return {
      products: sortProductsList(hydratedProducts),
      sales: hydratedSales.sort((a, b) => b.timestamp - a.timestamp),
      settings: mergedSettings,
    };
  } catch (err) {
    try {
      tx.abort();
    } catch {
      // ignore if already aborted
    }
    throw err;
  }
}

export function getPreRestoreSnapshot(): {
  savedAt: number;
  workspaceId: string;
  settings: BazaarSettings;
  products: Product[];
  sales: SaleRecord[];
} | null {
  const raw = storageGet(PRE_RESTORE_SNAPSHOT_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// ============================================================
// Outbox (Durable Offline Sync Queue)
// ============================================================

export async function dbGetAllOutbox(workspaceId?: string): Promise<OutboxEntry[]> {
  const db = await getDb(workspaceId);
  const list = await db.getAll('outbox');
  return list.sort((a, b) => a.createdAt - b.createdAt);
}

export async function dbPutOutbox(entry: OutboxEntry, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.put('outbox', entry);
}

export async function dbDeleteOutbox(id: string, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.delete('outbox', id);
}

export async function dbClearOutbox(workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.clear('outbox');
}

// ============================================================
// Cash Counts (レジ締め履歴)
// ============================================================

export async function dbGetAllCashCounts(workspaceId?: string): Promise<CashCountRecord[]> {
  const db = await getDb(workspaceId);
  const list = await db.getAll('cashCounts');
  return list.sort((a, b) => b.timestamp - a.timestamp);
}

export async function dbPutCashCount(record: CashCountRecord, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.put('cashCounts', record);
}

export async function dbClearCashCounts(workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.clear('cashCounts');
}

// ============================================================
// Audit Logs (操作履歴)
// ============================================================

export async function dbGetAllAuditLogs(workspaceId?: string): Promise<AuditLogEntry[]> {
  const db = await getDb(workspaceId);
  const list = await db.getAll('auditLogs');
  return list.sort((a, b) => b.timestamp - a.timestamp).slice(0, 300);
}

export async function dbAppendAuditLog(entry: AuditLogEntry, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.put('auditLogs', entry);
}

export async function dbClearAuditLogs(workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.clear('auditLogs');
}

// ============================================================
// Settings & Meta
// ============================================================

export async function dbGetSettings(workspaceId?: string): Promise<BazaarSettings> {
  const db = await getDb(workspaceId);
  const stored = (await db.get('meta', 'settings')) as Partial<BazaarSettings> | undefined;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    dailyFloats: {
      ...(stored?.dailyFloats ?? {}),
    },
    operators:
      Array.isArray(stored?.operators) && stored.operators.length > 0
        ? stored.operators
        : DEFAULT_SETTINGS.operators,
    impactTiers:
      stored?.impactTiers && stored.impactTiers.length > 0
        ? stored.impactTiers
        : DEFAULT_SETTINGS.impactTiers,
    spreadsheet: {
      ...DEFAULT_SETTINGS.spreadsheet,
      ...(stored?.spreadsheet ?? {}),
      spreadsheetDocUrl:
        stored?.spreadsheet?.spreadsheetDocUrl !== undefined
          ? stored.spreadsheet.spreadsheetDocUrl
          : DEFAULT_SETTINGS.spreadsheet.spreadsheetDocUrl,
      spreadsheetTitle:
        stored?.spreadsheet?.spreadsheetTitle || DEFAULT_SETTINGS.spreadsheet.spreadsheetTitle,
    },
  };
}

export async function dbSaveSettings(settings: BazaarSettings, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.put('meta', settings, 'settings');
}

export async function dbGetMeta<T>(key: string, workspaceId?: string): Promise<T | undefined> {
  const db = await getDb(workspaceId);
  return (await db.get('meta', key)) as T | undefined;
}

export async function dbSetMeta<T>(key: string, value: T, workspaceId?: string): Promise<void> {
  const db = await getDb(workspaceId);
  await db.put('meta', value, key);
}
