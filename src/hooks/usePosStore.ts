import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BazaarSettings,
  CartItem,
  CashCountRecord,
  CustomerDisplayState,
  Product,
  SaleRecord,
  ScanFeedback,
} from '../types';
import {
  createSampleProducts,
  DEFAULT_SETTINGS,
  resolveImpact,
} from '../data/presets';
import {
  dbClearProducts,
  dbClearSales,
  dbDeleteProduct,
  dbGetAllProducts,
  dbGetAllSales,
  dbGetMeta,
  dbGetSettings,
  dbPutProduct,
  dbPutProducts,
  dbPutSale,
  dbPutSales,
  dbSaveSettings,
  dbSetMeta,
} from '../utils/db';
import { getBusinessDateString } from '../utils/csv';
import { normalizeJan } from '../utils/jan';
import { playBeepError, playBeepOk, playCashRegister } from '../utils/sound';
import { generateRoomCode } from '../utils/sync';
import {
  cancelSaleToSpreadsheet,
  pullProductsFromSpreadsheet,
  recordCashCountToSpreadsheet,
  recordSaleToSpreadsheet,
  syncAllToSpreadsheet,
  syncProductsToSpreadsheet,
} from '../utils/sheets';

export type SheetSyncState = 'disabled' | 'idle' | 'syncing' | 'synced' | 'error';

export interface PosStore {
  loaded: boolean;
  products: Product[];
  sales: SaleRecord[];
  settings: BazaarSettings;
  roomCode: string;
  cart: CartItem[];
  spotlightProduct: Product | null;
  lastCompletedSale: SaleRecord | null;
  lastFeedback: ScanFeedback | null;
  customerDisplayState: CustomerDisplayState;
  totalAmount: number;
  totalCount: number;

  // Spreadsheet real-time sync state
  sheetSyncState: SheetSyncState;
  sheetSyncError: string | null;
  unsyncedSalesCount: number;
  syncAllToSheet: () => Promise<{ ok: boolean; error?: string }>;
  pullProductsFromSheet: (mode: 'merge' | 'replace') => Promise<{
    ok: boolean;
    count: number;
    error?: string;
  }>;
  sendCashCountToSheet: (record: CashCountRecord) => Promise<{ ok: boolean; error?: string }>;

  // Cart & Register actions
  addProductByJan: (rawJanOrCode: string, opts?: { playSound?: boolean }) => ScanFeedback;
  addProductById: (productId: string, opts?: { playSound?: boolean }) => ScanFeedback;
  updateCartQty: (productId: string, delta: number) => ScanFeedback | null;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  dismissCompletedSale: () => void;
  completeSale: (receivedAmount: number) => Promise<SaleRecord>;

  // Sales actions
  cancelSale: (saleId: string) => Promise<void>;
  clearAllSales: () => Promise<void>;

  // Product actions
  saveProduct: (product: Product) => Promise<void>;
  deleteProduct: (id: string) => Promise<void>;
  adjustStock: (id: string, newStock: number, updateInitial?: boolean) => Promise<void>;
  importProducts: (incoming: Product[], mode: 'merge' | 'replace') => Promise<number>;
  loadSampleProducts: () => Promise<void>;
  clearAllProducts: () => Promise<void>;

  // Settings & Backup
  updateSettings: (next: Partial<BazaarSettings>) => Promise<void>;
  regenerateRoomCode: () => Promise<string>;
  restoreBackup: (data: {
    settings?: BazaarSettings;
    products: Product[];
    sales: SaleRecord[];
  }) => Promise<void>;
}

function sortProducts(list: Product[]): Product[] {
  return [...list].sort((a, b) => {
    const ka = `${a.company || ''}|${a.group || ''}|${a.variant || a.name}`;
    const kb = `${b.company || ''}|${b.group || ''}|${b.variant || b.name}`;
    return ka.localeCompare(kb, 'ja');
  });
}

export function usePosStore(): PosStore {
  const [loaded, setLoaded] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [settings, setSettings] = useState<BazaarSettings>(DEFAULT_SETTINGS);
  const [roomCode, setRoomCode] = useState<string>('FT2026');

  const [cart, setCart] = useState<CartItem[]>([]);
  const [spotlightProduct, setSpotlightProduct] = useState<Product | null>(null);
  const [lastCompletedSale, setLastCompletedSale] = useState<SaleRecord | null>(null);
  const [lastFeedback, setLastFeedback] = useState<ScanFeedback | null>(null);

  const [sheetSyncState, setSheetSyncState] = useState<SheetSyncState>('disabled');
  const [sheetSyncError, setSheetSyncError] = useState<string | null>(null);

  const productsRef = useRef<Product[]>(products);
  const cartRef = useRef<CartItem[]>(cart);
  const settingsRef = useRef<BazaarSettings>(settings);
  const salesRef = useRef<SaleRecord[]>(sales);

  productsRef.current = products;
  cartRef.current = cart;
  settingsRef.current = settings;
  salesRef.current = sales;

  useEffect(() => {
    let active = true;
    (async () => {
      const [storedProducts, storedSales, storedSettings, initialized, storedRoom] =
        await Promise.all([
          dbGetAllProducts(),
          dbGetAllSales(),
          dbGetSettings(),
          dbGetMeta<boolean>('initialized'),
          dbGetMeta<string>('roomCode'),
        ]);

      let initialProducts = storedProducts;
      if (!initialized && storedProducts.length === 0) {
        initialProducts = createSampleProducts();
        await dbPutProducts(initialProducts);
        await dbSetMeta('initialized', true);
      }

      let code = storedRoom;
      if (!code) {
        code = generateRoomCode(6);
        await dbSetMeta('roomCode', code);
      }

      if (!active) return;
      setProducts(sortProducts(initialProducts));
      setSales(storedSales);
      setSettings(storedSettings);
      setRoomCode(code);
      setSheetSyncState(
        storedSettings.spreadsheet.enabled && storedSettings.spreadsheet.webAppUrl
          ? 'idle'
          : 'disabled'
      );
      setLoaded(true);
    })();
    return () => {
      active = false;
    };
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
      await dbSaveSettings(merged);
    },
    []
  );

  const isSheetAutoActive = () =>
    Boolean(
      settingsRef.current.spreadsheet.enabled &&
        settingsRef.current.spreadsheet.webAppUrl.trim() &&
        settingsRef.current.spreadsheet.autoSyncOnSale
    );

  const syncAllToSheet = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const url = settingsRef.current.spreadsheet.webAppUrl.trim();
    if (!url) {
      return { ok: false, error: 'ウェブアプリURLが設定されていません。' };
    }
    setSheetSyncState('syncing');
    setSheetSyncError(null);

    const res = await syncAllToSpreadsheet(url, productsRef.current, salesRef.current);
    if (res.ok) {
      const now = Date.now();
      const markedSales = salesRef.current.map((s) => ({
        ...s,
        sheetSynced: true,
        sheetSyncedAt: s.sheetSyncedAt ?? now,
      }));
      await dbPutSales(markedSales);
      salesRef.current = markedSales;
      setSales(markedSales);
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
  }, [persistSpreadsheetMeta]);

  // Auto-retry unsynced sales when browser comes back online
  useEffect(() => {
    const onOnline = () => {
      if (!isSheetAutoActive()) return;
      const hasUnsynced = salesRef.current.some((s) => !s.sheetSynced);
      if (hasUnsynced) {
        syncAllToSheet();
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [syncAllToSheet]);

  const triggerProductsBackgroundSync = useCallback(
    (nextProducts: Product[], nextSales: SaleRecord[]) => {
      if (!isSheetAutoActive()) return;
      const url = settingsRef.current.spreadsheet.webAppUrl.trim();
      setSheetSyncState('syncing');
      syncProductsToSpreadsheet(url, nextProducts, nextSales).then(async (res) => {
        if (res.ok) {
          setSheetSyncState('synced');
          setSheetSyncError(null);
          await persistSpreadsheetMeta({
            spreadsheetTitle:
              res.spreadsheetName ?? settingsRef.current.spreadsheet.spreadsheetTitle,
            lastSyncedAt: Date.now(),
            lastSyncError: undefined,
          });
        } else {
          setSheetSyncState('error');
          setSheetSyncError(res.error ?? '同期に失敗しました');
          await persistSpreadsheetMeta({ lastSyncError: res.error });
        }
      });
    },
    [persistSpreadsheetMeta]
  );

  const addProductCore = useCallback(
    (product: Product | undefined, codeForMsg: string, playSound = true): ScanFeedback => {
      const soundOn = playSound && settingsRef.current.soundEnabled;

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

      // Strictly block out-of-stock items
      if (product.stock <= 0) {
        playBeepError(soundOn);
        const fb: ScanFeedback = {
          id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          jan: product.jan || product.productCode || '',
          status: 'out_of_stock',
          message: `売り切れのため追加できません（${product.name}・在庫0）`,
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

      if (currentQty + 1 > product.stock) {
        playBeepError(soundOn);
        const fb: ScanFeedback = {
          id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          jan: product.jan || product.productCode || '',
          status: 'stock_limit',
          message: `在庫上限のため追加できません（${product.name}・在庫残り${product.stock}個）`,
          productName: product.name,
          price: product.price,
          remainingStock: product.stock,
          cartQuantity: currentQty,
          timestamp: Date.now(),
        };
        setLastFeedback(fb);
        return fb;
      }

      const nextQty = currentQty + 1;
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
              quantity: 1,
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
      setLastCompletedSale(null);
      playBeepOk(soundOn);

      const fb: ScanFeedback = {
        id: `fb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        jan: product.jan || product.productCode || '',
        status: 'added',
        message: `${product.name} を追加しました`,
        productName: product.name,
        price: product.price,
        remainingStock: product.stock - nextQty,
        cartQuantity: nextQty,
        timestamp: Date.now(),
      };
      setLastFeedback(fb);
      return fb;
    },
    []
  );

  const addProductByJan = useCallback(
    (rawJanOrCode: string, opts?: { playSound?: boolean }): ScanFeedback => {
      const trimmed = rawJanOrCode.trim();
      const digits = normalizeJan(trimmed);
      const found = productsRef.current.find(
        (p) =>
          (digits.length > 0 && normalizeJan(p.jan) === digits) ||
          (p.productCode &&
            (p.productCode.trim() === trimmed ||
              (digits.length > 0 && normalizeJan(p.productCode) === digits)))
      );
      return addProductCore(found, digits || trimmed, opts?.playSound ?? true);
    },
    [addProductCore]
  );

  const addProductById = useCallback(
    (productId: string, opts?: { playSound?: boolean }): ScanFeedback => {
      const found = productsRef.current.find((p) => p.id === productId);
      return addProductCore(found, found?.jan || found?.productCode || '', opts?.playSound ?? true);
    },
    [addProductCore]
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
      const seq = ((await dbGetMeta<number>('receiptSeq')) ?? salesRef.current.length) + 1;
      await dbSetMeta('receiptSeq', seq);
      const receiptNo = `B-${String(seq).padStart(4, '0')}`;

      const countries = Array.from(new Set(currentCart.map((c) => c.countryName).filter(Boolean)));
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
          quantity: item.quantity,
          subtotal: item.price * item.quantity,
          countryName: item.countryName,
          category: prod?.category ?? 'その他',
        };
      });

      const record: SaleRecord = {
        id: `sale-${now}-${Math.random().toString(36).slice(2, 6)}`,
        receiptNo,
        timestamp: now,
        businessDate: getBusinessDateString(now),
        items: saleItems,
        totalAmount: total,
        receivedAmount,
        changeAmount: receivedAmount - total,
        status: 'completed',
        countries,
        impactMessage: `${impact.countryLine} ${impact.message}`,
        sheetSynced: false,
      };

      const qtyById = new Map(currentCart.map((c) => [c.productId, c.quantity]));
      const updatedProducts = currentProducts.map((p) => {
        const qty = qtyById.get(p.id);
        if (!qty) return p;
        return {
          ...p,
          stock: Math.max(0, p.stock - qty),
          updatedAt: now,
        };
      });

      const nextSales = [record, ...salesRef.current];
      await Promise.all([dbPutSale(record), dbPutProducts(updatedProducts)]);

      productsRef.current = updatedProducts;
      salesRef.current = nextSales;
      cartRef.current = [];
      setProducts(updatedProducts);
      setSales(nextSales);
      setCart([]);
      setSpotlightProduct(null);
      setLastCompletedSale(record);
      playCashRegister(settingsRef.current.soundEnabled);

      // Real-time background push to Google Spreadsheet
      if (isSheetAutoActive()) {
        const url = settingsRef.current.spreadsheet.webAppUrl.trim();
        setSheetSyncState('syncing');
        recordSaleToSpreadsheet(url, record, updatedProducts, nextSales).then(async (res) => {
          if (res.ok) {
            const syncedAt = Date.now();
            const syncedRecord: SaleRecord = {
              ...record,
              sheetSynced: true,
              sheetSyncedAt: syncedAt,
            };
            await dbPutSale(syncedRecord);
            salesRef.current = salesRef.current.map((s) =>
              s.id === record.id ? syncedRecord : s
            );
            setSales(salesRef.current);
            setSheetSyncState('synced');
            setSheetSyncError(null);
            await persistSpreadsheetMeta({
              spreadsheetTitle:
                res.spreadsheetName ?? settingsRef.current.spreadsheet.spreadsheetTitle,
              lastSyncedAt: syncedAt,
              lastSyncError: undefined,
            });
          } else {
            setSheetSyncState('error');
            setSheetSyncError(res.error ?? 'スプレッドシート送信に失敗しました');
            await persistSpreadsheetMeta({ lastSyncError: res.error });
          }
        });
      }

      return record;
    },
    [persistSpreadsheetMeta]
  );

  const cancelSale = useCallback(
    async (saleId: string) => {
      const target = salesRef.current.find((s) => s.id === saleId);
      if (!target || target.status === 'cancelled') return;

      const now = Date.now();
      const updatedSale: SaleRecord = {
        ...target,
        status: 'cancelled',
        cancelledAt: now,
        sheetSynced: false,
      };

      const restoreMap = new Map<string, number>();
      for (const item of target.items) {
        restoreMap.set(item.productId, (restoreMap.get(item.productId) ?? 0) + item.quantity);
      }

      const updatedProducts = productsRef.current.map((p) => {
        const addBack = restoreMap.get(p.id);
        if (!addBack) return p;
        return {
          ...p,
          stock: p.stock + addBack,
          updatedAt: now,
        };
      });

      const nextSales = salesRef.current.map((s) => (s.id === saleId ? updatedSale : s));
      await Promise.all([dbPutSale(updatedSale), dbPutProducts(updatedProducts)]);

      productsRef.current = updatedProducts;
      salesRef.current = nextSales;
      setProducts(updatedProducts);
      setSales(nextSales);

      if (isSheetAutoActive()) {
        const url = settingsRef.current.spreadsheet.webAppUrl.trim();
        setSheetSyncState('syncing');
        cancelSaleToSpreadsheet(url, saleId, updatedProducts, nextSales).then(async (res) => {
          if (res.ok) {
            const syncedAt = Date.now();
            const syncedSale: SaleRecord = {
              ...updatedSale,
              sheetSynced: true,
              sheetSyncedAt: syncedAt,
            };
            await dbPutSale(syncedSale);
            salesRef.current = salesRef.current.map((s) => (s.id === saleId ? syncedSale : s));
            setSales(salesRef.current);
            setSheetSyncState('synced');
            setSheetSyncError(null);
            await persistSpreadsheetMeta({ lastSyncedAt: syncedAt, lastSyncError: undefined });
          } else {
            setSheetSyncState('error');
            setSheetSyncError(res.error ?? '取消の同期に失敗しました');
          }
        });
      }
    },
    [persistSpreadsheetMeta]
  );

  const clearAllSales = useCallback(async () => {
    await dbClearSales();
    await dbSetMeta('receiptSeq', 0);
    salesRef.current = [];
    setSales([]);
    setLastCompletedSale(null);
  }, []);

  const saveProduct = useCallback(
    async (product: Product) => {
      const normalized: Product = {
        ...product,
        jan: normalizeJan(product.jan),
        productCode: product.productCode?.trim() || undefined,
        company: product.company.trim() || 'その他',
        group: product.group.trim() || 'その他',
        variant: product.variant.trim(),
        updatedAt: Date.now(),
      };
      await dbPutProduct(normalized);
      const exists = productsRef.current.some((p) => p.id === normalized.id);
      const next = sortProducts(
        exists
          ? productsRef.current.map((p) => (p.id === normalized.id ? normalized : p))
          : [...productsRef.current, normalized]
      );
      productsRef.current = next;
      setProducts(next);
      triggerProductsBackgroundSync(next, salesRef.current);
    },
    [triggerProductsBackgroundSync]
  );

  const deleteProduct = useCallback(
    async (id: string) => {
      await dbDeleteProduct(id);
      const next = productsRef.current.filter((p) => p.id !== id);
      productsRef.current = next;
      setProducts(next);
      setCart((prev) => prev.filter((c) => c.productId !== id));
      triggerProductsBackgroundSync(next, salesRef.current);
    },
    [triggerProductsBackgroundSync]
  );

  const adjustStock = useCallback(
    async (id: string, newStock: number, updateInitial = false) => {
      const clamped = Math.max(0, Math.round(newStock));
      const target = productsRef.current.find((p) => p.id === id);
      if (!target) return;
      const updated: Product = {
        ...target,
        stock: clamped,
        initialStock: updateInitial ? clamped : Math.max(target.initialStock, clamped),
        updatedAt: Date.now(),
      };
      await dbPutProduct(updated);
      const next = productsRef.current.map((p) => (p.id === id ? updated : p));
      productsRef.current = next;
      setProducts(next);
      triggerProductsBackgroundSync(next, salesRef.current);
    },
    [triggerProductsBackgroundSync]
  );

  const importProducts = useCallback(
    async (incoming: Product[], mode: 'merge' | 'replace'): Promise<number> => {
      if (mode === 'replace') {
        await dbClearProducts();
        await dbPutProducts(incoming);
        const next = sortProducts(incoming);
        productsRef.current = next;
        setProducts(next);
        setCart([]);
        triggerProductsBackgroundSync(next, salesRef.current);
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
      await dbPutProducts(merged);
      productsRef.current = merged;
      setProducts(merged);
      triggerProductsBackgroundSync(merged, salesRef.current);
      return incoming.length;
    },
    [triggerProductsBackgroundSync]
  );

  const pullProductsFromSheet = useCallback(
    async (mode: 'merge' | 'replace'): Promise<{ ok: boolean; count: number; error?: string }> => {
      const url = settingsRef.current.spreadsheet.webAppUrl.trim();
      if (!url) {
        return { ok: false, count: 0, error: 'ウェブアプリURLが設定されていません。' };
      }
      setSheetSyncState('syncing');
      const res = await pullProductsFromSpreadsheet(url);
      if (!res.ok) {
        setSheetSyncState('error');
        setSheetSyncError(res.error ?? '読み込みに失敗しました');
        return { ok: false, count: 0, error: res.error };
      }
      const count = await importProducts(res.products, mode);
      setSheetSyncState('synced');
      setSheetSyncError(null);
      await persistSpreadsheetMeta({
        spreadsheetTitle: res.spreadsheetName ?? settingsRef.current.spreadsheet.spreadsheetTitle,
        lastSyncedAt: Date.now(),
        lastSyncError: undefined,
      });
      return { ok: true, count };
    },
    [importProducts, persistSpreadsheetMeta]
  );

  const sendCashCountToSheet = useCallback(
    async (record: CashCountRecord): Promise<{ ok: boolean; error?: string }> => {
      const url = settingsRef.current.spreadsheet.webAppUrl.trim();
      if (!url) {
        return { ok: false, error: 'スプレッドシート連携のURLが設定されていません。' };
      }
      setSheetSyncState('syncing');
      const res = await recordCashCountToSpreadsheet(url, record);
      if (res.ok) {
        setSheetSyncState('synced');
        setSheetSyncError(null);
        await persistSpreadsheetMeta({ lastSyncedAt: Date.now(), lastSyncError: undefined });
        return { ok: true };
      }
      setSheetSyncState('error');
      setSheetSyncError(res.error ?? '送信に失敗しました');
      return { ok: false, error: res.error };
    },
    [persistSpreadsheetMeta]
  );

  const loadSampleProducts = useCallback(async () => {
    const samples = createSampleProducts();
    await dbPutProducts(samples);
    await dbSetMeta('initialized', true);
    const all = await dbGetAllProducts();
    productsRef.current = all;
    setProducts(all);
  }, []);

  const clearAllProducts = useCallback(async () => {
    await dbClearProducts();
    await dbSetMeta('initialized', true);
    productsRef.current = [];
    setProducts([]);
    setCart([]);
    setSpotlightProduct(null);
  }, []);

  const updateSettings = useCallback(async (next: Partial<BazaarSettings>) => {
    const merged: BazaarSettings = {
      ...settingsRef.current,
      ...next,
      spreadsheet: {
        ...settingsRef.current.spreadsheet,
        ...(next.spreadsheet ?? {}),
      },
    };
    await dbSaveSettings(merged);
    settingsRef.current = merged;
    setSettings(merged);
    setSheetSyncState(
      merged.spreadsheet.enabled && merged.spreadsheet.webAppUrl.trim() ? 'idle' : 'disabled'
    );
  }, []);

  const regenerateRoomCode = useCallback(async () => {
    const next = generateRoomCode(6);
    await dbSetMeta('roomCode', next);
    setRoomCode(next);
    return next;
  }, []);

  const restoreBackup = useCallback(
    async (data: {
      settings?: BazaarSettings;
      products: Product[];
      sales: SaleRecord[];
    }) => {
      await dbClearProducts();
      await dbClearSales();
      await dbPutProducts(data.products);
      await dbPutSales(data.sales);
      if (data.settings) {
        const mergedSettings: BazaarSettings = {
          ...DEFAULT_SETTINGS,
          ...data.settings,
          spreadsheet: {
            ...DEFAULT_SETTINGS.spreadsheet,
            ...(data.settings.spreadsheet ?? {}),
          },
        };
        await dbSaveSettings(mergedSettings);
        settingsRef.current = mergedSettings;
        setSettings(mergedSettings);
      }
      await dbSetMeta('initialized', true);
      const nextProducts = sortProducts(data.products);
      const nextSales = [...data.sales].sort((a, b) => b.timestamp - a.timestamp);
      productsRef.current = nextProducts;
      salesRef.current = nextSales;
      setProducts(nextProducts);
      setSales(nextSales);
      setCart([]);
      setSpotlightProduct(null);
      setLastCompletedSale(null);
    },
    []
  );

  const unsyncedSalesCount = useMemo(
    () => sales.filter((s) => !s.sheetSynced).length,
    [sales]
  );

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
    const impact = resolveImpact(
      amountForImpact,
      countriesInCart.map((c) => c.name),
      settings.impactTiers
    );

    return {
      phase,
      bazaarName: settings.bazaarName,
      subtitle: settings.subtitle,
      welcomeMessage: settings.welcomeMessage,
      cart,
      totalAmount,
      totalCount,
      spotlightProduct,
      lastCompletedSale,
      showcaseProducts: products.slice(0, 12),
      impactTitle: impact.title,
      impactMessage: `${impact.countryLine} ${impact.message}`,
      countriesInCart,
      updatedAt: Date.now(),
    };
  }, [cart, lastCompletedSale, products, settings, spotlightProduct, totalAmount, totalCount]);

  return {
    loaded,
    products,
    sales,
    settings,
    roomCode,
    cart,
    spotlightProduct,
    lastCompletedSale,
    lastFeedback,
    customerDisplayState,
    totalAmount,
    totalCount,
    sheetSyncState,
    sheetSyncError,
    unsyncedSalesCount,
    syncAllToSheet,
    pullProductsFromSheet,
    sendCashCountToSheet,
    addProductByJan,
    addProductById,
    updateCartQty,
    removeFromCart,
    clearCart,
    dismissCompletedSale,
    completeSale,
    cancelSale,
    clearAllSales,
    saveProduct,
    deleteProduct,
    adjustStock,
    importProducts,
    loadSampleProducts,
    clearAllProducts,
    updateSettings,
    regenerateRoomCode,
    restoreBackup,
  };
}
