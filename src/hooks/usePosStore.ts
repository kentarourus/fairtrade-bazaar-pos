import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuditActionType,
  AuditLogEntry,
  BazaarSession,
  BazaarSettings,
  BazaarWorkspaceMode,
  BazaarWorkspaceSummary,
  CartItem,
  CashCountRecord,
  CustomerDisplayState,
  OutboxActionType,
  OutboxEntry,
  OversoldWarning,
  Product,
  SaleRecord,
  ScanFeedback,
  SessionRole,
  SessionSyncPayload,
  SyncConflict,
} from '../types';
import {
  DEFAULT_SETTINGS,
  LEGACY_DEFAULT_IMPACT_TITLES,
  LEGACY_DEFAULT_SUBTITLE,
  LEGACY_DEFAULT_WELCOME,
  resolveImpact,
} from '../data/presets';
import { PROJECT_CONFIG } from '../data/projectConfig';
import {
  dbAppendAuditLog,
  dbCancelSaleAtomic,
  dbClearAuditLogs,
  dbClearCashCounts,
  dbClearOutbox,
  dbClearProducts,
  dbClearSales,
  dbCommitSaleAtomic,
  dbDeleteOutbox,
  dbDeleteProduct,
  dbGetAllAuditLogs,
  dbGetAllCashCounts,
  dbGetAllOutbox,
  dbGetAllProducts,
  dbGetAllSales,
  dbGetMeta,
  dbGetSettings,
  dbPutCashCount,
  dbPutOutbox,
  dbPutProduct,
  dbPutProducts,
  dbPutSale,
  dbPutSales,
  dbRestoreBackupAtomic,
  dbSaveSettings,
  dbSetMeta,
  getPreRestoreSnapshot,
  listSavedWorkspaces,
  setActiveWorkspaceId,
  SINGLE_WORKSPACE_ID,
  upsertSavedWorkspace,
} from '../utils/db';
import { getBusinessDateString } from '../utils/csv';
import {
  createBazaarCatalogProducts,
  hydrateProductWithCatalog,
  isLegacySampleCatalog,
  resolveCatalogProductImage,
} from '../utils/catalogImages';
import { findScannedProduct, normalizeJan } from '../utils/jan';
import { playBeepError, playBeepOk, playCashRegister } from '../utils/sound';
import { generateRoomCode, type ClientRole } from '../utils/sync';
import {
  computeSessionPassHash,
  encryptSessionPayload,
  getActiveSessionPassword,
  getAdminElevatedFlag,
  isValidPin4,
  normalizePin4,
  setActiveSessionPassword,
  setAdminElevatedFlag,
  type EncryptedBlob,
} from '../utils/sessionCrypto';
import {
  cancelSaleToSpreadsheet,
  deleteProductFromSpreadsheet,
  getSheetAuthToken,
  getSheetWriteKey,
  pingSpreadsheet,
  pullProductsFromSpreadsheet,
  reconcileStockOnSpreadsheet,
  recordCashCountToSpreadsheet,
  recordSaleToSpreadsheet,
  registerSessionToSpreadsheet,
  saveSheetAuthToken,
  saveSheetWriteKey,
  syncAllToSpreadsheet,
  syncProductsToSpreadsheet,
  upsertProductToSpreadsheet,
  type SheetReadAuth,
} from '../utils/sheets';

export type SheetSyncState =
  | 'local_only'
  | 'readonly'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'pending'
  | 'error';

export interface PosStore {
  loaded: boolean;
  workspaceId: string;
  savedWorkspaces: BazaarWorkspaceSummary[];
  session: BazaarSession | null;
  sessionUnlocked: boolean;
  isAdminAuthorized: boolean;
  isPracticeMode: boolean;

  products: Product[];
  sales: SaleRecord[];
  cashCounts: CashCountRecord[];
  auditLogs: AuditLogEntry[];
  outbox: OutboxEntry[];
  syncConflicts: SyncConflict[];
  oversoldWarnings: OversoldWarning[];
  initialPullWarning: string | null;

  settings: BazaarSettings;
  roomCode: string;
  cart: CartItem[];
  spotlightProduct: Product | null;
  lastCompletedSale: SaleRecord | null;
  lastFeedback: ScanFeedback | null;
  customerDisplayState: CustomerDisplayState;
  setTenderPreview: (value?: number) => void;
  totalAmount: number;
  totalCount: number;

  // Session gate (new bazaar / resume / practice / join)
  startNewSession: (params: {
    code4: string;
    password: string;
    adminPassword?: string;
    bazaarName?: string;
    mode?: BazaarWorkspaceMode;
    carryOverProducts?: boolean;
    registerId?: string;
    sheetUrl?: string;
    spreadsheetDocUrl?: string;
    writeKey?: string;
    linkSpreadsheet?: boolean;
  }) => Promise<{ ok: boolean; error?: string; warning?: string }>;
  joinSyncedSession: (params: {
    code4: string;
    password: string;
    role: SessionRole;
    syncedPayload?: SessionSyncPayload;
    directSheetUrl?: string;
    directWriteKey?: string;
    sheetAuthToken?: string;
    spreadsheetTitle?: string;
    initialProducts?: Product[];
  }) => Promise<{ ok: boolean; error?: string; warning?: string }>;
  unlockSavedSession: (
    password: string,
    workspaceId?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  verifyAdminElevation: (password: string) => Promise<{ ok: boolean; error?: string }>;
  verifySessionPassword: (password: string) => Promise<boolean>;
  lockSession: () => void;
  buildEncryptedSessionForClient: (
    role: ClientRole,
    requestWriteAccess: boolean
  ) => Promise<EncryptedBlob | undefined>;
  getSheetReadAuth: () => SheetReadAuth;

  // Spreadsheet real-time bidirectional sync + outbox + conflict resolution
  sheetSyncState: SheetSyncState;
  sheetSyncError: string | null;
  unsyncedSalesCount: number;
  pendingOutboxCount: number;
  flushOutbox: () => Promise<{ ok: boolean; processed: number; remaining: number; error?: string }>;
  syncAllToSheet: () => Promise<{ ok: boolean; error?: string }>;
  reconcileSheetStock: () => Promise<{ ok: boolean; error?: string }>;
  pullProductsFromSheet: (mode: 'merge' | 'replace') => Promise<{
    ok: boolean;
    count: number;
    error?: string;
  }>;
  resolveSyncConflict: (conflictId: string, choice: 'use_remote' | 'force_local') => Promise<void>;
  dismissOversoldWarnings: () => void;
  dismissInitialPullWarning: () => void;

  // Cash close & operator handover
  saveAndSendCashCount: (
    record: CashCountRecord
  ) => Promise<{ ok: boolean; savedLocally: boolean; error?: string }>;
  setDailyFloat: (businessDate: string, amount: number) => Promise<void>;
  setCurrentOperator: (name: string) => Promise<void>;
  addOperatorName: (name: string) => Promise<void>;
  recordAudit: (action: AuditActionType, detail: string) => Promise<void>;

  // Cart & Register actions
  addProductByJan: (
    rawJanOrCode: string,
    opts?: { playSound?: boolean; quantity?: number }
  ) => ScanFeedback;
  addProductById: (
    productId: string,
    opts?: { playSound?: boolean; quantity?: number }
  ) => ScanFeedback;
  undoScannedProduct: (opts: { productId?: string; jan?: string }) => ScanFeedback;
  updateCartQty: (productId: string, delta: number) => ScanFeedback | null;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  dismissCompletedSale: () => void;
  completeSale: (receivedAmount: number) => Promise<SaleRecord>;

  // Sales actions
  cancelSale: (saleId: string) => Promise<void>;
  clearAllSales: () => Promise<void>;
  resetAllTransactions: (opts?: {
    restoreStock?: boolean;
    clearCashAndLogs?: boolean;
    syncToSheet?: boolean;
  }) => Promise<{ ok: boolean; sheetSynced: boolean; sheetError?: string }>;

  // Product actions
  saveProduct: (product: Product) => Promise<void>;
  deleteProduct: (id: string) => Promise<void>;
  adjustStock: (id: string, newStock: number, updateInitial?: boolean) => Promise<void>;
  togglePinProduct: (id: string) => Promise<void>;
  importProducts: (incoming: Product[], mode: 'merge' | 'replace') => Promise<number>;
  loadSampleProducts: () => Promise<void>;
  loadBazaarCatalogProducts: () => Promise<void>;
  clearAllProducts: () => Promise<void>;

  // Settings & Safe Atomic Backup
  updateSettings: (next: Partial<BazaarSettings>) => Promise<void>;
  regenerateRoomCode: () => Promise<string>;
  restoreBackup: (data: {
    settings?: BazaarSettings;
    products: Product[];
    sales: SaleRecord[];
    cashCounts?: CashCountRecord[];
  }) => Promise<void>;
  restorePreRestoreSnapshot: () => Promise<{ ok: boolean; error?: string }>;
  hasPreRestoreSnapshot: boolean;
}

function sortProducts(list: Product[]): Product[] {
  return [...list].sort((a, b) => {
    const ka = `${a.company || ''}|${a.group || ''}|${a.variant || a.name}`;
    const kb = `${b.company || ''}|${b.group || ''}|${b.variant || b.name}`;
    return ka.localeCompare(kb, 'ja');
  });
}

function attachLocalImages(incoming: Product[], existing: Product[]): Product[] {
  const byId = new Map<string, { img?: string; pinned?: boolean; quota?: number }>();
  const byJan = new Map<string, string>();
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();

  for (const p of existing) {
    byId.set(p.id, { img: p.imageDataUrl, pinned: p.pinned, quota: p.offlineQuota });
    if (!p.imageDataUrl) continue;
    const jan = normalizeJan(p.jan);
    if (jan) byJan.set(jan, p.imageDataUrl);
    if (p.productCode) byCode.set(p.productCode.trim(), p.imageDataUrl);
    byName.set(p.name.trim(), p.imageDataUrl);
  }

  return sortProducts(
    incoming.map((p) => {
      const localMeta = byId.get(p.id);
      const jan = normalizeJan(p.jan);
      const img =
        p.imageDataUrl ??
        localMeta?.img ??
        (jan ? byJan.get(jan) : undefined) ??
        (p.productCode ? byCode.get(p.productCode.trim()) : undefined) ??
        byName.get(p.name.trim()) ??
        resolveCatalogProductImage(p);
      return hydrateProductWithCatalog({
        ...p,
        imageDataUrl: img,
        pinned: p.pinned ?? localMeta?.pinned,
        offlineQuota: p.offlineQuota ?? localMeta?.quota,
      });
    })
  );
}

function computeBaseSyncState(
  settings: BazaarSettings,
  outboxCount: number,
  unsyncedSales: number,
  lastError?: string | null
): SheetSyncState {
  const url = settings.spreadsheet.webAppUrl.trim();
  if (!settings.spreadsheet.enabled || !url) return 'local_only';
  if (!getSheetWriteKey(url)) return 'readonly';
  if (lastError) return 'error';
  if (outboxCount > 0 || unsyncedSales > 0) return 'pending';
  if (settings.spreadsheet.lastSyncedAt) return 'synced';
  return 'idle';
}

export function usePosStore(): PosStore {
  const [loaded, setLoaded] = useState(false);
  const [workspaceId, setWorkspaceId] = useState<string>(SINGLE_WORKSPACE_ID);
  const [savedWorkspaces, setSavedWorkspaces] = useState<BazaarWorkspaceSummary[]>(() =>
    listSavedWorkspaces()
  );
  const [session, setSession] = useState<BazaarSession | null>(null);
  const [sessionUnlocked, setSessionUnlocked] = useState(false);
  const [adminElevated, setAdminElevated] = useState<boolean>(() => getAdminElevatedFlag());

  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [cashCounts, setCashCounts] = useState<CashCountRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  const [syncConflicts, setSyncConflicts] = useState<SyncConflict[]>([]);
  const [oversoldWarnings, setOversoldWarnings] = useState<OversoldWarning[]>([]);
  const [initialPullWarning, setInitialPullWarning] = useState<string | null>(null);

  const [settings, setSettings] = useState<BazaarSettings>(DEFAULT_SETTINGS);
  const [roomCode, setRoomCode] = useState<string>('2026');

  const [cart, setCart] = useState<CartItem[]>([]);
  const [spotlightProduct, setSpotlightProduct] = useState<Product | null>(null);
  const [lastCompletedSale, setLastCompletedSale] = useState<SaleRecord | null>(null);
  const [lastFeedback, setLastFeedback] = useState<ScanFeedback | null>(null);

  const [sheetSyncState, setSheetSyncState] = useState<SheetSyncState>('local_only');
  const [sheetSyncError, setSheetSyncError] = useState<string | null>(null);
  const [hasPreRestoreSnapshot, setHasPreRestoreSnapshot] = useState<boolean>(() =>
    Boolean(getPreRestoreSnapshot())
  );

  const workspaceIdRef = useRef(workspaceId);
  const sessionRef = useRef<BazaarSession | null>(session);
  const checkoutLock = useRef(false);
  const productsRef = useRef<Product[]>(products);
  const cartRef = useRef<CartItem[]>(cart);
  const settingsRef = useRef<BazaarSettings>(settings);
  const salesRef = useRef<SaleRecord[]>(sales);
  const outboxRef = useRef<OutboxEntry[]>(outbox);
  const lastCompletedSaleRef = useRef<SaleRecord | null>(lastCompletedSale);
  const writeInFlightRef = useRef<number>(0);
  const flushingOutboxRef = useRef<boolean>(false);

  workspaceIdRef.current = workspaceId;
  sessionRef.current = session;
  productsRef.current = products;
  cartRef.current = cart;
  settingsRef.current = settings;
  salesRef.current = sales;
  outboxRef.current = outbox;
  lastCompletedSaleRef.current = lastCompletedSale;

  const refreshSyncBadge = useCallback(
    (err?: string | null) => {
      const nextErr = err !== undefined ? err : sheetSyncError;
      const unsynced = salesRef.current.filter((s) => !s.sheetSynced).length;
      setSheetSyncState(
        computeBaseSyncState(settingsRef.current, outboxRef.current.length, unsynced, nextErr)
      );
    },
    [sheetSyncError]
  );

  const loadWorkspaceIntoState = useCallback(
    async (targetWsId: string, opts?: { autoUnlock?: boolean }) => {
      setActiveWorkspaceId(targetWsId);
      workspaceIdRef.current = targetWsId;
      setWorkspaceId(targetWsId);

      const [
        storedProductsRaw,
        storedSales,
        storedSettings,
        storedRoom,
        storedSession,
        storedOutbox,
        storedCashCounts,
        storedAuditLogs,
        wasInitialized,
        r8CatalogVersion,
      ] = await Promise.all([
        dbGetAllProducts(targetWsId),
        dbGetAllSales(targetWsId),
        dbGetSettings(targetWsId),
        dbGetMeta<string>('roomCode', targetWsId),
        dbGetMeta<BazaarSession>('activeSession', targetWsId),
        dbGetAllOutbox(targetWsId),
        dbGetAllCashCounts(targetWsId),
        dbGetAllAuditLogs(targetWsId),
        dbGetMeta<boolean>('initialized', targetWsId),
        dbGetMeta<string>('r8CatalogVersion', targetWsId),
      ]);

      const R8_CATALOG_VERSION = 'r8-2026-v3';
      let storedProducts = storedProductsRaw;
      let activeSettings = storedSettings;
      const shouldSeedCatalog =
        (storedProducts.length === 0 &&
          (!wasInitialized || (r8CatalogVersion !== R8_CATALOG_VERSION && storedSales.length === 0))) ||
        (isLegacySampleCatalog(storedProducts) && storedSales.length === 0);

      if (shouldSeedCatalog) {
        const seeded = createBazaarCatalogProducts();
        await dbPutProducts(seeded, true, targetWsId);
        await Promise.all([
          dbSetMeta('initialized', true, targetWsId),
          dbSetMeta('r8CatalogVersion', R8_CATALOG_VERSION, targetWsId),
        ]);
        storedProducts = seeded;
      } else if (r8CatalogVersion !== R8_CATALOG_VERSION) {
        if (r8CatalogVersion === 'r8-2026-v1') {
          let clearedAutoJan = false;
          storedProducts = storedProducts.map((p) => {
            if (
              (p.id === 'pt-078755' && p.jan === '4524295002205') ||
              (p.id === 'pt-078760' && p.jan === '4524295004032')
            ) {
              clearedAutoJan = true;
              return { ...p, jan: '' };
            }
            return p;
          });
          if (clearedAutoJan) {
            await dbPutProducts(storedProducts, false, targetWsId);
          }
        }
        await dbSetMeta('r8CatalogVersion', R8_CATALOG_VERSION, targetWsId);
      }

      if (r8CatalogVersion !== R8_CATALOG_VERSION) {
        const upgradeSubtitle = activeSettings.subtitle === LEGACY_DEFAULT_SUBTITLE;
        const upgradeWelcome = activeSettings.welcomeMessage === LEGACY_DEFAULT_WELCOME;
        const upgradeTiers =
          activeSettings.impactTiers.length === LEGACY_DEFAULT_IMPACT_TITLES.length &&
          activeSettings.impactTiers.every(
            (t, idx) => t.title === LEGACY_DEFAULT_IMPACT_TITLES[idx]
          );
        if (upgradeSubtitle || upgradeWelcome || upgradeTiers) {
          activeSettings = {
            ...activeSettings,
            subtitle: upgradeSubtitle ? DEFAULT_SETTINGS.subtitle : activeSettings.subtitle,
            welcomeMessage: upgradeWelcome
              ? DEFAULT_SETTINGS.welcomeMessage
              : activeSettings.welcomeMessage,
            impactTiers: upgradeTiers ? DEFAULT_SETTINGS.impactTiers : activeSettings.impactTiers,
          };
          await dbSaveSettings(activeSettings, targetWsId);
        }
      }

      // Normalize legacy session objects into the single production dataset with deterministic channelId
      const normalizedSession: BazaarSession | null = storedSession
        ? {
            ...storedSession,
            workspaceId: targetWsId,
            mode: 'production',
            channelId: storedSession.passHash.slice(0, 12),
            registerId: storedSession.registerId || activeSettings.registerId || 'R1',
            role: storedSession.role === 'host' ? 'admin' : storedSession.role,
          }
        : null;

      let code = normalizedSession?.code4 || storedRoom;
      if (!code) {
        code = generateRoomCode(4);
        await dbSetMeta('roomCode', code, targetWsId);
      }

      let unlocked = Boolean(opts?.autoUnlock);
      if (!unlocked && normalizedSession) {
        const activePass = getActiveSessionPassword();
        if (activePass) {
          const hash = await computeSessionPassHash(normalizedSession.code4, activePass);
          if (hash === normalizedSession.passHash) {
            unlocked = true;
          }
        }
      }

      let hydratedChanged = false;
      const hydratedStored = storedProducts.map((p) => {
        const next = hydrateProductWithCatalog(p);
        if (next !== p) hydratedChanged = true;
        return next;
      });
      if (hydratedChanged && hydratedStored.length > 0) {
        await dbPutProducts(hydratedStored, false, targetWsId);
      }
      const sortedProds = sortProducts(hydratedStored);
      productsRef.current = sortedProds;
      salesRef.current = storedSales;
      settingsRef.current = activeSettings;
      sessionRef.current = normalizedSession;
      outboxRef.current = storedOutbox;
      cartRef.current = [];

      setProducts(sortedProds);
      setSales(storedSales);
      setCashCounts(storedCashCounts);
      setAuditLogs(storedAuditLogs);
      setOutbox(storedOutbox);
      setSettings(activeSettings);
      setRoomCode(code);
      setSession(normalizedSession);
      setSessionUnlocked(unlocked);
      setCart([]);
      setSpotlightProduct(null);
      setLastCompletedSale(null);
      setSyncConflicts([]);
      setOversoldWarnings([]);

      // Register legacy workspace if it already has a session so it appears in the resume list
      if (normalizedSession) {
        upsertSavedWorkspace({
          id: targetWsId,
          name: storedSettings.bazaarName,
          code4: normalizedSession.code4,
          mode: normalizedSession.mode,
          role: normalizedSession.role,
          createdAt: normalizedSession.unlockedAt,
          lastOpenedAt: Date.now(),
          spreadsheetLinked: normalizedSession.spreadsheetLinked,
          spreadsheetTitle: normalizedSession.spreadsheetTitle,
        });
        setSavedWorkspaces(listSavedWorkspaces());
      }

      const unsynced = storedSales.filter((s) => !s.sheetSynced).length;
      setSheetSyncError(storedSettings.spreadsheet.lastSyncError ?? null);
      setSheetSyncState(
        computeBaseSyncState(
          storedSettings,
          storedOutbox.length,
          unsynced,
          storedSettings.spreadsheet.lastSyncError
        )
      );
      setHasPreRestoreSnapshot(Boolean(getPreRestoreSnapshot()));
    },
    []
  );

  useEffect(() => {
    let active = true;
    (async () => {
      await loadWorkspaceIntoState(SINGLE_WORKSPACE_ID);
      if (active) setLoaded(true);
    })();
    return () => {
      active = false;
    };
  }, [loadWorkspaceIntoState]);

  const recordAudit = useCallback(async (action: AuditActionType, detail: string) => {
    const entry: AuditLogEntry = {
      id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      operatorName: settingsRef.current.currentOperator || '担当A',
      registerId: settingsRef.current.registerId || 'R1',
      action,
      detail,
    };
    await dbAppendAuditLog(entry, workspaceIdRef.current);
    setAuditLogs((prev) => [entry, ...prev].slice(0, 300));
  }, []);

  const persistSpreadsheetMeta = useCallback(
    async (patch: Partial<BazaarSettings['spreadsheet']>) => {
      const merged: BazaarSettings = {
        ...settingsRef.current,
        spreadsheet: {
          ...settingsRef.current.spreadsheet,
          ...patch,
        },
      };
      settingsRef.current = merged;
      setSettings(merged);
      await dbSaveSettings(merged, workspaceIdRef.current);
    },
    []
  );

  const isSheetWriteActive = () =>
    Boolean(
      sessionRef.current?.mode !== 'practice' &&
        settingsRef.current.spreadsheet.enabled &&
        settingsRef.current.spreadsheet.webAppUrl.trim() &&
        getSheetWriteKey(settingsRef.current.spreadsheet.webAppUrl) &&
        settingsRef.current.spreadsheet.autoSyncOnSale
    );

  const getSheetReadAuth = useCallback((): SheetReadAuth => {
    const url = settingsRef.current.spreadsheet.webAppUrl.trim();
    const cur = sessionRef.current;
    return {
      authToken: url ? getSheetAuthToken(url) || undefined : undefined,
      writeKey: url ? getSheetWriteKey(url) || undefined : undefined,
      code4: cur?.code4,
      passHash: cur?.passHash,
      role: cur?.role,
    };
  }, []);

  const mergeShiftOperators = useCallback(async (incomingNames?: string[]) => {
    if (!incomingNames || incomingNames.length === 0) return;
    const cleaned = incomingNames.map((n) => n.trim()).filter(Boolean);
    if (cleaned.length === 0) return;
    const currentOps = settingsRef.current.operators || [];
    const mergedOps = Array.from(new Set([...currentOps, ...cleaned]));
    if (mergedOps.length === currentOps.length) return;
    const merged: BazaarSettings = {
      ...settingsRef.current,
      operators: mergedOps,
    };
    settingsRef.current = merged;
    setSettings(merged);
    await dbSaveSettings(merged, workspaceIdRef.current);
  }, []);

  const applyAuthoritativeSheetProducts = useCallback(async (sheetProducts: Product[]) => {
    if (!sheetProducts || sheetProducts.length === 0) return;
    // Never overwrite products that have pending local edits in outbox
    const pendingProductIds = new Set(
      outboxRef.current
        .filter((o) => o.action === 'upsertProduct' || o.action === 'deleteProduct')
        .map((o) => o.entityId)
    );
    const localById = new Map(productsRef.current.map((p) => [p.id, p]));
    const mergedIncoming = sheetProducts.map((remote) => {
      if (pendingProductIds.has(remote.id) && localById.has(remote.id)) {
        return localById.get(remote.id)!;
      }
      return remote;
    });
    const withImages = attachLocalImages(mergedIncoming, productsRef.current);
    await dbPutProducts(withImages, true, workspaceIdRef.current);
    productsRef.current = withImages;
    setProducts(withImages);
  }, []);

  const enqueueOutbox = useCallback(
    async (action: OutboxActionType, entityId: string, payload: unknown, baseUpdatedAt?: number) => {
      const entry: OutboxEntry = {
        id: `ob-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        action,
        entityId,
        payload,
        baseUpdatedAt,
        createdAt: Date.now(),
        retryCount: 0,
        nextRetryAt: 0,
      };
      await dbPutOutbox(entry, workspaceIdRef.current);
      const next = [...outboxRef.current, entry];
      outboxRef.current = next;
      setOutbox(next);
      return entry;
    },
    []
  );

  const flushOutbox = useCallback(async (): Promise<{
    ok: boolean;
    processed: number;
    remaining: number;
    error?: string;
  }> => {
    if (flushingOutboxRef.current) {
      return { ok: true, processed: 0, remaining: outboxRef.current.length };
    }
    const url = settingsRef.current.spreadsheet.webAppUrl.trim();
    if (
      !url ||
      !settingsRef.current.spreadsheet.enabled ||
      !getSheetWriteKey(url) ||
      sessionRef.current?.mode === 'practice'
    ) {
      return { ok: false, processed: 0, remaining: outboxRef.current.length };
    }
    if (outboxRef.current.length === 0) {
      return { ok: true, processed: 0, remaining: 0 };
    }

    flushingOutboxRef.current = true;
    writeInFlightRef.current += 1;
    setSheetSyncState('syncing');
    setSheetSyncError(null);

    let processed = 0;
    let lastError: string | undefined;
    const now = Date.now();

    try {
      const snapshot = [...outboxRef.current];
      for (const entry of snapshot) {
        if (entry.nextRetryAt > now && entry.retryCount > 0) {
          continue;
        }
        let res;
        if (entry.action === 'recordSale') {
          const { sale, products: involved } = entry.payload as {
            sale: SaleRecord;
            products: Product[];
          };
          res = await recordSaleToSpreadsheet(url, sale, involved);
          if (res.ok) {
            const syncedAt = Date.now();
            const curSale = salesRef.current.find((s) => s.id === sale.id);
            if (curSale) {
              const updatedSale: SaleRecord = {
                ...curSale,
                sheetSynced: true,
                sheetSyncedAt: syncedAt,
              };
              await dbPutSale(updatedSale, workspaceIdRef.current);
              salesRef.current = salesRef.current.map((s) =>
                s.id === sale.id ? updatedSale : s
              );
              setSales(salesRef.current);
            }
          }
        } else if (entry.action === 'cancelSale') {
          const { sale, products: involved } = entry.payload as {
            sale: SaleRecord;
            products: Product[];
          };
          res = await cancelSaleToSpreadsheet(url, sale, involved);
          if (res.ok) {
            const syncedAt = Date.now();
            const curSale = salesRef.current.find((s) => s.id === sale.id);
            if (curSale) {
              const updatedSale: SaleRecord = {
                ...curSale,
                sheetSynced: true,
                sheetSyncedAt: syncedAt,
              };
              await dbPutSale(updatedSale, workspaceIdRef.current);
              salesRef.current = salesRef.current.map((s) =>
                s.id === sale.id ? updatedSale : s
              );
              setSales(salesRef.current);
            }
          }
        } else if (entry.action === 'upsertProduct') {
          const { product, force } = entry.payload as { product: Product; force?: boolean };
          res = await upsertProductToSpreadsheet(url, product, {
            baseUpdatedAt: entry.baseUpdatedAt,
            force,
          });
          if (res.conflict && res.remoteProduct) {
            const conflict: SyncConflict = {
              id: `conf-${Date.now()}-${product.id}`,
              productId: product.id,
              productName: product.name,
              localProduct: product,
              remoteProduct: res.remoteProduct,
              detectedAt: Date.now(),
            };
            setSyncConflicts((prev) => [
              ...prev.filter((c) => c.productId !== product.id),
              conflict,
            ]);
            // Remove from outbox so admin can decide without blocking other sales!
            await dbDeleteOutbox(entry.id, workspaceIdRef.current);
            outboxRef.current = outboxRef.current.filter((o) => o.id !== entry.id);
            setOutbox(outboxRef.current);
            continue;
          }
        } else if (entry.action === 'deleteProduct') {
          const target = entry.payload as Pick<Product, 'id' | 'jan' | 'productCode'>;
          res = await deleteProductFromSpreadsheet(url, target);
        } else {
          const cashRec = entry.payload as CashCountRecord;
          res = await recordCashCountToSpreadsheet(url, cashRec);
          if (res.ok) {
            const syncedCash: CashCountRecord = { ...cashRec, sheetSynced: true };
            await dbPutCashCount(syncedCash, workspaceIdRef.current);
            setCashCounts((prev) =>
              prev.map((c) => (c.id === cashRec.id ? syncedCash : c))
            );
          }
        }

        if (res.ok) {
          processed++;
          await dbDeleteOutbox(entry.id, workspaceIdRef.current);
          outboxRef.current = outboxRef.current.filter((o) => o.id !== entry.id);
          setOutbox(outboxRef.current);

          if (res.oversoldWarnings && res.oversoldWarnings.length > 0) {
            setOversoldWarnings((prev) => [...res.oversoldWarnings!, ...prev].slice(0, 20));
          }

          if (
            res.products &&
            res.products.length > 0 &&
            outboxRef.current.length === 0 &&
            !checkoutLock.current
          ) {
            await applyAuthoritativeSheetProducts(res.products);
          }

          await persistSpreadsheetMeta({
            spreadsheetTitle:
              res.spreadsheetName ?? settingsRef.current.spreadsheet.spreadsheetTitle,
            lastSyncedAt: Date.now(),
            lastSyncError: undefined,
          });
        } else {
          // Exponential backoff: 2s -> 5s -> 15s -> 30s
          const backoffMs = Math.min(30000, [2000, 5000, 15000, 30000][Math.min(3, entry.retryCount)]);
          const updatedEntry: OutboxEntry = {
            ...entry,
            retryCount: entry.retryCount + 1,
            nextRetryAt: Date.now() + backoffMs,
            lastError: res.error ?? '同期に失敗しました',
          };
          await dbPutOutbox(updatedEntry, workspaceIdRef.current);
          outboxRef.current = outboxRef.current.map((o) =>
            o.id === entry.id ? updatedEntry : o
          );
          setOutbox(outboxRef.current);
          lastError = updatedEntry.lastError;
          break; // preserve FIFO order when network is down
        }
      }

      if (lastError) {
        setSheetSyncError(lastError);
        await persistSpreadsheetMeta({ lastSyncError: lastError });
        setSheetSyncState('error');
        return { ok: false, processed, remaining: outboxRef.current.length, error: lastError };
      }

      const unsynced = salesRef.current.filter((s) => !s.sheetSynced).length;
      setSheetSyncError(null);
      setSheetSyncState(
        computeBaseSyncState(settingsRef.current, outboxRef.current.length, unsynced, null)
      );
      return { ok: true, processed, remaining: outboxRef.current.length };
    } finally {
      flushingOutboxRef.current = false;
      writeInFlightRef.current = Math.max(0, writeInFlightRef.current - 1);
    }
  }, [applyAuthoritativeSheetProducts, persistSpreadsheetMeta]);

  const syncAllToSheet = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const url = settingsRef.current.spreadsheet.webAppUrl.trim();
    if (!url) {
      return { ok: false, error: 'ウェブアプリURLが設定されていません。' };
    }
    if (sessionRef.current?.mode === 'practice') {
      return { ok: false, error: '練習モードでは本番スプレッドシートへの書き込みをブロックしています。' };
    }
    writeInFlightRef.current += 1;
    setSheetSyncState('syncing');
    setSheetSyncError(null);

    try {
      // First flush any pending product edits/deletes/cash counts in outbox
      if (outboxRef.current.length > 0) {
        await flushOutbox();
      }

      const sentProducts = productsRef.current;
      const sentSales = new Map(salesRef.current.map((sale) => [sale.id, sale.status]));
      const res = await syncAllToSpreadsheet(url, productsRef.current, salesRef.current);
      if (res.ok) {
        const now = Date.now();
        const markedSales = salesRef.current.map((s) =>
          sentSales.get(s.id) !== s.status
            ? s
            : {
                ...s,
                sheetSynced: true,
                sheetSyncedAt: s.sheetSyncedAt ?? now,
              }
        );
        await dbPutSales(markedSales, workspaceIdRef.current);
        salesRef.current = markedSales;
        setSales(markedSales);

        // Clear sale entries from outbox now that full sync succeeded
        await dbClearOutbox(workspaceIdRef.current);
        outboxRef.current = [];
        setOutbox([]);

        if (res.oversoldWarnings && res.oversoldWarnings.length > 0) {
          setOversoldWarnings((prev) => [...res.oversoldWarnings!, ...prev].slice(0, 20));
        }

        if (res.products?.length && productsRef.current === sentProducts && !checkoutLock.current) {
          await applyAuthoritativeSheetProducts(res.products);
        }
        if (res.shiftOperators?.length) {
          await mergeShiftOperators(res.shiftOperators);
        }

        await persistSpreadsheetMeta({
          spreadsheetTitle: res.spreadsheetName ?? settingsRef.current.spreadsheet.spreadsheetTitle,
          lastSyncedAt: now,
          lastSyncError: undefined,
        });
        setSheetSyncState('synced');
        return { ok: true };
      }

      setSheetSyncState('error');
      setSheetSyncError(res.error ?? '同期に失敗しました');
      await persistSpreadsheetMeta({ lastSyncError: res.error });
      return { ok: false, error: res.error };
    } finally {
      writeInFlightRef.current = Math.max(0, writeInFlightRef.current - 1);
    }
  }, [applyAuthoritativeSheetProducts, flushOutbox, mergeShiftOperators, persistSpreadsheetMeta]);

  const reconcileSheetStock = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const url = settingsRef.current.spreadsheet.webAppUrl.trim();
    if (!url) return { ok: false, error: 'ウェブアプリURLが設定されていません。' };
    setSheetSyncState('syncing');
    const res = await reconcileStockOnSpreadsheet(url);
    if (res.ok && res.products) {
      await applyAuthoritativeSheetProducts(res.products);
      setSheetSyncState('synced');
      return { ok: true };
    }
    setSheetSyncState('error');
    setSheetSyncError(res.error ?? '在庫リカバリに失敗しました');
    return { ok: false, error: res.error };
  }, [applyAuthoritativeSheetProducts]);

  // Auto-retry outbox on reconnect
  useEffect(() => {
    const onOnline = () => {
      if (!isSheetWriteActive()) return;
      if (outboxRef.current.length > 0) {
        void flushOutbox();
      } else if (salesRef.current.some((s) => !s.sheetSynced)) {
        void syncAllToSheet();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flushOutbox, syncAllToSheet]);

  // Periodic background sync (every 15s): flush pending outbox first, then pull direct sheet edits
  useEffect(() => {
    const enabled =
      loaded &&
      sessionUnlocked &&
      session?.mode !== 'practice' &&
      settings.spreadsheet.enabled &&
      Boolean(settings.spreadsheet.webAppUrl.trim()) &&
      settings.spreadsheet.autoPullFromSheet !== false;

    if (!enabled) return;

    const tick = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (writeInFlightRef.current > 0) return;
      const url = settingsRef.current.spreadsheet.webAppUrl.trim();
      if (!url) return;

      if (outboxRef.current.length > 0 && isSheetWriteActive()) {
        await flushOutbox();
        return;
      }

      if (salesRef.current.some((s) => !s.sheetSynced) && isSheetWriteActive()) {
        await syncAllToSheet();
        return;
      }

      const startingProducts = productsRef.current;
      const res = await pullProductsFromSpreadsheet(url, getSheetReadAuth());
      if (res.ok && res.shiftOperators?.length) {
        await mergeShiftOperators(res.shiftOperators);
      }
      if (
        res.ok &&
        res.products.length > 0 &&
        writeInFlightRef.current === 0 &&
        outboxRef.current.length === 0 &&
        !checkoutLock.current &&
        productsRef.current === startingProducts
      ) {
        await applyAuthoritativeSheetProducts(res.products);
        await persistSpreadsheetMeta({ lastSyncedAt: Date.now(), lastSyncError: undefined });
        setSheetSyncError(null);
        refreshSyncBadge(null);
      }
    };

    const timer = window.setInterval(tick, 15000);
    return () => clearInterval(timer);
  }, [
    loaded,
    sessionUnlocked,
    session?.mode,
    settings.spreadsheet.enabled,
    settings.spreadsheet.webAppUrl,
    settings.spreadsheet.autoPullFromSheet,
    flushOutbox,
    syncAllToSheet,
    getSheetReadAuth,
    mergeShiftOperators,
    applyAuthoritativeSheetProducts,
    persistSpreadsheetMeta,
    refreshSyncBadge,
  ]);

  const addProductCore = useCallback(
    (
      product: Product | undefined,
      codeForMsg: string,
      playSound = true,
      quantity = 1
    ): ScanFeedback => {
      const soundOn = playSound && settingsRef.current.soundEnabled;
      const qtyToAdd = Math.max(1, Math.min(20, Math.round(quantity)));

      if (checkoutLock.current) {
        const feedback: ScanFeedback = {
          id: crypto.randomUUID(),
          jan: codeForMsg,
          status: 'checkout_busy',
          message: '会計を確定中です。完了後にもう一度読み取ってください。',
          timestamp: Date.now(),
        };
        setLastFeedback(feedback);
        playBeepError(soundOn);
        return feedback;
      }

      // Item 9: Block barcode scanning while change handoff modal is displayed!
      if (lastCompletedSaleRef.current) {
        const feedback: ScanFeedback = {
          id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          jan: codeForMsg,
          status: 'change_handoff',
          message:
            'お釣り受け渡し中です。「次のお客さまへ」を押してから次の商品を読み取ってください。',
          timestamp: Date.now(),
        };
        setLastFeedback(feedback);
        playBeepError(soundOn);
        return feedback;
      }

      if (!product) {
        playBeepError(soundOn);
        const fb: ScanFeedback = {
          id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          jan: codeForMsg,
          status: 'not_found',
          message: `未登録のコードです（${codeForMsg}）`,
          timestamp: Date.now(),
        };
        setLastFeedback(fb);
        return fb;
      }

      const effectiveLimit =
        product.offlineQuota !== undefined && product.offlineQuota >= 0
          ? Math.min(product.stock, product.offlineQuota)
          : product.stock;

      if (effectiveLimit <= 0) {
        playBeepError(soundOn);
        const fb: ScanFeedback = {
          id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          jan: product.jan || product.productCode || '',
          status: 'out_of_stock',
          message: `売り切れのため追加できません（${product.name}・在庫0）`,
          productId: product.id,
          productName: product.name,
          price: product.price,
          remainingStock: 0,
          timestamp: Date.now(),
        };
        setLastFeedback(fb);
        return fb;
      }

      const currentCart = cartRef.current;
      const existing = currentCart.find((c) => c.productId === product.id);
      const currentQty = existing?.quantity ?? 0;

      if (currentQty + qtyToAdd > effectiveLimit) {
        playBeepError(soundOn);
        const fb: ScanFeedback = {
          id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          jan: product.jan || product.productCode || '',
          status: 'stock_limit',
          message: `在庫上限のため追加できません（${product.name}・販売可能残り${effectiveLimit}個）`,
          productId: product.id,
          productName: product.name,
          price: product.price,
          remainingStock: effectiveLimit,
          cartQuantity: currentQty,
          timestamp: Date.now(),
        };
        setLastFeedback(fb);
        return fb;
      }

      const nextQty = currentQty + qtyToAdd;
      const nextCart: CartItem[] = existing
        ? currentCart.map((c) =>
            c.productId === product.id ? { ...c, quantity: nextQty } : c
          )
        : [
            ...currentCart,
            {
              productId: product.id,
              jan: product.jan,
              productCode: product.productCode,
              company: product.company,
              group: product.group,
              variant: product.variant,
              name: product.name,
              price: product.price,
              quantity: qtyToAdd,
              countryCode: product.countryCode,
              countryName: product.countryName,
              region: product.region,
              story: product.story,
              badges: product.badges,
              imageDataUrl: product.imageDataUrl,
            },
          ];

      cartRef.current = nextCart;
      setCart(nextCart);
      setSpotlightProduct(product);
      playBeepOk(soundOn);

      const fb: ScanFeedback = {
        id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        jan: product.jan || product.productCode || '',
        status: 'added',
        message:
          qtyToAdd > 1
            ? `${product.name} を${qtyToAdd}個追加しました`
            : `${product.name} を追加しました`,
        productId: product.id,
        productName: product.name,
        price: product.price,
        remainingStock: effectiveLimit - nextQty,
        cartQuantity: nextQty,
        quantityDelta: qtyToAdd,
        timestamp: Date.now(),
      };
      setLastFeedback(fb);
      return fb;
    },
    []
  );

  const addProductByJan = useCallback(
    (
      rawJanOrCode: string,
      opts?: { playSound?: boolean; quantity?: number }
    ): ScanFeedback => {
      const trimmed = rawJanOrCode.trim();
      const digits = normalizeJan(trimmed);
      const found = findScannedProduct(productsRef.current, trimmed);
      return addProductCore(
        found,
        digits || trimmed,
        opts?.playSound ?? true,
        opts?.quantity ?? 1
      );
    },
    [addProductCore]
  );

  const addProductById = useCallback(
    (productId: string, opts?: { playSound?: boolean; quantity?: number }): ScanFeedback => {
      const found = productsRef.current.find((p) => p.id === productId);
      return addProductCore(
        found,
        found?.jan || found?.productCode || '',
        opts?.playSound ?? true,
        opts?.quantity ?? 1
      );
    },
    [addProductCore]
  );

  const undoScannedProduct = useCallback(
    (opts: { productId?: string; jan?: string }): ScanFeedback => {
      const currentCart = cartRef.current;
      const cleanJan = opts.jan ? normalizeJan(opts.jan) : '';
      const target =
        (opts.productId ? currentCart.find((c) => c.productId === opts.productId) : undefined) ??
        (cleanJan ? currentCart.find((c) => normalizeJan(c.jan) === cleanJan) : undefined) ??
        currentCart[currentCart.length - 1];

      if (!target) {
        const fb: ScanFeedback = {
          id: `fb-${Date.now()}`,
          jan: cleanJan,
          status: 'not_found',
          message: '取り消せる商品がカートにありません',
          timestamp: Date.now(),
        };
        setLastFeedback(fb);
        return fb;
      }

      const nextQty = target.quantity - 1;
      const nextCart =
        nextQty <= 0
          ? currentCart.filter((c) => c.productId !== target.productId)
          : currentCart.map((c) =>
              c.productId === target.productId ? { ...c, quantity: nextQty } : c
            );
      cartRef.current = nextCart;
      setCart(nextCart);
      if (nextCart.length === 0) setSpotlightProduct(null);

      const prod = productsRef.current.find((p) => p.id === target.productId);
      const fb: ScanFeedback = {
        id: `fb-${Date.now()}`,
        jan: target.jan,
        status: 'undone',
        message: `${target.name} を1個取り消しました`,
        productId: target.productId,
        productName: target.name,
        price: target.price,
        cartQuantity: Math.max(0, nextQty),
        remainingStock: prod ? prod.stock - Math.max(0, nextQty) : undefined,
        timestamp: Date.now(),
      };
      setLastFeedback(fb);
      return fb;
    },
    []
  );

  const updateCartQty = useCallback(
    (productId: string, delta: number): ScanFeedback | null => {
      const currentCart = cartRef.current;
      const item = currentCart.find((c) => c.productId === productId);
      if (!item) return null;

      if (delta > 0) {
        return addProductById(productId, { playSound: false });
      }

      const nextQty = item.quantity + delta;
      const nextCart =
        nextQty <= 0
          ? currentCart.filter((c) => c.productId !== productId)
          : currentCart.map((c) =>
              c.productId === productId ? { ...c, quantity: nextQty } : c
            );
      cartRef.current = nextCart;
      setCart(nextCart);
      if (nextCart.length === 0) {
        setSpotlightProduct(null);
      }
      return null;
    },
    [addProductById]
  );

  const removeFromCart = useCallback((productId: string) => {
    const nextCart = cartRef.current.filter((c) => c.productId !== productId);
    cartRef.current = nextCart;
    setCart(nextCart);
    if (nextCart.length === 0) {
      setSpotlightProduct(null);
    }
  }, []);

  const clearCart = useCallback(() => {
    cartRef.current = [];
    setCart([]);
    setSpotlightProduct(null);
  }, []);

  const dismissCompletedSale = useCallback(() => {
    lastCompletedSaleRef.current = null;
    setLastCompletedSale(null);
  }, []);

  const totalAmount = useMemo(
    () => cart.reduce((sum, item) => sum + item.price * item.quantity, 0),
    [cart]
  );

  const totalCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  const completeSale = useCallback(
    async (receivedAmount: number): Promise<SaleRecord> => {
      const currentCart = cartRef.current;
      if (currentCart.length === 0) {
        throw new Error('カートが空です');
      }

      const total = currentCart.reduce((sum, item) => sum + item.price * item.quantity, 0);
      if (receivedAmount < total) {
        throw new Error('お預かり金額が合計金額に足りません');
      }

      const currentProducts = productsRef.current;
      for (const item of currentCart) {
        const p = currentProducts.find((prod) => prod.id === item.productId);
        if (!p || p.stock < item.quantity) {
          throw new Error(`「${item.name}」の在庫が不足しています`);
        }
      }

      const now = Date.now();
      const countries = Array.from(new Set(currentCart.map((c) => c.countryName).filter(Boolean)));
      const impactEnabled = settingsRef.current.impactMessageEnabled !== false;
      const impact = resolveImpact(total, countries, settingsRef.current.impactTiers);

      const saleItems = currentCart.map((item) => {
        const prod = currentProducts.find((p) => p.id === item.productId);
        return {
          productId: item.productId,
          jan: item.jan,
          productCode: item.productCode,
          company: item.company || prod?.company || 'その他',
          group: item.group || prod?.group || 'その他',
          variant: item.variant || prod?.variant || '',
          name: item.name,
          price: item.price,
          costPrice: prod?.costPrice,
          quantity: item.quantity,
          subtotal: item.price * item.quantity,
          countryName: item.countryName,
          category: prod?.category ?? 'その他',
        };
      });

      if (checkoutLock.current) throw new Error('会計を確定中です');
      checkoutLock.current = true;
      let committed;
      try {
        committed = await dbCommitSaleAtomic(
          {
            timestamp: now,
            businessDate: getBusinessDateString(now),
            registerId: settingsRef.current.registerId || 'R1',
            operatorName: settingsRef.current.currentOperator || '担当A',
            items: saleItems,
            totalAmount: total,
            receivedAmount,
            changeAmount: receivedAmount - total,
            countries,
            impactMessage: impactEnabled ? `${impact.countryLine} ${impact.message}` : '',
          },
          workspaceIdRef.current
        );
      } finally {
        checkoutLock.current = false;
      }

      const { sale: record, products: updatedProducts } = committed;
      const nextSales = [record, ...salesRef.current];
      productsRef.current = updatedProducts;
      salesRef.current = nextSales;
      cartRef.current = [];
      lastCompletedSaleRef.current = record;
      setProducts(updatedProducts);
      setSales(nextSales);
      setCart([]);
      setSpotlightProduct(null);
      setLastCompletedSale(record);
      playCashRegister(settingsRef.current.soundEnabled);

      void recordAudit(
        'sale_complete',
        `${record.receiptNo} 合計¥${record.totalAmount.toLocaleString()} (${saleItems.length}品目)`
      );

      // Durable outbox queue + immediate delta flush
      if (isSheetWriteActive()) {
        const involved = updatedProducts.filter((p) =>
          record.items.some((i) => i.productId === p.id)
        );
        await enqueueOutbox('recordSale', record.id, { sale: record, products: involved });
        void flushOutbox();
      }

      return record;
    },
    [enqueueOutbox, flushOutbox, recordAudit]
  );

  const cancelSale = useCallback(
    async (saleId: string) => {
      const result = await dbCancelSaleAtomic(
        saleId,
        Date.now(),
        settingsRef.current.currentOperator,
        workspaceIdRef.current
      );
      if (!result) return;
      const { sale: updatedSale, products: updatedProducts, restoredProductIds } = result;
      const nextSales = salesRef.current.map((s) => (s.id === saleId ? updatedSale : s));
      productsRef.current = updatedProducts;
      salesRef.current = nextSales;
      setProducts(updatedProducts);
      setSales(nextSales);

      void recordAudit(
        'sale_cancel',
        `${updatedSale.receiptNo} 取消（¥${updatedSale.totalAmount.toLocaleString()}・在庫復元）`
      );

      if (isSheetWriteActive()) {
        const restoredSet = new Set(restoredProductIds);
        const involved = updatedProducts.filter(
          (p) =>
            restoredSet.has(p.id) ||
            updatedSale.items.some(
              (i) =>
                i.productId === p.id ||
                (Boolean(p.productCode) && p.productCode === i.productCode) ||
                (Boolean(p.jan) && p.jan === i.jan) ||
                p.name === i.name
            )
        );
        await enqueueOutbox('cancelSale', updatedSale.id, {
          sale: updatedSale,
          products: involved,
        });
        void flushOutbox();
      } else {
        refreshSyncBadge();
      }
    },
    [enqueueOutbox, flushOutbox, recordAudit, refreshSyncBadge]
  );

  const clearAllSales = useCallback(async () => {
    await dbClearSales(workspaceIdRef.current);
    await dbSetMeta('receiptSeq', 0, workspaceIdRef.current);
    salesRef.current = [];
    setSales([]);
    lastCompletedSaleRef.current = null;
    setLastCompletedSale(null);
  }, []);

  const resetAllTransactions = useCallback(
    async (opts?: {
      restoreStock?: boolean;
      clearCashAndLogs?: boolean;
      syncToSheet?: boolean;
    }): Promise<{ ok: boolean; sheetSynced: boolean; sheetError?: string }> => {
      const wsId = workspaceIdRef.current;
      const restoreStock = opts?.restoreStock !== false;
      const clearCashAndLogs = opts?.clearCashAndLogs !== false;
      const syncToSheet = opts?.syncToSheet !== false;

      await dbClearSales(wsId);
      await dbClearOutbox(wsId);
      await dbSetMeta('receiptSeq', 0, wsId);

      if (clearCashAndLogs) {
        await Promise.all([dbClearCashCounts(wsId), dbClearAuditLogs(wsId)]);
      }

      let restoredProducts: Product[] | null = null;
      if (restoreStock && productsRef.current.length > 0) {
        const now = Date.now();
        restoredProducts = sortProducts(
          productsRef.current.map((p) => ({
            ...p,
            stock: Math.max(0, p.initialStock ?? p.stock),
            updatedAt: now,
          }))
        );
        await dbPutProducts(restoredProducts, false, wsId);
      }

      salesRef.current = [];
      outboxRef.current = [];
      cartRef.current = [];
      lastCompletedSaleRef.current = null;
      if (restoredProducts) {
        productsRef.current = restoredProducts;
      }

      setSales([]);
      setOutbox([]);
      setCart([]);
      setSpotlightProduct(null);
      setLastCompletedSale(null);
      setLastFeedback(null);
      setOversoldWarnings([]);
      setSyncConflicts([]);
      if (clearCashAndLogs) {
        setCashCounts([]);
        setAuditLogs([]);
      }
      if (restoredProducts) {
        setProducts(restoredProducts);
      }

      let sheetSynced = false;
      let sheetError: string | undefined;
      if (syncToSheet && isSheetWriteActive()) {
        const res = await syncAllToSheet();
        sheetSynced = res.ok;
        if (!res.ok) sheetError = res.error;
      }

      refreshSyncBadge();
      return { ok: true, sheetSynced, sheetError };
    },
    [refreshSyncBadge, syncAllToSheet]
  );

  const saveProduct = useCallback(
    async (product: Product) => {
      const prev = productsRef.current.find((p) => p.id === product.id);
      const baseUpdatedAt = prev?.updatedAt;
      const normalized: Product = {
        ...product,
        jan: normalizeJan(product.jan),
        productCode: product.productCode?.trim() || undefined,
        company: product.company.trim() || 'その他',
        group: product.group.trim() || 'その他',
        variant: product.variant.trim(),
        updatedAt: Date.now(),
      };
      await dbPutProduct(normalized, workspaceIdRef.current);
      const exists = Boolean(prev);
      const next = sortProducts(
        exists
          ? productsRef.current.map((p) => (p.id === normalized.id ? normalized : p))
          : [...productsRef.current, normalized]
      );
      productsRef.current = next;
      setProducts(next);

      void recordAudit(
        'product_edit',
        `${exists ? '更新' : '新規'}: ${normalized.name} (¥${normalized.price} / 在庫${normalized.stock})`
      );

      if (isSheetWriteActive()) {
        await enqueueOutbox(
          'upsertProduct',
          normalized.id,
          { product: normalized },
          baseUpdatedAt
        );
        void flushOutbox();
      }
    },
    [enqueueOutbox, flushOutbox, recordAudit]
  );

  const deleteProduct = useCallback(
    async (id: string) => {
      const target = productsRef.current.find((p) => p.id === id);
      await dbDeleteProduct(id, workspaceIdRef.current);
      const next = productsRef.current.filter((p) => p.id !== id);
      productsRef.current = next;
      setProducts(next);
      setCart((prev) => prev.filter((c) => c.productId !== id));

      if (target) {
        void recordAudit('product_delete', `削除: ${target.name}`);
      }

      if (isSheetWriteActive() && target) {
        await enqueueOutbox('deleteProduct', target.id, {
          id: target.id,
          jan: target.jan,
          productCode: target.productCode,
        });
        void flushOutbox();
      }
    },
    [enqueueOutbox, flushOutbox, recordAudit]
  );

  const adjustStock = useCallback(
    async (id: string, newStock: number, updateInitial = false) => {
      const clamped = Math.max(0, Math.round(newStock));
      const target = productsRef.current.find((p) => p.id === id);
      if (!target) return;
      const baseUpdatedAt = target.updatedAt;
      const updated: Product = {
        ...target,
        stock: clamped,
        initialStock: updateInitial ? clamped : Math.max(target.initialStock, clamped),
        updatedAt: Date.now(),
      };
      await dbPutProduct(updated, workspaceIdRef.current);
      const next = productsRef.current.map((p) => (p.id === id ? updated : p));
      productsRef.current = next;
      setProducts(next);

      void recordAudit('stock_adjust', `${target.name}: ${target.stock} → ${clamped}`);

      if (isSheetWriteActive()) {
        await enqueueOutbox('upsertProduct', updated.id, { product: updated }, baseUpdatedAt);
        void flushOutbox();
      }
    },
    [enqueueOutbox, flushOutbox, recordAudit]
  );

  const togglePinProduct = useCallback(async (id: string) => {
    const target = productsRef.current.find((p) => p.id === id);
    if (!target) return;
    const updated: Product = { ...target, pinned: !target.pinned };
    await dbPutProduct(updated, workspaceIdRef.current);
    const next = productsRef.current.map((p) => (p.id === id ? updated : p));
    productsRef.current = next;
    setProducts(next);
  }, []);

  const resolveSyncConflict = useCallback(
    async (conflictId: string, choice: 'use_remote' | 'force_local') => {
      const target = syncConflicts.find((c) => c.id === conflictId);
      if (!target) return;
      setSyncConflicts((prev) => prev.filter((c) => c.id !== conflictId));

      if (choice === 'use_remote') {
        const merged = attachLocalImages([target.remoteProduct], productsRef.current)[0];
        await dbPutProduct(merged, workspaceIdRef.current);
        const next = sortProducts(
          productsRef.current.map((p) => (p.id === merged.id ? merged : p))
        );
        productsRef.current = next;
        setProducts(next);
      } else {
        await enqueueOutbox('upsertProduct', target.localProduct.id, {
          product: { ...target.localProduct, updatedAt: Date.now() },
          force: true,
        });
        void flushOutbox();
      }
    },
    [syncConflicts, enqueueOutbox, flushOutbox]
  );

  const importProducts = useCallback(
    async (incoming: Product[], mode: 'merge' | 'replace'): Promise<number> => {
      if (mode === 'replace') {
        const withImages = attachLocalImages(incoming, productsRef.current);
        await dbPutProducts(withImages, true, workspaceIdRef.current);
        productsRef.current = withImages;
        setProducts(withImages);
        setCart([]);
        if (isSheetWriteActive()) {
          const url = settingsRef.current.spreadsheet.webAppUrl.trim();
          syncProductsToSpreadsheet(url, withImages).catch(() => {});
        }
        return incoming.length;
      }

      const byKey = new Map<string, Product>();
      for (const p of productsRef.current) {
        const key = normalizeJan(p.jan) || p.productCode || p.id;
        byKey.set(key, p);
      }
      for (const item of incoming) {
        const key = normalizeJan(item.jan) || item.productCode || item.id;
        const existing = byKey.get(key);
        if (existing) {
          byKey.set(key, {
            ...existing,
            ...item,
            id: existing.id,
            imageDataUrl: item.imageDataUrl ?? existing.imageDataUrl,
            updatedAt: Date.now(),
          });
        } else {
          byKey.set(key, item);
        }
      }
      const merged = sortProducts(Array.from(byKey.values()));
      await dbPutProducts(merged, false, workspaceIdRef.current);
      productsRef.current = merged;
      setProducts(merged);

      if (isSheetWriteActive()) {
        const url = settingsRef.current.spreadsheet.webAppUrl.trim();
        syncProductsToSpreadsheet(url, merged).catch(() => {});
      }
      return incoming.length;
    },
    []
  );

  const pullProductsFromSheet = useCallback(
    async (mode: 'merge' | 'replace'): Promise<{ ok: boolean; count: number; error?: string }> => {
      const url = settingsRef.current.spreadsheet.webAppUrl.trim();
      if (!url) {
        return { ok: false, count: 0, error: 'ウェブアプリURLが設定されていません。' };
      }
      setSheetSyncState('syncing');
      const res = await pullProductsFromSpreadsheet(url, getSheetReadAuth());
      if (!res.ok) {
        setSheetSyncState('error');
        setSheetSyncError(res.error ?? '読み込みに失敗しました');
        return { ok: false, count: 0, error: res.error };
      }

      if (mode === 'replace') {
        await applyAuthoritativeSheetProducts(res.products);
      } else {
        const byKey = new Map<string, Product>();
        for (const p of productsRef.current) {
          byKey.set(normalizeJan(p.jan) || p.productCode || p.id, p);
        }
        for (const item of res.products) {
          const key = normalizeJan(item.jan) || item.productCode || item.id;
          const existing = byKey.get(key);
          byKey.set(
            key,
            existing ? { ...existing, ...item, imageDataUrl: existing.imageDataUrl } : item
          );
        }
        const merged = sortProducts(Array.from(byKey.values()));
        await dbPutProducts(merged, false, workspaceIdRef.current);
        productsRef.current = merged;
        setProducts(merged);
      }

      if (res.shiftOperators?.length) {
        await mergeShiftOperators(res.shiftOperators);
      }

      setSheetSyncError(null);
      await persistSpreadsheetMeta({
        spreadsheetTitle: res.spreadsheetName ?? settingsRef.current.spreadsheet.spreadsheetTitle,
        lastSyncedAt: Date.now(),
        lastSyncError: undefined,
      });
      refreshSyncBadge(null);
      return { ok: true, count: res.products.length };
    },
    [applyAuthoritativeSheetProducts, getSheetReadAuth, mergeShiftOperators, persistSpreadsheetMeta, refreshSyncBadge]
  );

  const saveAndSendCashCount = useCallback(
    async (
      record: CashCountRecord
    ): Promise<{ ok: boolean; savedLocally: boolean; error?: string }> => {
      const enriched: CashCountRecord = {
        ...record,
        registerId: record.registerId || settingsRef.current.registerId || 'R1',
        operatorName: record.operatorName || settingsRef.current.currentOperator || '担当A',
        sheetSynced: false,
      };
      await dbPutCashCount(enriched, workspaceIdRef.current);
      setCashCounts((prev) => [enriched, ...prev.filter((c) => c.id !== enriched.id)]);

      void recordAudit(
        'cash_close',
        `${enriched.businessDate} レジ締め確定 (過不足: ¥${enriched.discrepancy.toLocaleString()})`
      );

      const url = settingsRef.current.spreadsheet.webAppUrl.trim();
      if (!url || !settingsRef.current.spreadsheet.enabled || sessionRef.current?.mode === 'practice') {
        return { ok: true, savedLocally: true };
      }
      if (!getSheetWriteKey(url)) {
        return {
          ok: false,
          savedLocally: true,
          error: '端末には保存しましたが、書き込みキーがないためスプレッドシート送信をスキップしました。',
        };
      }

      await enqueueOutbox('recordCashCount', enriched.id, enriched);
      const flushed = await flushOutbox();
      return { ok: flushed.ok, savedLocally: true, error: flushed.error };
    },
    [enqueueOutbox, flushOutbox, recordAudit]
  );

  const setDailyFloat = useCallback(async (businessDate: string, amount: number) => {
    const clamped = Math.max(0, Math.round(amount));
    const merged: BazaarSettings = {
      ...settingsRef.current,
      dailyFloats: {
        ...(settingsRef.current.dailyFloats ?? {}),
        [businessDate]: clamped,
      },
    };
    await dbSaveSettings(merged, workspaceIdRef.current);
    settingsRef.current = merged;
    setSettings(merged);
  }, []);

  const setCurrentOperator = useCallback(
    async (name: string) => {
      const clean = name.trim();
      if (!clean) return;
      const prev = settingsRef.current.currentOperator;
      const ops = Array.from(new Set([...(settingsRef.current.operators || []), clean]));
      const merged: BazaarSettings = {
        ...settingsRef.current,
        currentOperator: clean,
        operators: ops,
      };
      await dbSaveSettings(merged, workspaceIdRef.current);
      settingsRef.current = merged;
      setSettings(merged);
      if (prev !== clean) {
        void recordAudit('shift_handover', `担当者交代: ${prev} → ${clean}`);
      }
    },
    [recordAudit]
  );

  const addOperatorName = useCallback(async (name: string) => {
    const clean = name.trim();
    if (!clean) return;
    const ops = Array.from(new Set([...(settingsRef.current.operators || []), clean]));
    const merged: BazaarSettings = { ...settingsRef.current, operators: ops };
    await dbSaveSettings(merged, workspaceIdRef.current);
    settingsRef.current = merged;
    setSettings(merged);
  }, []);

  const loadBazaarCatalogProducts = useCallback(async () => {
    const catalogProducts = createBazaarCatalogProducts();
    await dbPutProducts(catalogProducts, false, workspaceIdRef.current);
    await dbSetMeta('initialized', true, workspaceIdRef.current);
    const all = await dbGetAllProducts(workspaceIdRef.current);
    productsRef.current = sortProducts(all);
    setProducts(productsRef.current);
  }, []);

  const loadSampleProducts = loadBazaarCatalogProducts;

  const clearAllProducts = useCallback(async () => {
    await dbClearProducts(workspaceIdRef.current);
    await dbSetMeta('initialized', true, workspaceIdRef.current);
    productsRef.current = [];
    setProducts([]);
    setCart([]);
    setSpotlightProduct(null);
  }, []);

  const updateSettings = useCallback(
    async (next: Partial<BazaarSettings>) => {
      const merged: BazaarSettings = {
        ...settingsRef.current,
        ...next,
        spreadsheet: {
          ...settingsRef.current.spreadsheet,
          ...(next.spreadsheet ?? {}),
        },
      };
      await dbSaveSettings(merged, workspaceIdRef.current);
      settingsRef.current = merged;
      setSettings(merged);
      refreshSyncBadge();
    },
    [refreshSyncBadge]
  );

  const regenerateRoomCode = useCallback(async () => {
    const next = generateRoomCode(4);
    await dbSetMeta('roomCode', next, workspaceIdRef.current);
    setRoomCode(next);
    if (sessionRef.current) {
      const activePass = getActiveSessionPassword();
      const nextHash = activePass
        ? await computeSessionPassHash(next, activePass)
        : sessionRef.current.passHash;
      const updatedSession: BazaarSession = {
        ...sessionRef.current,
        code4: next,
        passHash: nextHash,
      };
      await dbSetMeta('activeSession', updatedSession, workspaceIdRef.current);
      sessionRef.current = updatedSession;
      setSession(updatedSession);
      upsertSavedWorkspace({
        id: workspaceIdRef.current,
        name: settingsRef.current.bazaarName,
        code4: next,
        mode: updatedSession.mode,
        role: updatedSession.role,
        createdAt: updatedSession.unlockedAt,
        lastOpenedAt: Date.now(),
        spreadsheetLinked: updatedSession.spreadsheetLinked,
        spreadsheetTitle: updatedSession.spreadsheetTitle,
      });
      setSavedWorkspaces(listSavedWorkspaces());

      const url = settingsRef.current.spreadsheet.webAppUrl.trim();
      const wk = url ? getSheetWriteKey(url) : '';
      if (
        updatedSession.mode !== 'practice' &&
        settingsRef.current.spreadsheet.enabled &&
        url &&
        wk
      ) {
        registerSessionToSpreadsheet(
          url,
          {
            code4: next,
            passHash: nextHash,
            bazaarName: settingsRef.current.bazaarName,
          },
          wk
        ).catch(() => {});
      }
    }
    return next;
  }, []);

  const startNewSession = useCallback(
    async (params: {
      code4: string;
      password: string;
      adminPassword?: string;
      bazaarName?: string;
      mode?: BazaarWorkspaceMode;
      carryOverProducts?: boolean;
      registerId?: string;
      sheetUrl?: string;
      spreadsheetDocUrl?: string;
      writeKey?: string;
      linkSpreadsheet?: boolean;
    }): Promise<{ ok: boolean; error?: string; warning?: string }> => {
      const mode: BazaarWorkspaceMode = 'production';
      const code4 = normalizePin4(params.code4);
      if (!isValidPin4(code4)) {
        return { ok: false, error: '4桁の数字コード（0000〜9999）を入力してください。' };
      }
      const password = params.password.trim();
      if (password.length < 4) {
        return { ok: false, error: '参加用パスワードは4文字以上で設定してください。' };
      }
      const adminPassRaw = (params.adminPassword ?? '').trim();
      if (adminPassRaw && adminPassRaw.length < 4) {
        return { ok: false, error: '管理者パスワードは4文字以上で設定してください。' };
      }

      const passHash = await computeSessionPassHash(code4, password, 'join');
      const adminPassHash = await computeSessionPassHash(
        code4,
        adminPassRaw || password,
        'admin'
      );
      const bazaarName = (params.bazaarName ?? '').trim() || PROJECT_CONFIG.projectName;
      const registerId =
        (params.registerId || PROJECT_CONFIG.defaultRegisterId).trim().toUpperCase() || 'R1';

      const sheetUrl = (params.sheetUrl ?? '').trim();
      const writeKey = (params.writeKey ?? '').trim();
      const shouldLinkSheet = Boolean(params.linkSpreadsheet !== false && sheetUrl);

      let spreadsheetTitle: string | undefined = PROJECT_CONFIG.spreadsheetTitle;
      let resolvedDocUrl: string | undefined =
        (params.spreadsheetDocUrl ?? '').trim() || undefined;
      let warning: string | undefined;

      if (shouldLinkSheet) {
        const ping = await pingSpreadsheet(sheetUrl, writeKey);
        if (!ping.ok) {
          return {
            ok: false,
            error:
              ping.error ??
              'スプレッドシートへの接続に失敗しました。URLと書き込みキーを確認してください。',
          };
        }
        spreadsheetTitle = ping.spreadsheetName || spreadsheetTitle;
        if (ping.spreadsheetUrl) {
          resolvedDocUrl = ping.spreadsheetUrl;
        }
        if (writeKey) {
          saveSheetWriteKey(sheetUrl, writeKey);
          const reg = await registerSessionToSpreadsheet(
            sheetUrl,
            { code4, passHash, bazaarName },
            writeKey
          );
          if (!reg.ok) {
            warning =
              reg.error ??
              'スプレッドシートへの4桁コード登録をスキップしました（Apps Scriptの更新が必要な場合があります）。';
          }
        }
      }

      // Always operate on the single unified dataset
      const targetWsId = SINGLE_WORKSPACE_ID;
      setActiveWorkspaceId(targetWsId);
      workspaceIdRef.current = targetWsId;
      setWorkspaceId(targetWsId);

      const [existingProducts, existingSales, existingOutbox, existingCash, existingAudit, existingSettings] =
        await Promise.all([
          dbGetAllProducts(targetWsId),
          dbGetAllSales(targetWsId),
          dbGetAllOutbox(targetWsId),
          dbGetAllCashCounts(targetWsId),
          dbGetAllAuditLogs(targetWsId),
          dbGetSettings(targetWsId),
        ]);

      let initialProducts = existingProducts.map((p) => hydrateProductWithCatalog(p));
      if (
        initialProducts.length === 0 ||
        (isLegacySampleCatalog(initialProducts) && existingSales.length === 0)
      ) {
        initialProducts = createBazaarCatalogProducts();
        await dbPutProducts(initialProducts, true, targetWsId);
      } else if (initialProducts.some((p, i) => p !== existingProducts[i])) {
        await dbPutProducts(initialProducts, false, targetWsId);
      }

      const finalDocUrl =
        resolvedDocUrl ||
        existingSettings.spreadsheet.spreadsheetDocUrl ||
        PROJECT_CONFIG.spreadsheetDocUrl;

      const nextSettings: BazaarSettings = {
        ...existingSettings,
        bazaarName,
        registerId,
        spreadsheet: {
          ...existingSettings.spreadsheet,
          enabled: shouldLinkSheet,
          webAppUrl: shouldLinkSheet ? sheetUrl : '',
          spreadsheetDocUrl: finalDocUrl,
          spreadsheetTitle:
            spreadsheetTitle ||
            existingSettings.spreadsheet.spreadsheetTitle ||
            PROJECT_CONFIG.spreadsheetTitle,
          autoSyncOnSale: true,
          autoPullFromSheet: true,
          lastSyncError: undefined,
        },
      };

      const channelId = passHash.slice(0, 12);
      const nextSession: BazaarSession = {
        workspaceId: targetWsId,
        mode,
        channelId,
        code4,
        passHash,
        adminPassHash,
        role: 'admin',
        registerId,
        unlockedAt: Date.now(),
        spreadsheetLinked: shouldLinkSheet,
        spreadsheetTitle: shouldLinkSheet ? spreadsheetTitle : undefined,
      };

      await Promise.all([
        dbSaveSettings(nextSettings, targetWsId),
        dbSetMeta('roomCode', code4, targetWsId),
        dbSetMeta('activeSession', nextSession, targetWsId),
        dbSetMeta('initialized', true, targetWsId),
      ]);

      upsertSavedWorkspace({
        id: targetWsId,
        name: bazaarName,
        code4,
        mode,
        role: 'admin',
        createdAt: nextSession.unlockedAt,
        lastOpenedAt: Date.now(),
        spreadsheetLinked: shouldLinkSheet,
        spreadsheetTitle: shouldLinkSheet ? spreadsheetTitle : undefined,
      });
      setSavedWorkspaces(listSavedWorkspaces());

      setActiveSessionPassword(password);
      setAdminElevatedFlag(true);
      setAdminElevated(true);

      productsRef.current = sortProducts(initialProducts);
      salesRef.current = existingSales;
      outboxRef.current = existingOutbox;
      settingsRef.current = nextSettings;
      sessionRef.current = nextSession;
      cartRef.current = [];
      lastCompletedSaleRef.current = null;

      setProducts(productsRef.current);
      setSales(existingSales);
      setCashCounts(existingCash);
      setAuditLogs(existingAudit);
      setOutbox(existingOutbox);
      setSettings(nextSettings);
      setRoomCode(code4);
      setSession(nextSession);
      setSessionUnlocked(true);
      setCart([]);
      setSpotlightProduct(null);
      setLastCompletedSale(null);
      setInitialPullWarning(null);
      refreshSyncBadge(null);

      void recordAudit(
        'session_start',
        `ログイン開始（コード ${code4} / ${bazaarName}${shouldLinkSheet ? ` / シート連携済` : ''}）`
      );

      // Sync safely with the single linked spreadsheet: pull authoritative sheet products first so we never clobber existing data
      if (shouldLinkSheet) {
        const pulled = await pullProductsFromSpreadsheet(sheetUrl, {
          writeKey: writeKey || undefined,
          code4,
          passHash,
          role: 'admin',
        });
        if (pulled.ok && pulled.shiftOperators?.length) {
          await mergeShiftOperators(pulled.shiftOperators);
        }
        if (pulled.ok && pulled.products.length > 0) {
          await applyAuthoritativeSheetProducts(pulled.products);
          await persistSpreadsheetMeta({ lastSyncedAt: Date.now(), lastSyncError: undefined });
          setSheetSyncState('synced');
        } else if (writeKey) {
          const syncRes = await syncAllToSheet();
          if (!syncRes.ok) {
            warning = syncRes.error;
            setInitialPullWarning(`初回スプレッドシート同期に失敗しました: ${syncRes.error}`);
          }
        } else if (!pulled.ok) {
          warning = pulled.error;
          setInitialPullWarning(`初回商品データの取得に失敗しました: ${pulled.error}`);
        }
      }

      return { ok: true, warning };
    },
    [
      applyAuthoritativeSheetProducts,
      mergeShiftOperators,
      persistSpreadsheetMeta,
      recordAudit,
      refreshSyncBadge,
      syncAllToSheet,
    ]
  );

  const joinSyncedSession = useCallback(
    async (params: {
      code4: string;
      password: string;
      role: SessionRole;
      syncedPayload?: SessionSyncPayload;
      directSheetUrl?: string;
      directWriteKey?: string;
      sheetAuthToken?: string;
      spreadsheetTitle?: string;
      initialProducts?: Product[];
    }): Promise<{ ok: boolean; error?: string; warning?: string }> => {
      const code4 = normalizePin4(params.code4);
      if (!isValidPin4(code4)) {
        return { ok: false, error: '4桁の数字コードを入力してください。' };
      }
      const password = params.password.trim();
      if (!password) {
        return { ok: false, error: 'パスワードを入力してください。' };
      }

      const passHash = await computeSessionPassHash(code4, password, 'join');
      const synced = params.syncedPayload;
      const sheetUrl = (synced?.spreadsheetUrl || params.directSheetUrl || '').trim();
      const sheetEnabled = Boolean(sheetUrl && (synced ? synced.spreadsheetEnabled : true));
      const sheetTitle = synced?.spreadsheetTitle || params.spreadsheetTitle;
      const mode: BazaarWorkspaceMode = 'production';
      const targetWsId = synced?.workspaceId || SINGLE_WORKSPACE_ID;

      // Save read auth token if provided
      const tokenToSave = synced?.sheetAuthToken || params.sheetAuthToken || '';
      if (sheetUrl && tokenToSave) {
        saveSheetAuthToken(sheetUrl, tokenToSave);
      }

      // Only persist writeKey on explicitly approved register terminals, NEVER on read-only devices!
      let hasWriteKey = false;
      if (sheetUrl && params.role === 'register') {
        const keyToSave = (synced?.writeKey || params.directWriteKey || '').trim();
        if (keyToSave) {
          saveSheetWriteKey(sheetUrl, keyToSave);
          hasWriteKey = true;
        }
      }

      setActiveWorkspaceId(targetWsId);
      workspaceIdRef.current = targetWsId;
      setWorkspaceId(targetWsId);

      const existingSettings = await dbGetSettings(targetWsId);
      const nextSettings: BazaarSettings = {
        ...existingSettings,
        operators: Array.from(new Set([
          ...existingSettings.operators,
          ...(synced?.operators ?? []),
        ].map((name) => name.trim()).filter(Boolean))),
        bazaarName: synced?.bazaarName || existingSettings.bazaarName,
        subtitle: synced?.subtitle || existingSettings.subtitle,
        welcomeMessage: synced?.welcomeMessage || existingSettings.welcomeMessage,
        registerId: synced?.registerId || (params.role === 'register' ? 'R2' : 'R1'),
        spreadsheet: {
          ...existingSettings.spreadsheet,
          enabled: sheetEnabled,
          webAppUrl: sheetUrl || existingSettings.spreadsheet.webAppUrl,
          spreadsheetDocUrl:
            synced?.spreadsheetDocUrl ||
            existingSettings.spreadsheet.spreadsheetDocUrl ||
            PROJECT_CONFIG.spreadsheetDocUrl,
          spreadsheetTitle:
            sheetTitle ||
            existingSettings.spreadsheet.spreadsheetTitle ||
            PROJECT_CONFIG.spreadsheetTitle,
          autoSyncOnSale: params.role === 'register' && hasWriteKey,
          autoPullFromSheet: true,
          lastSyncError: undefined,
        },
      };

      const nextSession: BazaarSession = {
        workspaceId: targetWsId,
        mode,
        channelId: synced?.channelId || passHash.slice(0, 12),
        code4,
        passHash,
        role: params.role,
        registerId: nextSettings.registerId,
        unlockedAt: Date.now(),
        spreadsheetLinked: sheetEnabled,
        spreadsheetTitle: sheetEnabled ? sheetTitle : undefined,
        readOnly: params.role !== 'register' || !hasWriteKey,
      };

      await Promise.all([
        dbSaveSettings(nextSettings, targetWsId),
        dbSetMeta('roomCode', code4, targetWsId),
        dbSetMeta('activeSession', nextSession, targetWsId),
        dbSetMeta('initialized', true, targetWsId),
      ]);

      upsertSavedWorkspace({
        id: targetWsId,
        name: nextSettings.bazaarName,
        code4,
        mode,
        role: params.role,
        createdAt: nextSession.unlockedAt,
        lastOpenedAt: Date.now(),
        spreadsheetLinked: sheetEnabled,
        spreadsheetTitle: sheetEnabled ? sheetTitle : undefined,
      });
      setSavedWorkspaces(listSavedWorkspaces());

      setActiveSessionPassword(password);
      setAdminElevatedFlag(false);
      setAdminElevated(false);

      const existingSales = await dbGetAllSales(targetWsId);
      const existingOutbox = await dbGetAllOutbox(targetWsId);
      const existingCash = await dbGetAllCashCounts(targetWsId);
      const existingAudit = await dbGetAllAuditLogs(targetWsId);

      settingsRef.current = nextSettings;
      sessionRef.current = nextSession;
      salesRef.current = existingSales;
      outboxRef.current = existingOutbox;

      setSettings(nextSettings);
      setRoomCode(code4);
      setSession(nextSession);
      setSales(existingSales);
      setOutbox(existingOutbox);
      setCashCounts(existingCash);
      setAuditLogs(existingAudit);
      setSessionUnlocked(true);
      setInitialPullWarning(null);

      let warning: string | undefined;
      if (params.initialProducts && params.initialProducts.length > 0) {
        await applyAuthoritativeSheetProducts(params.initialProducts);
      } else if (sheetEnabled && sheetUrl) {
        const pulled = await pullProductsFromSpreadsheet(sheetUrl, {
          authToken: tokenToSave || getSheetAuthToken(sheetUrl) || undefined,
          code4,
          passHash,
          role: params.role,
          writeKey: hasWriteKey ? getSheetWriteKey(sheetUrl) : undefined,
        });
        if (pulled.ok && pulled.shiftOperators?.length) {
          await mergeShiftOperators(pulled.shiftOperators);
        }
        if (pulled.ok && pulled.products.length > 0) {
          await applyAuthoritativeSheetProducts(pulled.products);
          await persistSpreadsheetMeta({ lastSyncedAt: Date.now(), lastSyncError: undefined });
        } else if (!pulled.ok) {
          warning = pulled.error;
          setInitialPullWarning(`初回の商品取得に失敗しました: ${pulled.error}`);
        }
      } else {
        const localProds = await dbGetAllProducts(targetWsId);
        productsRef.current = localProds;
        setProducts(localProds);
      }

      refreshSyncBadge(warning ?? null);
      return { ok: true, warning };
    },
    [applyAuthoritativeSheetProducts, mergeShiftOperators, persistSpreadsheetMeta, refreshSyncBadge]
  );

  const unlockSavedSession = useCallback(
    async (
      password: string,
      targetWorkspaceId?: string
    ): Promise<{ ok: boolean; error?: string }> => {
      const wsId = targetWorkspaceId || SINGLE_WORKSPACE_ID;
      const saved =
        wsId === workspaceIdRef.current && sessionRef.current
          ? sessionRef.current
          : await dbGetMeta<BazaarSession>('activeSession', wsId);

      if (!saved) {
        return { ok: false, error: '保存されているセッションがありません。' };
      }
      const trimmed = password.trim();
      if (!trimmed) {
        return { ok: false, error: 'パスワードを入力してください。' };
      }

      const joinHash = await computeSessionPassHash(saved.code4, trimmed, 'join');
      const adminHash = await computeSessionPassHash(saved.code4, trimmed, 'admin');
      const matchedJoin = joinHash === saved.passHash;
      const matchedAdmin = Boolean(saved.adminPassHash && adminHash === saved.adminPassHash);

      if (!matchedJoin && !matchedAdmin) {
        return { ok: false, error: 'パスワードが正しくありません。' };
      }

      if (wsId !== workspaceIdRef.current) {
        await loadWorkspaceIntoState(wsId, { autoUnlock: true });
      }
      setActiveSessionPassword(trimmed);
      const isAdminRole = saved.role === 'admin' || saved.role === 'host';
      const elevated = matchedAdmin || (isAdminRole && !saved.adminPassHash);
      setAdminElevatedFlag(elevated);
      setAdminElevated(elevated);
      setSessionUnlocked(true);
      if (settingsRef.current.spreadsheet.enabled && settingsRef.current.spreadsheet.webAppUrl.trim()) {
        void pullProductsFromSheet('replace');
      }
      return { ok: true };
    },
    [loadWorkspaceIntoState, pullProductsFromSheet]
  );

  const verifyAdminElevation = useCallback(
    async (password: string): Promise<{ ok: boolean; error?: string }> => {
      const cur = sessionRef.current;
      if (!cur) return { ok: false, error: 'セッションがありません。' };
      const trimmed = password.trim();
      if (!trimmed) return { ok: false, error: '管理者パスワードを入力してください。' };

      const adminHash = await computeSessionPassHash(cur.code4, trimmed, 'admin');
      const joinHash = await computeSessionPassHash(cur.code4, trimmed, 'join');
      const ok = cur.adminPassHash ? adminHash === cur.adminPassHash : joinHash === cur.passHash;
      if (!ok) {
        return { ok: false, error: '管理者パスワードが一致しません。' };
      }
      setAdminElevatedFlag(true);
      setAdminElevated(true);
      return { ok: true };
    },
    []
  );

  const verifySessionPassword = useCallback(async (password: string): Promise<boolean> => {
    const cur = sessionRef.current;
    if (!cur) return false;
    const trimmed = password.trim();
    if (!trimmed) return false;
    const joinHash = await computeSessionPassHash(cur.code4, trimmed, 'join');
    const adminHash = await computeSessionPassHash(cur.code4, trimmed, 'admin');
    return joinHash === cur.passHash || (Boolean(cur.adminPassHash) && adminHash === cur.adminPassHash);
  }, []);

  const lockSession = useCallback(() => {
    setActiveSessionPassword('');
    setAdminElevatedFlag(false);
    setAdminElevated(false);
    setSessionUnlocked(false);
  }, []);

  const buildEncryptedSessionForClient = useCallback(
    async (
      role: ClientRole,
      requestWriteAccess: boolean
    ): Promise<EncryptedBlob | undefined> => {
      const curSession = sessionRef.current;
      const activePass = getActiveSessionPassword();
      if (!curSession || !activePass) return undefined;

      const s = settingsRef.current;
      const url = s.spreadsheet.webAppUrl.trim();
      const allowWriteKey = role === 'register' && requestWriteAccess;

      const payload: SessionSyncPayload = {
        operators: role === 'register' ? s.operators : undefined,
        workspaceId: curSession.workspaceId,
        mode: curSession.mode,
        channelId: curSession.channelId,
        code4: curSession.code4,
        bazaarName: s.bazaarName,
        subtitle: s.subtitle,
        welcomeMessage: s.welcomeMessage,
        spreadsheetUrl: url,
        spreadsheetDocUrl: s.spreadsheet.spreadsheetDocUrl || PROJECT_CONFIG.spreadsheetDocUrl,
        spreadsheetTitle: s.spreadsheet.spreadsheetTitle || PROJECT_CONFIG.spreadsheetTitle,
        spreadsheetEnabled: Boolean(s.spreadsheet.enabled && url),
        registerId: role === 'register' ? 'R2' : s.registerId,
        sheetAuthToken: url ? getSheetAuthToken(url) || undefined : undefined,
        writeKey: allowWriteKey && url ? getSheetWriteKey(url) || undefined : undefined,
      };

      const encrypted = await encryptSessionPayload(curSession.code4, activePass, payload);
      return encrypted ?? undefined;
    },
    []
  );

  const restoreBackup = useCallback(
    async (data: {
      settings?: BazaarSettings;
      products: Product[];
      sales: SaleRecord[];
      cashCounts?: CashCountRecord[];
    }) => {
      const result = await dbRestoreBackupAtomic(data, workspaceIdRef.current);
      productsRef.current = result.products;
      salesRef.current = result.sales;
      setProducts(result.products);
      setSales(result.sales);
      if (result.settings) {
        settingsRef.current = result.settings;
        setSettings(result.settings);
      }
      if (Array.isArray(data.cashCounts)) {
        setCashCounts(data.cashCounts);
      }
      cartRef.current = [];
      lastCompletedSaleRef.current = null;
      setCart([]);
      setSpotlightProduct(null);
      setLastCompletedSale(null);
      setHasPreRestoreSnapshot(Boolean(getPreRestoreSnapshot()));
      void recordAudit(
        'backup_restore',
        `バックアップ復元（商品${result.products.length}件 / 売上${result.sales.length}件）`
      );
    },
    [recordAudit]
  );

  const restorePreRestoreSnapshot = useCallback(async (): Promise<{
    ok: boolean;
    error?: string;
  }> => {
    const snap = getPreRestoreSnapshot();
    if (!snap) return { ok: false, error: '復元前の自動退避データがありません。' };
    try {
      await restoreBackup({
        settings: snap.settings,
        products: snap.products,
        sales: snap.sales,
      });
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : '退避データからの復元に失敗しました。',
      };
    }
  }, [restoreBackup]);

  const unsyncedSalesCount = useMemo(
    () => sales.filter((s) => !s.sheetSynced).length,
    [sales]
  );

  const pendingOutboxCount = outbox.length;

  const isAdminAuthorized = Boolean(
    session &&
      ((session.role === 'admin' || session.role === 'host') || adminElevated)
  );

  const isPracticeMode = false;

  const [tenderPreview, setTenderPreview] = useState<number>();
  const customerDisplayState = useMemo<CustomerDisplayState>(() => {
    const phase: CustomerDisplayState['phase'] =
      cart.length > 0 ? 'scanning' : lastCompletedSale ? 'completed' : 'idle';

    const activeCountriesMap = new Map<string, string>();
    if (phase === 'scanning') {
      for (const item of cart) {
        activeCountriesMap.set(item.countryCode, item.countryName);
      }
    } else if (phase === 'completed' && lastCompletedSale) {
      for (const item of lastCompletedSale.items) {
        const prod = products.find((p) => p.id === item.productId);
        activeCountriesMap.set(prod?.countryCode ?? 'OTHER', item.countryName);
      }
    }

    const countriesInCart = Array.from(activeCountriesMap.entries()).map(([code, name]) => ({
      code,
      name,
    }));

    const amountForImpact =
      phase === 'completed' && lastCompletedSale ? lastCompletedSale.totalAmount : totalAmount;
    const impactEnabled = settings.impactMessageEnabled !== false;
    const impact = resolveImpact(
      amountForImpact,
      countriesInCart.map((c) => c.name),
      settings.impactTiers
    );

    const showcaseProducts = (() => {
      const pool = products.filter((p) => p.stock > 0);
      const src = pool.length >= 6 ? pool : products;
      const sn = src.filter((p) => p.company === 'シャプラニール');
      const pt = src.filter((p) => p.company === 'People Tree');
      const other = src.filter((p) => p.company !== 'シャプラニール' && p.company !== 'People Tree');
      const mixed: Product[] = [];
      const maxLen = Math.max(sn.length, pt.length);
      for (let i = 0; i < maxLen && mixed.length < 12; i++) {
        if (i < sn.length && mixed.length < 12) mixed.push(sn[i]);
        if (i < pt.length && mixed.length < 12) mixed.push(pt[i]);
      }
      for (const p of other) {
        if (mixed.length >= 12) break;
        mixed.push(p);
      }
      return mixed;
    })();

    return {
      phase,
      registerId: settings.registerId,
      tenderPreview: phase === 'scanning' ? tenderPreview : undefined,
      bazaarName: settings.bazaarName,
      subtitle: settings.subtitle,
      welcomeMessage: settings.welcomeMessage,
      cart,
      totalAmount,
      totalCount,
      spotlightProduct,
      lastCompletedSale,
      showcaseProducts,
      impactMessageEnabled: impactEnabled,
      cloudReceiptEnabled: settings.cloudReceiptEnabled !== false,
      impactTitle: impactEnabled ? impact.title : '',
      impactMessage: impactEnabled ? `${impact.countryLine} ${impact.message}` : '',
      countriesInCart,
      updatedAt: Date.now(),
    };
  }, [cart, lastCompletedSale, products, settings, spotlightProduct, totalAmount, totalCount, tenderPreview]);

  return {
    loaded,
    workspaceId,
    savedWorkspaces,
    session,
    sessionUnlocked,
    isAdminAuthorized,
    isPracticeMode,
    products,
    sales,
    cashCounts,
    auditLogs,
    outbox,
    syncConflicts,
    oversoldWarnings,
    initialPullWarning,
    settings,
    roomCode,
    cart,
    spotlightProduct,
    lastCompletedSale,
    lastFeedback,
    customerDisplayState,
    setTenderPreview,
    totalAmount,
    totalCount,
    startNewSession,
    joinSyncedSession,
    unlockSavedSession,
    verifyAdminElevation,
    verifySessionPassword,
    lockSession,
    buildEncryptedSessionForClient,
    getSheetReadAuth,
    sheetSyncState,
    sheetSyncError,
    unsyncedSalesCount,
    pendingOutboxCount,
    flushOutbox,
    syncAllToSheet,
    reconcileSheetStock,
    pullProductsFromSheet,
    resolveSyncConflict,
    dismissOversoldWarnings: () => setOversoldWarnings([]),
    dismissInitialPullWarning: () => setInitialPullWarning(null),
    saveAndSendCashCount,
    setDailyFloat,
    setCurrentOperator,
    addOperatorName,
    recordAudit,
    addProductByJan,
    addProductById,
    undoScannedProduct,
    updateCartQty,
    removeFromCart,
    clearCart,
    dismissCompletedSale,
    completeSale,
    cancelSale,
    clearAllSales,
    resetAllTransactions,
    saveProduct,
    deleteProduct,
    adjustStock,
    togglePinProduct,
    importProducts,
    loadSampleProducts,
    loadBazaarCatalogProducts,
    clearAllProducts,
    updateSettings,
    regenerateRoomCode,
    restoreBackup,
    restorePreRestoreSnapshot,
    hasPreRestoreSnapshot,
  };
}
