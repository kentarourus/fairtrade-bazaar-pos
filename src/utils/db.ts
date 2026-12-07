import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { BazaarSettings, Product, SaleRecord } from '../types';
import { DEFAULT_SETTINGS } from '../data/presets';
import { getBusinessDateString } from './csv';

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
  meta: {
    key: string;
    value: unknown;
  };
}

const DB_NAME = 'fairtrade-bazaar-pos';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<PosDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<PosDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<PosDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('products')) {
          const pStore = db.createObjectStore('products', { keyPath: 'id' });
          pStore.createIndex('by-jan', 'jan', { unique: false });
        }
        if (!db.objectStoreNames.contains('sales')) {
          const sStore = db.createObjectStore('sales', { keyPath: 'id' });
          sStore.createIndex('by-timestamp', 'timestamp', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
      },
    });
  }
  return dbPromise;
}

function hydrateProduct(p: Product): Product {
  return {
    ...p,
    company: p.company || 'その他',
    group: p.group || p.category || 'その他',
    variant: p.variant ?? '',
  };
}

function hydrateSale(s: SaleRecord): SaleRecord {
  return {
    ...s,
    businessDate: s.businessDate || getBusinessDateString(s.timestamp),
    items: (s.items || []).map((i) => ({
      ...i,
      company: i.company || 'その他',
      group: i.group || i.category || 'その他',
      variant: i.variant ?? '',
    })),
  };
}

export async function dbGetAllProducts(): Promise<Product[]> {
  const db = await getDb();
  const list = (await db.getAll('products')).map(hydrateProduct);
  return list.sort((a, b) => {
    const ka = `${a.company}|${a.group}|${a.variant || a.name}`;
    const kb = `${b.company}|${b.group}|${b.variant || b.name}`;
    return ka.localeCompare(kb, 'ja');
  });
}

export async function dbPutProduct(product: Product): Promise<void> {
  const db = await getDb();
  await db.put('products', hydrateProduct(product));
}

export async function dbPutProducts(products: Product[], replace = false): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('products', 'readwrite');
  if (replace) await tx.store.clear();
  for (const product of products) {
    await tx.store.put(hydrateProduct(product));
  }
  await tx.done;
}

export async function dbDeleteProduct(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('products', id);
}

export async function dbClearProducts(): Promise<void> {
  const db = await getDb();
  await db.clear('products');
}

export async function dbGetAllSales(): Promise<SaleRecord[]> {
  const db = await getDb();
  const list = (await db.getAll('sales')).map(hydrateSale);
  return list.sort((a, b) => b.timestamp - a.timestamp);
}

export async function dbPutSale(sale: SaleRecord): Promise<void> {
  const db = await getDb();
  await db.put('sales', hydrateSale(sale));
}

export async function dbPutSales(sales: SaleRecord[]): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('sales', 'readwrite');
  for (const sale of sales) {
    await tx.store.put(hydrateSale(sale));
  }
  await tx.done;
}

export async function dbClearSales(): Promise<void> {
  const db = await getDb();
  await db.clear('sales');
}

/**
 * Atomically executes receipt numbering, stock verification & deduction,
 * and sale persistence inside a single IndexedDB readwrite transaction.
 */
export async function dbCommitSaleAtomic(params: {
  items: SaleRecord['items'];
  totalAmount: number;
  receivedAmount: number;
  changeAmount: number;
  countries: string[];
  impactMessage: string;
  timestamp: number;
  businessDate: string;
}): Promise<{ sale: SaleRecord; products: Product[] }> {
  const db = await getDb();
  const tx = db.transaction(['products', 'sales', 'meta'], 'readwrite');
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

  // Aggregate requested quantity per productId (in case of duplicate lines)
  const qtyById = new Map<string, number>();
  for (const item of params.items) {
    qtyById.set(item.productId, (qtyById.get(item.productId) ?? 0) + item.quantity);
  }

  for (const [productId, reqQty] of qtyById.entries()) {
    const prod = prodById.get(productId);
    if (!prod || prod.stock < reqQty) {
      const name = prod?.name ?? params.items.find((i) => i.productId === productId)?.name ?? productId;
      await tx.done;
      throw new Error(`「${name}」の在庫が不足しています`);
    }
  }

  const nextSeq = Math.max(existingSeq ?? 0, existingSalesCount) + 1;
  const receiptNo = `B-${String(nextSeq).padStart(4, '0')}`;

  const sale: SaleRecord = hydrateSale({
    id: `sale-${params.timestamp}-${nextSeq}-${Math.random().toString(36).slice(2, 6)}`,
    receiptNo,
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
  await tx.done;

  updatedProducts.sort((a, b) => {
    const ka = `${a.company}|${a.group}|${a.variant || a.name}`;
    const kb = `${b.company}|${b.group}|${b.variant || b.name}`;
    return ka.localeCompare(kb, 'ja');
  });

  return { sale, products: updatedProducts };
}

/**
 * Atomically marks a completed sale as cancelled and restores product stock
 * inside a single IndexedDB readwrite transaction (prevents double-cancellation).
 */
export async function dbCancelSaleAtomic(
  saleId: string,
  cancelledAt: number
): Promise<{ sale: SaleRecord; products: Product[] } | null> {
  const db = await getDb();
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
    sheetSynced: false,
  };

  const restoreMap = new Map<string, number>();
  for (const item of existing.items) {
    restoreMap.set(item.productId, (restoreMap.get(item.productId) ?? 0) + item.quantity);
  }

  const allProducts = (await pStore.getAll()).map(hydrateProduct);
  const updatedProducts: Product[] = [];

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
    } else {
      updatedProducts.push(prod);
    }
  }

  await sStore.put(updatedSale);
  await tx.done;

  updatedProducts.sort((a, b) => {
    const ka = `${a.company}|${a.group}|${a.variant || a.name}`;
    const kb = `${b.company}|${b.group}|${b.variant || b.name}`;
    return ka.localeCompare(kb, 'ja');
  });

  return { sale: updatedSale, products: updatedProducts };
}

export async function dbGetSettings(): Promise<BazaarSettings> {
  const db = await getDb();
  const stored = (await db.get('meta', 'settings')) as Partial<BazaarSettings> | undefined;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    impactTiers:
      stored?.impactTiers && stored.impactTiers.length > 0
        ? stored.impactTiers
        : DEFAULT_SETTINGS.impactTiers,
    spreadsheet: {
      ...DEFAULT_SETTINGS.spreadsheet,
      ...(stored?.spreadsheet ?? {}),
    },
  };
}

export async function dbSaveSettings(settings: BazaarSettings): Promise<void> {
  const db = await getDb();
  await db.put('meta', settings, 'settings');
}

export async function dbGetMeta<T>(key: string): Promise<T | undefined> {
  const db = await getDb();
  return (await db.get('meta', key)) as T | undefined;
}

export async function dbSetMeta<T>(key: string, value: T): Promise<void> {
  const db = await getDb();
  await db.put('meta', value, key);
}
