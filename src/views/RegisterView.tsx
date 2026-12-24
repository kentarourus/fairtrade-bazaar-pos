import { useScreenAwake } from '../hooks/useScreenAwake';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  ChartNoAxesCombined,
  CheckCircle2,
  Delete,
  LayoutGrid,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Minus,
  MonitorSmartphone,
  Package,
  Pin,
  Plus,
  ScanBarcode,
  Search,
  Settings,
  ShoppingBasket,
  SlidersHorizontal,
  Star,
  Trash2,
  Undo2,
  UserRound,
  Volume2,
  VolumeX,
  Hand,
  CameraOff,
} from 'lucide-react';
import type { Product, ScanFeedback } from '../types';
import type { PosStore } from '../hooks/usePosStore';
import type { HostSyncController } from '../hooks/useHostSync';
import type { AdminTab } from './AdminView';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { CloudReceiptQr } from '../components/CloudReceiptQr';
import { isLowStock } from '../utils/stock';
import { PairingModal } from '../components/PairingModal';
import { ProductPhoto, yen } from '../components/BazaarDesign';
import { SyncStatusBadge } from '../components/SyncStatusBadge';
import { findScannedProduct, isSupplierCode, normalizeJan } from '../utils/jan';
import { findMatchingProductForSaleItem } from '../utils/db';
import { unlockAudio } from '../utils/sound';

function remainingStock(p: Product, count: number) {
  const limit = p.offlineQuota !== undefined && p.offlineQuota >= 0 ? Math.min(p.stock, p.offlineQuota) : p.stock;
  return Math.max(0, limit - count);
}

function productCategory(p: Product) {
  if (/チョコ|フィリング/.test(p.group)) return 'チョコ';
  if (/マンゴー|ベリー|ドライフルーツ/.test(p.group)) return 'ドライフルーツ';
  if (p.group.includes('コーヒー')) return 'コーヒー';
  if (p.company === 'シャプラニール') return '雑貨';
  return p.group;
}

interface RegisterViewProps {
  store: PosStore;
  hostSync: HostSyncController;
  onGoHome: () => void;
  onLock: () => void;
  onOpenDashboard: () => void;
  onOpenAdminWithJan: (jan?: string, targetTab?: AdminTab) => void;
}

function formatClock(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface CashSuggestion {
  amount: number;
  label: string;
  sub?: string;
  isExact?: boolean;
}

function buildSmartCashSuggestions(total: number): CashSuggestion[] {
  if (total <= 0) return [];
  const results: CashSuggestion[] = [
    { amount: total, label: 'ちょうど', sub: `¥${total.toLocaleString()}`, isExact: true },
  ];
  const seen = new Set<number>([total]);
  const candidates: Array<{ amount: number; sub?: string }> = [];
  const ceilTo = (unit: number) => Math.ceil(total / unit) * unit;

  const next50 = ceilTo(50);
  if (next50 > total && next50 - total < 50) candidates.push({ amount: next50 });
  const next100 = ceilTo(100);
  if (next100 > total) candidates.push({ amount: next100 });
  const next500 = ceilTo(500);
  if (next500 > total) candidates.push({ amount: next500 });
  const next1000 = ceilTo(1000);
  if (next1000 > total) candidates.push({ amount: next1000 });

  if (total >= 500 && total < 5000 && total % 500 !== 0) {
    const plus500 = total + 500;
    if (plus500 > next1000 && plus500 < next1000 + 500) {
      candidates.push({ amount: plus500, sub: '釣¥500' });
    }
  }

  for (const bill of [1000, 2000, 5000, 10000]) {
    if (bill > total) candidates.push({ amount: bill });
  }

  candidates.sort((a, b) => a.amount - b.amount);
  for (const c of candidates) {
    if (results.length >= 5) break;
    if (seen.has(c.amount)) continue;
    seen.add(c.amount);
    results.push({
      amount: c.amount,
      label: `¥${c.amount.toLocaleString()}`,
      sub: c.sub ?? `釣¥${(c.amount - total).toLocaleString()}`,
    });
  }
  return results;
}

/**
 * Breaks down change amount into Japanese bills & coins so students can hand back exact change easily.
 */
export function buildChangeBreakdown(changeAmount: number): Array<{ label: string; count: number }> {
  let rem = Math.max(0, Math.round(changeAmount));
  if (rem === 0) return [];
  const units = [
    { value: 10000, label: '1万円札' },
    { value: 5000, label: '5千円札' },
    { value: 1000, label: '千円札' },
    { value: 500, label: '500円' },
    { value: 100, label: '100円' },
    { value: 50, label: '50円' },
    { value: 10, label: '10円' },
    { value: 5, label: '5円' },
    { value: 1, label: '1円' },
  ];
  const out: Array<{ label: string; count: number }> = [];
  for (const u of units) {
    if (rem >= u.value) {
      const count = Math.floor(rem / u.value);
      rem -= count * u.value;
      out.push({ label: u.label, count });
    }
  }
  return out;
}

interface TenderLogStep {
  prevValue: string;
  chipLabel: string;
  mode: 'set' | 'add';
}

export function RegisterView({
  store,
  hostSync,
  onGoHome,
  onLock,
  onOpenDashboard,
  onOpenAdminWithJan,
}: RegisterViewProps) {
  const [scanning, setScanning] = useState(false);
  const [largePreview, setLargePreview] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  useScreenAwake(cameraOpen || hostSync.devices.length > 0);
  const [pairingOpen, setPairingOpen] = useState<boolean>(false);

  // Item 7: Explicit Register Step ('items' vs 'payment') so small tablets never hide Checkout button!
  const [registerStep, setRegisterStep] = useState<'items' | 'payment'>('items');

  const [manualInput, setManualInput] = useState('');
  const [selectedCompany, setSelectedCompany] = useState<string>('すべて');
  const [selectedGroup, setSelectedGroup] = useState<string>('すべて');
  const [editingCash, setEditingCash] = useState(false);
  const [receivedInput, setReceivedInput] = useState<string>('');
  const [tenderLog, setTenderLog] = useState<TenderLogStep[]>([]);
  const [inStockOnly, setInStockOnly] = useState(false);
  const [filters, setFilters] = useState(false);
  const [category, setCategory] = useState('よく使う');
  const [mobileCart, setMobileCart] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [flashState, setFlashState] = useState<'idle' | 'ok' | 'error'>('idle');
  const [clockText, setClockText] = useState<string>(() => formatClock());

  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [category, manualInput, selectedCompany, selectedGroup, inStockOnly]);

  function resetSearch() {
    setInStockOnly(false);
    setCategory('すべて');
    setManualInput('');
    setSelectedCompany('すべて');
    setSelectedGroup('すべて');
    searchRef.current?.focus();
  }

  // Reset tender & return to items step whenever cart becomes empty
  useEffect(() => {
    if (store.cart.length === 0) {
      setReceivedInput('');
      setTenderLog([]);
      setCheckoutError(null);
      setRegisterStep('items');
    }
  }, [store.cart.length]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockText(formatClock()), 15000);
    return () => clearInterval(timer);
  }, []);

  const triggerFlash = useCallback((status: ScanFeedback['status']) => {
    setFlashState(status === 'added' || status === 'undone' ? 'ok' : 'error');
    window.setTimeout(() => setFlashState('idle'), 500);
  }, []);

  const combinedFlash = hostSync.lastRemoteFlash !== 'idle' ? hostSync.lastRemoteFlash : flashState;

  const handleCameraDetected = useCallback(
    (jan: string) => {
      const fb = store.addProductByJan(jan, { playSound: true });
      triggerFlash(fb.status);
    },
    [store, triggerFlash]
  );

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudio();
    const raw = manualInput.trim();
    if (!raw) return;

    const cleanDigits = normalizeJan(raw);
    const exactMatch = findScannedProduct(store.products, raw);
    if (exactMatch) {
      const fb = store.addProductById(exactMatch.id, { playSound: true });
      triggerFlash(fb.status);
      setManualInput('');
      return;
    }

    if (isSupplierCode(cleanDigits) || cleanDigits.length === 8 || cleanDigits.length === 13) {
      const fb = store.addProductByJan(cleanDigits, { playSound: true });
      triggerFlash(fb.status);
      setManualInput('');
      return;
    }

    const q = raw.normalize('NFKC').toLowerCase();
    const matches = store.products.filter(
      (p) =>
        p.name.normalize('NFKC').toLowerCase().includes(q) ||
        p.variant.normalize('NFKC').toLowerCase().includes(q) ||
        p.group.normalize('NFKC').toLowerCase().includes(q) ||
        (cleanDigits && (p.jan.endsWith(cleanDigits) || (p.productCode ?? '').includes(cleanDigits)))
    );
    if (matches.length === 1) {
      const fb = store.addProductById(matches[0].id, { playSound: true });
      triggerFlash(fb.status);
      setManualInput('');
    }
  };

  // Item 7: Popular / Pinned quick-access top products
  const topProducts = useMemo(() => {
    const soldCounts = new Map<string, number>();
    for (const sale of store.sales) {
      if (sale.status !== 'completed') continue;
      for (const item of sale.items) {
        const matched = findMatchingProductForSaleItem(store.products, item);
        const key = matched ? matched.id : item.productId;
        soldCounts.set(key, (soldCounts.get(key) ?? 0) + item.quantity);
      }
    }
    const pinned = store.products.filter((p) => p.pinned);
    const popular = [...store.products]
      .filter((p) => !p.pinned && (soldCounts.get(p.id) ?? 0) > 0)
      .sort((a, b) => (soldCounts.get(b.id) ?? 0) - (soldCounts.get(a.id) ?? 0));
    const defaults = [
      '078751',
      '078752',
      '402729',
      '400189',
      '08316',
      '39091',
      '39038',
      '078754',
    ].flatMap((code) => store.products.filter((p) => p.productCode === code));
    return [...new Set([...pinned, ...popular, ...defaults, ...store.products])].slice(
      0,
      Math.max(8, pinned.length)
    );
  }, [store.products, store.sales]);

  const companies = useMemo(() => {
    const counts = new Map<string, number>();
    store.products.forEach((p) => {
      const co = p.company || 'その他';
      counts.set(co, (counts.get(co) ?? 0) + 1);
    });
    const ordered: string[] = [];
    for (const preferred of ['シャプラニール', 'People Tree']) {
      if (counts.has(preferred)) ordered.push(preferred);
    }
    for (const co of counts.keys()) {
      if (!ordered.includes(co)) ordered.push(co);
    }
    return [
      { name: 'すべて', count: store.products.length },
      ...ordered.map((name) => ({ name, count: counts.get(name) ?? 0 })),
    ];
  }, [store.products]);

  const groups = useMemo(() => {
    const set = new Set<string>(['すべて']);
    store.products.forEach((p) => {
      if (selectedCompany !== 'すべて' && (p.company || 'その他') !== selectedCompany) return;
      set.add(p.group || 'その他');
    });
    return Array.from(set);
  }, [store.products, selectedCompany]);

  const cartQtyMap = useMemo(
    () => new Map(store.cart.map((c) => [c.productId, c.quantity])),
    [store.cart]
  );


  const filteredProducts = useMemo(() => {
    const q = manualInput.normalize('NFKC').trim().toLowerCase();
    const qDigits = normalizeJan(manualInput);
    const source = !q && category === 'よく使う' ? topProducts : store.products;
    return source.filter((p) => {
      if (inStockOnly && !remainingStock(p, cartQtyMap.get(p.id) ?? 0)) return false;
      if (!q && category !== 'よく使う' && category !== 'すべて' && productCategory(p) !== category)
        return false;
      if (selectedCompany !== 'すべて' && (p.company || 'その他') !== selectedCompany) return false;
      if (selectedGroup !== 'すべて' && (p.group || 'その他') !== selectedGroup) return false;
      if (!q) return true;
      return (
        p.name.normalize('NFKC').toLowerCase().includes(q) ||
        p.variant.normalize('NFKC').toLowerCase().includes(q) ||
        p.company.normalize('NFKC').toLowerCase().includes(q) ||
        p.group.normalize('NFKC').toLowerCase().includes(q) ||
        p.countryName.normalize('NFKC').toLowerCase().includes(q) ||
        (qDigits.length > 0 && (p.jan.includes(qDigits) || (p.productCode ?? '').includes(qDigits)))
      );
    });
  }, [store.products, selectedCompany, selectedGroup, manualInput, category, topProducts, inStockOnly, cartQtyMap]);


  const receivedAmount = Math.max(0, Number(receivedInput) || 0);
  const changeAmount = receivedAmount - store.totalAmount;
  const canCheckout =
    Number.isSafeInteger(receivedAmount) &&
    !checkingOut &&
    store.cart.length > 0 &&
    receivedAmount >= store.totalAmount;

  const smartCashSuggestions = useMemo(
    () => buildSmartCashSuggestions(store.totalAmount),
    [store.totalAmount]
  );

  const addDenomination = (delta: number) => {
    unlockAudio();
    setCheckoutError(null);
    const next = (Number(receivedInput) || 0) + delta;
    setTenderLog((prev) => [
      ...prev.slice(-19),
      { prevValue: receivedInput, chipLabel: `+¥${delta.toLocaleString()}`, mode: 'add' },
    ]);
    setReceivedInput(String(next));
  };

  const setSuggestedAmount = (amount: number, label?: string) => {
    unlockAudio();
    setCheckoutError(null);
    setTenderLog([
      {
        prevValue: receivedInput,
        chipLabel: label ? `${label}(¥${amount.toLocaleString()})` : `¥${amount.toLocaleString()}に設定`,
        mode: 'set',
      },
    ]);
    setReceivedInput(String(amount));
  };

  const undoReceived = () => {
    unlockAudio();
    setCheckoutError(null);
    const last = tenderLog[tenderLog.length - 1];
    if (!last) return;
    setReceivedInput(last.prevValue);
    setTenderLog(prev => prev.slice(0, -1));
  };

  const clearReceived = () => {
    setCheckoutError(null);
    unlockAudio();
    if (!receivedInput) return;
    setTenderLog([]);
    setReceivedInput('');
  };

  const handleNumpad = (key: string) => {
    unlockAudio();
    setCheckoutError(null);
    if (key === 'C') {
      clearReceived();
      return;
    }
    if (key === 'BS') {
      const nextVal = receivedInput.slice(0, -1);
      setTenderLog((prev) => [
        ...prev.slice(-19),
        { prevValue: receivedInput, chipLabel: '1文字削除', mode: 'set' },
      ]);
      setReceivedInput(nextVal);
      return;
    }
    const next = ((receivedInput === '0' ? '' : receivedInput) + key).replace(/^0+(?=\d)/, '');
    if (next.length > 7) return;
    setTenderLog((prev) => [
      ...prev.slice(-19),
      { prevValue: receivedInput, chipLabel: `入力:${key}`, mode: 'set' },
    ]);
    setReceivedInput(next);
  };

  const handleCompleteCheckout = async () => {
    if (!canCheckout) return;
    unlockAudio();
    setCheckoutError(null);
    setCheckingOut(true);
    try {
      await store.completeSale(receivedAmount);
      setReceivedInput('');
      setTenderLog([]);
      setMobileCart(false);
      setRegisterStep('items');
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : '会計処理に失敗しました');
    } finally {
      setCheckingOut(false);
    }
  };

  const changeBreakdown = useMemo(
    () => (store.lastCompletedSale ? buildChangeBreakdown(store.lastCompletedSale.changeAmount) : []),
    [store.lastCompletedSale]
  );
  const paying = registerStep === 'payment';
  const { setTenderPreview } = store;
  useEffect(() => {
    setTenderPreview(paying ? (Number.isSafeInteger(receivedAmount) ? receivedAmount : 0) : undefined);
  }, [paying, receivedAmount, setTenderPreview]);
  useEffect(() => () => setTenderPreview(undefined), [setTenderPreview]);

  const fb = store.lastFeedback;
  const [dismissed, setDismissed] = useState<ScanFeedback | null>(null);
  useEffect(() => {
    if (!fb) return;
    const timeout = window.setTimeout(() => setDismissed(fb), 5000);
    return () => window.clearTimeout(timeout);
  }, [fb]);
  const showFeedback =
    fb &&
    fb !== dismissed &&
    !store.lastCompletedSale &&
    (fb.status !== 'added' || (fb.productId && cartQtyMap.has(fb.productId)));

  const pending = Math.max(store.pendingOutboxCount, store.unsyncedSalesCount);
  const openPairing = () => {
    if (!hostSync.enabled) hostSync.setEnabled(true);
    setPairingOpen(true);
  };
  function chooseCategory(value: string) {
    setCategory(value);
    setManualInput('');
    setSelectedCompany('すべて');
    setSelectedGroup('すべて');
    setFilters(false);
  }
  const receipt = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (receipt.current) receipt.current.scrollTop = receipt.current.scrollHeight;
  }, [store.cart.length, paying, mobileCart]);

  return (
    <div className="bazaar-register">
      <div className="pos-shell" inert={Boolean(store.lastCompletedSale || pairingOpen)}>
        <nav className="pos-nav" aria-label="メインメニュー">
          <button
            aria-current="page"
            onClick={() => {
              setRegisterStep('items');
              setMobileCart(false);
            }}
          >
            <ShoppingBasket />
            レジ
          </button>
          <button onClick={onGoHome}>
            <LayoutGrid />
            ホーム
          </button>
          <button onClick={onOpenDashboard}>
            <ChartNoAxesCombined />
            売上
          </button>
          <button onClick={() => onOpenAdminWithJan(undefined, 'inventory')}>
            <Package />
            在庫
          </button>
          <button onClick={openPairing}>
            <MonitorSmartphone />
            端末連携
          </button>
          <button onClick={() => onOpenAdminWithJan(undefined, 'settings')}>
            <Settings />
            設定
          </button>
          <button onClick={onLock}>
            <LockKeyhole />
            ロック
          </button>
        </nav>
        <header className="pos-head">
          <h1>{store.settings.bazaarName}</h1>
          <span className="pos-id">レジ {store.settings.registerId}</span>
          <SyncStatusBadge
            state={store.sheetSyncState}
            pendingCount={pending}
            lastSyncedAt={store.settings.spreadsheet.lastSyncedAt}
            lastError={store.sheetSyncError}
            conflictCount={store.syncConflicts.length}
            onClick={() =>
              pending && !['readonly', 'local_only'].includes(store.sheetSyncState)
                ? void store.flushOutbox()
                : onOpenAdminWithJan(undefined, 'sheets')
            }
          />
          <button className="pos-link" onClick={openPairing}>
            <MonitorSmartphone size={20} />
            {hostSync.devices.some((d) => d.role === 'scanner')
              ? 'スキャナー接続中'
              : hostSync.enabled
                ? '親機 ' + store.roomCode + '・' + hostSync.devices.length + '台'
                : '端末連携'}
          </button>
          <button
            aria-label="効果音"
            aria-pressed={store.settings.soundEnabled}
            onClick={() => store.updateSettings({ soundEnabled: !store.settings.soundEnabled })}
          >
            {store.settings.soundEnabled ? <Volume2 size={19} /> : <VolumeX size={19} />}
          </button>
          <time>{clockText}</time>
          <label>
            <UserRound size={20} />
            <select
              aria-label="担当者選択"
              value={store.settings.currentOperator}
              onChange={(e) => store.setCurrentOperator(e.target.value)}
            >
              {store.settings.operators.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          </label>
        </header>
        <main className={'pos-work ' + (paying ? 'paying' : mobileCart ? 'show-cart' : '')}>
          <section className={scanning ? 'pos-catalog is-scanning' : 'pos-catalog'} hidden={paying}>
            <form className="pos-row" onSubmit={handleManualSubmit}>
              <div className="pos-search">
                <button aria-label="検索して追加">
                  <Search />
                </button>
                <input
                  ref={searchRef}
                  type="search"
                  aria-label="商品検索"
                  placeholder="商品名・品番・JANで検索"
                  value={manualInput}
                  onChange={(e) => {
                    setLargePreview(false);
                    setManualInput(e.target.value);
                  }}
                />
              </div>
              <div className="pos-switch" role="group" aria-label="商品入力">
                <button type="button" aria-pressed={!scanning} onClick={() => setScanning(false)}>
                  <Hand size={19} />
                  タップ
                </button>
                <button
                  type="button"
                  aria-pressed={scanning}
                  onClick={() => {
                    unlockAudio();
                    setCameraOpen(true);
                    setScanning(true);
                    setFilters(false);
                  }}
                >
                  <ScanBarcode />
                  スキャン
                </button>
              </div>
            </form>
            <div className="pos-row pos-tabs" hidden={scanning && largePreview}>
              <div className="no-scrollbar">
                {['よく使う', 'すべて', 'チョコ', 'ドライフルーツ', 'コーヒー', '雑貨'].map((t) => (
                  <button
                    key={t}
                    className="pos-button"
                    aria-pressed={!manualInput && category === t}
                    onClick={() => chooseCategory(t)}
                  >
                    {t === 'よく使う' && <Star size={17} />}
                    {t}
                  </button>
                ))}
              </div>
              <button
                className="pos-button"
                aria-label="絞り込みと商品管理"
                aria-expanded={filters}
                onClick={() => setFilters(!filters)}
              >
                <SlidersHorizontal size={19} />
              </button>
            </div>
            {filters && !(scanning && largePreview) && (
              <div className="pos-filters">
                <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 font-bold text-emerald-900">
                  <input type="checkbox" className="h-5 w-5 accent-emerald-800" checked={inStockOnly}
                    onChange={e => { setInStockOnly(e.target.checked); if (e.target.checked && category === 'よく使う') setCategory('すべて'); }} />
                  在庫ありのみ
                </label>
                <select
                  aria-label="仕入先"
                  value={selectedCompany}
                  onChange={(e) => {
                    setCategory('すべて');
                    setSelectedCompany(e.target.value);
                    setSelectedGroup('すべて');
                  }}
                >
                  {companies.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.count})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="商品分類"
                  value={selectedGroup}
                  onChange={(e) => {
                    setCategory('すべて');
                    setSelectedGroup(e.target.value);
                  }}
                >
                  {groups.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
                <button onClick={() => onOpenAdminWithJan(undefined, 'products')}>商品管理</button>
              </div>
            )}
            {(inStockOnly || manualInput || selectedCompany !== 'すべて' || selectedGroup !== 'すべて') && (
              <div className="pos-row spread">
                {filteredProducts.length}件　
                {[selectedCompany, selectedGroup, inStockOnly ? '在庫ありのみ' : 'すべて'].filter((x) => x !== 'すべて').join(' / ')}
                <button onClick={resetSearch}>絞り込みを解除</button>
              </div>
            )}
            {cameraOpen && (
              <>
                <div className="pos-camera" hidden={!scanning}>
                  <BarcodeScanner
                    mode="jan"
                    active
                    paused={
                      !scanning || paying || mobileCart || !!store.lastCompletedSale || pairingOpen
                    }
                    cooldownMs={store.settings.scanCooldownMs}
                    onDetected={handleCameraDetected}
                    flashState={combinedFlash}
                  />
                </div>
                <div className="pos-row spread pos-camera-info">
                  {scanning ? (
                    <button type="button" onClick={() => setLargePreview((v) => !v)}>
                      {largePreview ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
                      {largePreview ? '一覧に戻す' : '拡大'}
                    </button>
                  ) : '読取停止中'}
                  <button
                    onClick={() => {
                      setScanning(false);
                      setCameraOpen(false);
                      setLargePreview(false);
                    }}
                  >
                    <CameraOff size={16} />
                    カメラ終了
                  </button>
                </div>
              </>
            )}
            <div className="pos-list" ref={listRef} hidden={scanning && largePreview}>
              <div className="pos-products">
                {filteredProducts.map((p) => {
                  const count = cartQtyMap.get(p.id) ?? 0;
                  const left = remainingStock(p, count);
                  return (
                    <article key={p.id} className={count ? 'chosen' : ''}>
                      <button
                        className="pos-product"
                        disabled={!left}
                        title={[p.name, p.productCode, p.countryName].join(' ・ ')}
                        onClick={() => {
                          unlockAudio();
                          triggerFlash(store.addProductById(p.id, { playSound: true }).status);
                        }}
                      >
                        <ProductPhoto item={p} />
                        {count > 0 && <b className="pos-count">× {count}</b>}
                        <strong>{p.name}</strong>
                        <small>
                          {p.company} · {p.productCode || p.jan}
                        </small>
                        <span className="pos-row spread">
                          <b>{yen(p.price)}</b>
                          <small className={isLowStock(p, left) || !left ? 'warn' : ''}>
                            {p.stock <= 0 ? '売切' : '残り ' + left}
                          </small>
                        </span>
                      </button>
                      <button
                        className="pos-pin"
                        aria-label={p.name + 'を固定'}
                        aria-pressed={!!p.pinned}
                        onClick={() => store.togglePinProduct(p.id)}
                      >
                        <Pin size={17} />
                      </button>
                    </article>
                  );
                })}
              </div>
              {!filteredProducts.length && (
                <div className="pos-empty">
                  {inStockOnly ? '条件に合う在庫ありの商品はありません' : '該当する商品がありません'}
                  <button className="pos-button" onClick={() => inStockOnly ? setInStockOnly(false) : onOpenAdminWithJan(undefined, 'products')}>
                    {inStockOnly ? '在庫なしも表示' : '商品を登録'}
                  </button>
                </div>
              )}
            </div>
            {showFeedback && (
              <div
                role="status"
                className={
                  'pos-feedback ' +
                  (!['added', 'undone'].includes(fb.status) ? 'warn' : '')
                }
              >
                {fb.message}
                {fb.status === 'added' &&
                  fb.productId &&
                  cartQtyMap.get(fb.productId) === fb.cartQuantity && (
                    <button onClick={() => store.undoScannedProduct({ productId: fb.productId })}>
                      <Undo2 size={18} />
                      1個戻す
                    </button>
                  )}
                {fb.status === 'not_found' && (
                  <button onClick={() => onOpenAdminWithJan(fb.jan, 'products')}>コード登録</button>
                )}
              </div>
            )}
          </section>
          {paying && (
            <section className="pos-cash">
              <div className="pos-row spread">
                <h2>
                  <Banknote />
                  現金のお支払い
                </h2>
                <button className="pos-button" onClick={() => setRegisterStep('items')}>
                  <ArrowLeft size={18} />
                  商品選択に戻る
                </button>
              </div>
              <div className="pos-panel">
                <div className="pos-received pos-row">
                  <label>
                    お預かり
                    <span>
                      ¥
                      <input
                        aria-label="お預かり金額"
                        inputMode="numeric"
                        autoComplete="off"
                        value={
                          editingCash || !receivedInput ? receivedInput : receivedAmount.toLocaleString()
                        }
                        placeholder="0"
                        onFocus={() => setEditingCash(true)}
                        onBlur={() => setEditingCash(false)}
                        onChange={(e) => {
                          setCheckoutError(null);
                          setTenderLog([]);
                          setReceivedInput(e.target.value.normalize('NFKC').replace(/[^0-9]/g, ''));
                        }}
                      />
                    </span>
                  </label>
                  <button
                    className="pos-button primary"
                    onClick={() => setSuggestedAmount(store.totalAmount, 'ちょうど')}
                  >
                    ちょうど
                  </button>
                  <button className="pos-button" onClick={clearReceived}>
                    クリア
                  </button>
                </div>
                <div className="pos-row spread">
                  <strong>紙幣・硬貨を追加</strong>
                  <button onClick={undoReceived} disabled={!tenderLog.length}>
                    <Undo2 size={18} />
                    1つ戻す
                  </button>
                </div>
                <div className="pos-bills">
                  {[1000, 5000, 10000].map((n) => (
                    <button className="pos-button" key={n} onClick={() => addDenomination(n)}>
                      ＋ {yen(n)}
                    </button>
                  ))}
                </div>
                <div className="pos-coins">
                  {[500, 100, 50, 10, 5, 1].map((n) => (
                    <button className="pos-button" key={n} onClick={() => addDenomination(n)}>
                      ＋ {n}
                    </button>
                  ))}
                </div>
                <div className="pos-keys">
                  {['7', '8', '9', '4', '5', '6', '1', '2', '3', '00', '0', 'BS'].map((k) => (
                    <button
                      className="pos-button"
                      key={k}
                      aria-label={k === 'BS' ? '1文字削除' : k}
                      onClick={() => handleNumpad(k)}
                    >
                      {k === 'BS' ? <Delete /> : k}
                    </button>
                  ))}
                </div>
                <details>
                  <summary>お預かり候補・入力履歴</summary>
                  <div className="pos-filters">
                    {smartCashSuggestions.map((s) => (
                      <button key={s.amount} onClick={() => setSuggestedAmount(s.amount, s.label)}>
                        {s.label} {s.sub}
                      </button>
                    ))}
                  </div>
                  {tenderLog.map((t) => t.chipLabel).join(' → ')}
                </details>
              </div>
            </section>
          )}
          <section className="pos-panel pos-cart" aria-label="お会計明細">
            <div className="pos-row spread">
              <h2>
                <ShoppingBasket />
                お買い上げ <span>{store.totalCount} 点</span>
              </h2>
              {!paying && store.cart.length > 0 && (
                <button
                  onClick={() => {
                    if (window.confirm(`カートの${store.totalCount}点をすべて削除しますか？`))
                      store.clearCart();
                  }}
                >
                  <Trash2 size={17} />
                  全削除
                </button>
              )}
            </div>
            <div className="pos-items" ref={receipt}>
              {!store.cart.length && (
                <div className="pos-empty">
                  <ShoppingBasket size={42} />
                  カートは空です
                </div>
              )}
              {store.cart.map((item) => {
                const product = store.products.find((p) => p.id === item.productId);
                return (
                  <div key={item.productId} className="pos-item">
                    <ProductPhoto item={product ?? item} />
                    <div>
                      <strong>{item.name}</strong>
                      {paying ? (
                        <small>
                          {yen(item.price)}　×　{item.quantity} 点
                        </small>
                      ) : (
                        <div className="pos-row">
                          <div className="pos-qty">
                            <button
                              aria-label={item.name + 'を減らす'}
                              onClick={() => store.updateCartQty(item.productId, -1)}
                            >
                              <Minus size={17} />
                            </button>
                            {item.quantity}
                            <button
                              aria-label={item.name + 'を増やす'}
                              disabled={item.quantity >= (product?.stock ?? 0)}
                              onClick={() => store.updateCartQty(item.productId, 1)}
                            >
                              <Plus size={17} />
                            </button>
                          </div>
                          {item.quantity > 1 && (
                            <button
                              aria-label={item.name + 'を削除'}
                              onClick={() => store.removeFromCart(item.productId)}
                            >
                              <Trash2 size={16} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <b>{yen(item.price * item.quantity)}</b>
                  </div>
                );
              })}
            </div>
            <div className="pos-summary">
              {!paying && (
                <div className="pos-row spread">
                  <small>商品 {store.cart.length} 種類</small>
                  <small>合計 {store.totalCount} 点</small>
                </div>
              )}
              {paying && (
                <div className="pos-row spread">
                  お預かり<b>{yen(receivedAmount)}</b>
                </div>
              )}
              <div className="pos-total">
                <span>
                  合計 <small>（税込）</small>
                </span>
                <b>{yen(store.totalAmount)}</b>
              </div>
              {paying && (
                <div
                  className={'pos-total ' + (changeAmount < 0 ? 'warn' : 'change')}
                  aria-live="polite"
                >
                  {changeAmount < 0 ? '不足額' : 'お釣り'}
                  <b>{yen(Math.abs(changeAmount))}</b>
                </div>
              )}
              {checkoutError && (
                <p className="warn" role="alert">
                  {checkoutError}
                </p>
              )}
              <div className="pos-row">
                {!paying && (
                  <button className="pos-button pos-mobile" onClick={() => setMobileCart(!mobileCart)}>
                    {mobileCart ? '商品へ' : '明細'}
                  </button>
                )}
                <button
                  className="pos-button primary pos-next"
                  disabled={paying ? !canCheckout : !store.cart.length}
                  onClick={() => {
                    if (paying) void handleCompleteCheckout();
                    else {
                      unlockAudio();
                      setMobileCart(false);
                      setRegisterStep('payment');
                    }
                  }}
                >
                  {paying ? (checkingOut ? '会計処理中…' : '会計を確定する') : 'お支払いへ'}
                  {paying ? <CheckCircle2 /> : <ArrowRight />}
                </button>
              </div>
            </div>
          </section>
        </main>
      </div>
      {/* Item 9: Change Handoff Protection Modal */}
      {store.lastCompletedSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-4 backdrop-blur-xs">
          <div className="animate-pop-in flex max-h-[94vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border-2 border-emerald-600 bg-white shadow-2xl">
            <div className="shrink-0 bg-emerald-700 px-5 py-3.5 text-center text-white">
              <div className="flex items-center justify-center gap-2">
                <CheckCircle2 className="h-6 w-6" />
                <h2 className="text-lg sm:text-xl font-black">
                  {store.lastCompletedSale.changeAmount > 0
                    ? '会計完了・お釣りをお渡しください'
                    : '会計完了・お釣りはありません'}
                </h2>
              </div>
              <div className="mt-0.5 font-mono text-xs text-emerald-100">
                伝票番号: {store.lastCompletedSale.receiptNo} ／ 担当:{' '}
                {store.lastCompletedSale.operatorName || store.settings.currentOperator}
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
              {/* Biggest Change Display in the Entire Screen */}
              <div className="rounded-2xl border-2 border-emerald-600 bg-emerald-50 px-4 py-3.5 text-center">
                <div className="text-xs font-black tracking-wider text-emerald-800">
                  お釣り（お客さまへお渡し）
                </div>
                {store.lastCompletedSale.changeAmount === 0 ? (
                  <div className="mt-1 text-3xl font-black text-emerald-700">
                    ちょうどです
                    <span className="mt-0.5 block text-xs font-bold text-emerald-800">
                      （お釣り ¥0）
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="tabular-nums mt-0.5 text-5xl font-black tracking-tight text-emerald-700">
                      ¥{store.lastCompletedSale.changeAmount.toLocaleString()}
                    </div>
                    {changeBreakdown.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
                        {changeBreakdown.map((b) => (
                          <span
                            key={b.label}
                            className="rounded-md border border-emerald-300 bg-white px-2.5 py-0.5 text-xs font-black text-emerald-950"
                          >
                            {b.label} × {b.count}
                          </span>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2 text-center text-xs">
                <div className="rounded-lg border border-slate-200 bg-slate-50 py-1.5">
                  <div className="text-slate-500">合計金額</div>
                  <div className="tabular-nums text-base font-black text-slate-900">
                    ¥{store.lastCompletedSale.totalAmount.toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 py-1.5">
                  <div className="text-slate-500">お預かり</div>
                  <div className="tabular-nums text-base font-black text-slate-900">
                    ¥{store.lastCompletedSale.receivedAmount.toLocaleString()}
                  </div>
                </div>
              </div>

              <div className="mt-2.5 max-h-24 space-y-1 overflow-y-auto border-y border-dashed border-slate-300 py-1.5 text-xs">
                {store.lastCompletedSale.items.map((i, idx) => (
                  <div key={`${i.productId}-${idx}`} className="flex justify-between text-slate-700">
                    <span className="truncate pr-2 font-medium">
                      {i.name} ×{i.quantity}
                    </span>
                    <span className="tabular-nums shrink-0 font-bold">
                      ¥{i.subtotal.toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>

              {store.settings.cloudReceiptEnabled !== false && (
                <div className="mt-2.5">
                  <CloudReceiptQr
                    sale={store.lastCompletedSale}
                    bazaarName={store.settings.bazaarName}
                    subtitle={store.settings.subtitle}
                    size={132}
                    compact
                  />
                </div>
              )}
            </div>

            <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
              <button
                type="button"
                onClick={() => store.dismissCompletedSale()}
                className="w-full rounded-xl bg-slate-900 py-3.5 text-base font-black text-white shadow hover:bg-slate-800"
              >
                {store.lastCompletedSale.changeAmount > 0
                  ? 'お釣りを渡しました・次のお客様へ'
                  : '次のお客様へ'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Persistent Host Pairing Modal */}
      <PairingModal
        open={pairingOpen}
        onClose={() => setPairingOpen(false)}
        roomCode={store.roomCode}
        channelId={store.session?.channelId}
        hostEnabled={hostSync.enabled}
        hostStatus={hostSync.status}
        hostError={hostSync.error}
        devices={hostSync.devices}
        pendingApprovals={hostSync.pendingApprovals}
        isAdminAuthorized={store.isAdminAuthorized}
        onToggleHost={hostSync.setEnabled}
        onRegenerateRoom={async () => {
          await store.regenerateRoomCode();
        }}
        onApproveRegister={hostSync.approveRegister}
        onRejectRegister={hostSync.rejectRegister}
        onKickDevice={hostSync.kickDevice}
      />
    </div>
  );
}
