import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Banknote,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Coins,
  Delete,
  Flame,
  Home,
  Keyboard,
  Minus,
  Package,
  Pin,
  Plus,
  QrCode,
  ScanBarcode,
  Search,
  ShoppingBag,
  Trash2,
  Undo2,
  User,
  Volume2,
  VolumeX,
  Wifi,
  XCircle,
} from 'lucide-react';
import type { Product, ScanFeedback } from '../types';
import type { PosStore } from '../hooks/usePosStore';
import type { HostSyncController } from '../hooks/useHostSync';
import type { AdminTab } from './AdminView';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { CloudReceiptQr } from '../components/CloudReceiptQr';
import { isLowStock } from '../utils/stock';
import { PairingModal } from '../components/PairingModal';
import { CountryTag } from '../components/ProductBadges';
import { SyncStatusBadge } from '../components/SyncStatusBadge';
import { findScannedProduct, normalizeJan } from '../utils/jan';
import { unlockAudio } from '../utils/sound';

interface RegisterViewProps {
  store: PosStore;
  hostSync: HostSyncController;
  onGoHome: () => void;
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
  onOpenDashboard,
  onOpenAdminWithJan,
}: RegisterViewProps) {
  const [cameraOpen, setCameraOpen] = useState<boolean>(!hostSync.enabled);
  const [pairingOpen, setPairingOpen] = useState<boolean>(false);

  // Item 7: Explicit Register Step ('items' vs 'payment') so small tablets never hide Checkout button!
  const [registerStep, setRegisterStep] = useState<'items' | 'payment'>('items');

  const [manualInput, setManualInput] = useState('');
  const [selectedCompany, setSelectedCompany] = useState<string>('すべて');
  const [selectedGroup, setSelectedGroup] = useState<string>('すべて');
  const [receivedInput, setReceivedInput] = useState<string>('');
  const [tenderLog, setTenderLog] = useState<TenderLogStep[]>([]);
  const [showNumpad, setShowNumpad] = useState<boolean>(false);
  const [checkingOut, setCheckingOut] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [flashState, setFlashState] = useState<'idle' | 'ok' | 'error'>('idle');
  const [clockText, setClockText] = useState<string>(() => formatClock());

  const headerRef = useRef<HTMLElement>(null);
  const cartRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const measure = () => header.parentElement?.style.setProperty('--toolbar', header.offsetHeight + 'px');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (registerStep === 'payment' && window.matchMedia('(width < 64rem)').matches) {
      window.scrollTo(0, 0);
    }
  }, [registerStep]);

  function resetSearch() {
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

  const combinedFlash =
    hostSync.lastRemoteFlash !== 'idle' ? hostSync.lastRemoteFlash : flashState;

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

    if (cleanDigits.length === 8 || cleanDigits.length === 13) {
      const fb = store.addProductByJan(cleanDigits, { playSound: true });
      triggerFlash(fb.status);
      setManualInput('');
      return;
    }

    const q = raw.toLowerCase();
    const matches = store.products.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.variant.toLowerCase().includes(q) ||
        p.group.toLowerCase().includes(q) ||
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
        soldCounts.set(item.productId, (soldCounts.get(item.productId) ?? 0) + item.quantity);
      }
    }
    const pinned = store.products.filter((p) => p.pinned);
    const popular = [...store.products]
      .filter((p) => !p.pinned && (soldCounts.get(p.id) ?? 0) > 0)
      .sort((a, b) => (soldCounts.get(b.id) ?? 0) - (soldCounts.get(a.id) ?? 0));
    return [...pinned, ...popular].slice(0, 4);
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

  const filteredProducts = useMemo(() => {
    const q = manualInput.trim().toLowerCase();
    const qDigits = normalizeJan(manualInput);
    return store.products.filter((p) => {
      if (selectedCompany !== 'すべて' && (p.company || 'その他') !== selectedCompany) return false;
      if (selectedGroup !== 'すべて' && (p.group || 'その他') !== selectedGroup) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.variant.toLowerCase().includes(q) ||
        p.company.toLowerCase().includes(q) ||
        p.group.toLowerCase().includes(q) ||
        p.countryName.toLowerCase().includes(q) ||
        (qDigits.length > 0 &&
          (p.jan.includes(qDigits) || (p.productCode ?? '').includes(qDigits)))
      );
    });
  }, [store.products, selectedCompany, selectedGroup, manualInput]);

  const cartQtyMap = useMemo(
    () => new Map(store.cart.map((c) => [c.productId, c.quantity])),
    [store.cart]
  );

  const receivedAmount = Math.max(0, Number(receivedInput) || 0);
  const changeAmount = receivedAmount - store.totalAmount;
  const canCheckout = Number.isSafeInteger(receivedAmount) && !checkingOut && store.cart.length > 0 && receivedAmount >= store.totalAmount;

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
    setTenderLog((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setReceivedInput(last.prevValue);
      return prev.slice(0, -1);
    });
  };

  const clearReceived = () => {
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
    const next = ((receivedInput === '0' ? '' : receivedInput) + key).slice(0, 7);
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
      setShowNumpad(false);
      setRegisterStep('items');
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : '会計処理に失敗しました');
    } finally {
      setCheckingOut(false);
    }
  };

  const renderStockPill = (p: Product) => {
    const inCart = cartQtyMap.get(p.id) ?? 0;
    const avail = p.stock - inCart;
    if (p.stock <= 0) {
      return (
        <span className="rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-black text-white">
          売切
        </span>
      );
    }
    if (avail <= 0) {
      return (
        <span className="rounded bg-amber-600 px-1.5 py-0.5 text-[10px] font-black text-white">
          上限
        </span>
      );
    }
    if (isLowStock(p, avail)) {
      return (
        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900">
          残{avail}
        </span>
      );
    }
    return (
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
        在庫{avail}
      </span>
    );
  };

  const changeBreakdown = useMemo(
    () => (store.lastCompletedSale ? buildChangeBreakdown(store.lastCompletedSale.changeAmount) : []),
    [store.lastCompletedSale]
  );

  const pendingTotal = Math.max(store.pendingOutboxCount, store.unsyncedSalesCount);

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 pb-20 text-slate-900 lg:pb-0">
      {/* Store POS Top Utility Bar */}
      <header ref={headerRef} className="sticky top-0 z-30 border-b border-slate-800 bg-slate-900 px-3 py-2 text-white sm:px-4">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
          <div className="contents sm:flex sm:items-center sm:gap-2">
            <button
              type="button"
              aria-label="メニューに戻る" onClick={onGoHome}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-slate-100 hover:bg-slate-700"
            >
              <Home className="h-4 w-4" />
              <span className="hidden sm:inline">メニュー</span>
            </button>
            <div className="hidden h-5 w-px bg-slate-700 sm:block" />
            <div className="max-sm:sr-only flex items-center gap-2">
              <h1 className="max-w-[160px] truncate text-sm font-black tracking-tight sm:max-w-48 sm:text-base">
                {store.settings.bazaarName}
              </h1>
              <span className="hidden rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-400 md:inline">
                {store.settings.registerId} / {hostSync.enabled ? `親機:${store.roomCode}` : '単独'}
              </span>
            </div>
          </div>

          <div className="contents sm:flex sm:flex-wrap sm:items-center sm:gap-1.5">
            {/* Item 17: Quick Operator Switcher */}
            <label className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 text-xs font-bold text-slate-200">
              <User className="h-3.5 w-3.5 text-emerald-400" />
              <select
                value={store.settings.currentOperator}
                onChange={(e) => store.setCurrentOperator(e.target.value)}
                aria-label="担当者選択"
                className="min-h-9 max-w-28 bg-transparent text-xs font-bold text-white outline-none"
              >
                {store.settings.operators.map((op) => (
                  <option key={op} value={op} className="bg-slate-900 text-white">
                    {op}
                  </option>
                ))}
              </select>
            </label>

            <span className="hidden items-center gap-1 rounded-md bg-slate-800 px-2 py-1.5 font-mono text-xs font-bold text-slate-300 xl:inline-flex">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              {clockText}
            </span>

            {/* Item 11: 6-State Clear Sync Badge */}
            <SyncStatusBadge
              state={store.sheetSyncState}
              pendingCount={pendingTotal}
              lastSyncedAt={store.settings.spreadsheet.lastSyncedAt}
              lastError={store.sheetSyncError}
              conflictCount={store.syncConflicts.length}
              compact
              onClick={() => {
                if (pendingTotal > 0 && store.sheetSyncState !== 'readonly') {
                  void store.flushOutbox();
                } else {
                  onOpenAdminWithJan(undefined, 'sheets');
                }
              }}
            />

            <button
              type="button"
              onClick={() => {
                unlockAudio();
                setCameraOpen((v) => !v);
              }}
              aria-label="カメラ" aria-pressed={cameraOpen}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                cameraOpen
                  ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {cameraOpen ? <Camera className="h-4 w-4" /> : <CameraOff className="h-4 w-4" />}
              <span className="hidden sm:inline">カメラ{cameraOpen ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!hostSync.enabled) hostSync.setEnabled(true);
                setPairingOpen(true);
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                hostSync.enabled
                  ? 'bg-sky-600 text-white hover:bg-sky-500'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {hostSync.enabled ? <Wifi className="h-4 w-4" /> : <QrCode className="h-4 w-4" />}
              <span>連携</span>
              {hostSync.enabled && (
                <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px]">
                  {hostSync.devices.length}台
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={onOpenDashboard}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-slate-100 hover:bg-slate-700"
              title="販売状況ライブモニター"
            >
              <Activity className="h-4 w-4 text-emerald-400" />
              <span className="hidden md:inline">販売状況</span>
            </button>

            <button
              type="button"
              onClick={() => store.updateSettings({ soundEnabled: !store.settings.soundEnabled })}
              className="rounded-lg bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700"
              title={store.settings.soundEnabled ? '効果音ON' : '効果音OFF'}
            >
              {store.settings.soundEnabled ? (
                <Volume2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <VolumeX className="h-4 w-4 text-slate-500" />
              )}
            </button>

            <button
              type="button"
              aria-label="商品管理" onClick={() => onOpenAdminWithJan(undefined, 'products')}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-slate-100 hover:bg-slate-700"
            >
              <Package className="h-4 w-4 text-amber-400" />
              <span className="hidden sm:inline">管理</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Split POS Workspace */}
      <main className="mx-auto grid w-full grid-cols-1 max-w-[1440px] flex-1 gap-3 p-3 lg:grid-cols-12">
        {/* LEFT PANE: Scanning & Catalog (hidden on mobile/portrait when in Payment step) */}
        <section
          className={`min-w-0 flex-col gap-3 lg:col-span-7 ${
            registerStep === 'payment' ? 'hidden lg:flex' : 'flex'
          }`}
        >
          {/* Fixed-Height Scan Status Bar */}
          <div
            role="status" className={`flex min-h-[54px] flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-sm font-bold transition-colors ${
              !store.lastFeedback
                ? 'border-slate-300 bg-white text-slate-600'
                : store.lastFeedback.status === 'added' || store.lastFeedback.status === 'undone'
                ? 'border-emerald-500 bg-emerald-50 text-emerald-950'
                : store.lastFeedback.status === 'change_handoff'
                ? 'border-sky-500 bg-sky-50 text-sky-950'
                : store.lastFeedback.status === 'not_found'
                ? 'border-amber-500 bg-amber-50 text-amber-950'
                : 'border-red-500 bg-red-50 text-red-950'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {!store.lastFeedback ? (
                <ScanBarcode className="h-5 w-5 shrink-0 text-slate-400" />
              ) : store.lastFeedback.status === 'added' || store.lastFeedback.status === 'undone' ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
              ) : store.lastFeedback.status === 'not_found' ||
                store.lastFeedback.status === 'change_handoff' ? (
                <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />
              ) : (
                <XCircle className="h-5 w-5 shrink-0 text-red-600" />
              )}

              <div>
                <div className="leading-tight">
                  {store.lastFeedback
                    ? store.lastFeedback.message
                    : 'JANバーコード読取・商品番号入力、または下の種類別タイルをタップしてください'}
                </div>
                {store.lastFeedback?.status === 'added' &&
                  store.lastFeedback.remainingStock !== undefined && (
                    <div className="mt-0.5 text-xs font-semibold text-emerald-800">
                      単価 ¥{store.lastFeedback.price?.toLocaleString()} ／ 会計後の残在庫:{' '}
                      {store.lastFeedback.remainingStock}個
                      {hostSync.recentRemoteScan ? `（${hostSync.recentRemoteScan}）` : ''}
                    </div>
                  )}
              </div>
            </div>

            {store.lastFeedback?.status === 'not_found' && (
              <button
                type="button"
                onClick={() => onOpenAdminWithJan(store.lastFeedback?.jan, 'products')}
                className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-700"
              >
                このコードを登録
              </button>
            )}
          </div>

          {/* Built-in Camera Scanner (paused automatically while change handoff modal is open) */}
          {cameraOpen && !store.lastCompletedSale && (
            <BarcodeScanner
              mode="jan"
              active={cameraOpen && !store.lastCompletedSale}
              cooldownMs={store.settings.scanCooldownMs}
              onDetected={handleCameraDetected}
              compact
              flashState={combinedFlash}
            />
          )}

          {/* JAN / Product Code / Variant Search Bar */}
          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchRef} type="search" aria-label="商品検索"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="商品名・品番・JANで検索"
                className="w-full rounded-lg border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm font-semibold text-slate-900 outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/10"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 sm:px-5 sm:text-sm"
            >
              読込
            </button>
          </form>

          {/* Item 7: Pinned / Frequently Sold Quick Strip */}
          {topProducts.length > 0 && !manualInput.trim() && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-2.5">
              <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-black text-amber-950">
                <Flame className="h-3.5 w-3.5 text-amber-600" />
                よく売れる商品・固定ショートカット
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {topProducts.map((p) => {
                  const inCart = cartQtyMap.get(p.id) ?? 0;
                  const blocked = p.stock <= 0 || inCart >= p.stock;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={blocked}
                      onClick={() => {
                        unlockAudio();
                        const fb = store.addProductById(p.id, { playSound: true });
                        triggerFlash(fb.status);
                      }}
                      className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-white px-2.5 py-2 text-left transition hover:border-slate-900 active:scale-[0.98] disabled:opacity-40"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-black text-slate-900">
                          {p.name}
                        </div>
                        <div className="tabular-nums text-[11px] font-bold text-emerald-700">
                          ¥{p.price.toLocaleString()}
                        </div>
                      </div>
                      {inCart > 0 && (
                        <span className="shrink-0 rounded bg-emerald-700 px-1.5 py-0.5 text-[10px] font-black text-white">
                          ×{inCart}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Company / Supplier Filter Tabs (シャプラニール / People Tree) */}
          <div className="flex flex-wrap gap-1.5">
            {companies.map((co) => (
              <button
                key={co.name} aria-pressed={selectedCompany === co.name}
                type="button"
                onClick={() => {
                  setSelectedCompany(co.name);
                  setSelectedGroup('すべて');
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-black transition ${
                  selectedCompany === co.name
                    ? co.name === 'シャプラニール'
                      ? 'bg-emerald-700 text-white shadow-xs'
                      : 'bg-slate-900 text-white shadow-xs'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>{co.name}</span>
                <span
                  className={`tabular-nums rounded px-1.5 py-0.5 text-[10px] ${
                    selectedCompany === co.name
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {co.count}
                </span>
              </button>
            ))}
          </div>

          {/* Product Group Tabs */}
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-b border-slate-300 pb-2 sm:flex-wrap">
            {groups.map((grp) => (
              <button
                key={grp}
                type="button"
                aria-pressed={selectedGroup === grp} onClick={() => setSelectedGroup(grp)}
                className={`shrink-0 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                  selectedGroup === grp
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {grp}
              </button>
            ))}
          </div>

          {(manualInput || selectedCompany !== 'すべて' || selectedGroup !== 'すべて') && (
            <div className="flex items-center justify-between text-sm font-bold">
              <span role="status">検索結果 {filteredProducts.length}件</span>
              <button type="button" onClick={resetSearch} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-emerald-800">絞り込みを解除</button>
            </div>
          )}

          {/* Store POS Product Grid (Larger images & touch-friendly cards) */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {filteredProducts.map((p) => {
              const inCart = cartQtyMap.get(p.id) ?? 0;
              const blocked = p.stock <= 0 || inCart >= p.stock;
              return (
                <div
                  key={p.id}
                  className={`group relative flex flex-col overflow-hidden rounded-xl border transition ${
                    blocked
                      ? 'border-slate-200 bg-slate-200/70 opacity-60'
                      : inCart > 0
                      ? 'border-emerald-600 bg-white ring-1 ring-emerald-600'
                      : 'border-slate-300 bg-white hover:border-slate-900 hover:shadow-sm'
                  }`}
                >
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => {
                      unlockAudio();
                      const fb = store.addProductById(p.id, { playSound: true });
                      triggerFlash(fb.status);
                    }}
                    className="flex flex-1 flex-col text-left active:scale-[0.98]"
                  >
                    <div className="relative h-24 w-full overflow-hidden border-b border-slate-200 bg-white">
                      {p.imageDataUrl ? (
                        <img
                          src={p.imageDataUrl}
                          alt={p.name}
                          className={`h-full w-full bg-white object-contain p-1 ${blocked ? 'grayscale' : ''}`}
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-xs font-bold text-slate-400">
                          写真なし
                        </div>
                      )}
                      <div className="absolute right-1.5 top-1.5">{renderStockPill(p)}</div>
                      {inCart > 0 && (
                        <div className="tabular-nums absolute bottom-1.5 left-1.5 rounded bg-emerald-700 px-2 py-0.5 text-xs font-black text-white shadow">
                          ×{inCart}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col justify-between p-3">
                      <div>
                        <div className="flex items-center justify-between gap-1 text-[10px] font-bold text-slate-500">
                          <span className="truncate">{p.group}</span>
                          {p.productCode && (
                            <span className="shrink-0 font-mono text-slate-700">
                              #{p.productCode}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 line-clamp-2 text-sm font-black leading-snug text-slate-900">
                          {p.variant || p.name}
                        </div>
                        <div className="mt-1">
                          <CountryTag
                            countryCode={p.countryCode}
                            countryName={p.countryName}
                            size="xs"
                          />
                        </div>
                      </div>
                      <div className="mt-2 flex items-baseline justify-between border-t border-slate-100 pt-1.5">
                        <span className="font-mono text-[10px] text-slate-400">
                          {p.jan ? `…${p.jan.slice(-4)}` : p.company}
                        </span>
                        <span className="tabular-nums text-lg font-black text-slate-900">
                          ¥{p.price.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </button>

                  {/* Pin toggle corner button */}
                  <button
                    type="button"
                    onClick={() => store.togglePinProduct(p.id)}
                    title={p.pinned ? '上部固定を解除' : '上部に固定する'}
                    className={`absolute left-1.5 top-1.5 rounded p-1 transition ${
                      p.pinned
                        ? 'bg-amber-500 text-white shadow'
                        : 'bg-white/80 text-slate-400 opacity-0 hover:text-amber-600 group-hover:opacity-100'
                    }`}
                  >
                    <Pin className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {filteredProducts.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              該当する商品がありません。
              <button
                type="button"
                aria-label="商品管理" onClick={() => onOpenAdminWithJan(undefined, 'products')}
                className="ml-2 font-bold text-emerald-700 underline"
              >
                管理画面で商品を追加
              </button>
            </div>
          )}
        </section>

        {/* RIGHT PANE: Digital POS Display + Step Switcher (Cart vs Payment) */}
        <section ref={cartRef} aria-label="お会計明細" className="checkout-pane flex min-w-0 flex-col overflow-clip rounded-xl border border-slate-300 bg-white shadow-sm lg:sticky lg:col-span-5">
          {/* Always-Visible Digital POS Total Display Monitor */}
          <div className="bg-slate-900 px-4 py-3 text-white">
            <div className="flex items-center justify-between text-xs font-bold text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <ShoppingBag className="h-3.5 w-3.5 text-emerald-400" />
                お会計明細（税込）
              </span>
              <div className="flex items-center gap-2.5">
                <span className="tabular-nums text-slate-200">点数: {store.totalCount}点</span>
                {store.cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!window.confirm(`カートの${store.totalCount}点をすべて削除しますか？`)) return;
                      store.clearCart();
                      setReceivedInput('');
                      setTenderLog([]);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-slate-800 px-3 py-2 text-xs font-bold text-red-200 hover:bg-red-600 hover:text-white"
                  >
                    <Trash2 className="h-3 w-3" />
                    全クリア
                  </button>
                )}
              </div>
            </div>
            <div className="mt-1 flex items-baseline justify-between">
              <span className="text-xs font-bold text-slate-400">合計</span>
              <span className="tabular-nums text-4xl font-black tracking-tight text-emerald-400">
                ¥{store.totalAmount.toLocaleString()}
              </span>
            </div>

            {/* Item 7: Step Switcher Tabs */}
            <div className="mt-2.5 grid grid-cols-2 gap-1.5 rounded-lg bg-slate-800 p-1 text-xs font-black">
              <button
                type="button"
                onClick={() => setRegisterStep('items')}
                className={`min-h-10 rounded-md py-1.5 transition ${
                  registerStep === 'items'
                    ? 'bg-white text-slate-900'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                1. 商品明細（{store.totalCount}点）
              </button>
              <button
                type="button"
                disabled={store.cart.length === 0}
                onClick={() => setRegisterStep('payment')}
                className={`min-h-10 rounded-md py-1.5 transition disabled:text-slate-400 ${
                  registerStep === 'payment'
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-emerald-200 hover:text-white'
                }`}
              >
                2. お支払い・お釣り
              </button>
            </div>
          </div>

          {/* STEP 1: RECEIPT LINE ITEMS */}
          {registerStep === 'items' && (
            <>
              <div className="min-h-0 flex-1 overflow-y-auto border-b border-slate-200">
                {store.cart.length === 0 ? (
                  <div className="flex h-full min-h-[180px] flex-col items-center justify-center p-4 text-center text-slate-400">
                    <ScanBarcode className="h-9 w-9 text-slate-300" />
                    <p className="mt-2 text-sm font-bold text-slate-500">
                      スキャン待機中（カートは空です）
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      バーコード読取、または一覧から商品を選んでください
                    </p>
                  </div>
                ) : (
                  <table className="cart-table w-full text-left text-xs">
                    <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-bold">商品名・種類</th>
                        <th className="px-2 py-2 text-center font-bold">数量</th>
                        <th className="px-3 py-2 text-right font-bold">小計</th>
                        <th className="w-8 px-1 py-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {store.cart.map((item) => {
                        const prod = store.products.find((p) => p.id === item.productId);
                        const maxStock = prod?.stock ?? item.quantity;
                        const atLimit = item.quantity >= maxStock;
                        return (
                          <tr key={item.productId} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5">
                              <div className="text-sm font-bold text-slate-900">{item.name}</div>
                              <div className="tabular-nums text-[11px] text-slate-500">
                                {item.group} ・ @¥{item.price.toLocaleString()}（在庫{maxStock}）
                              </div>
                            </td>
                            <td className="px-2 py-2.5">
                              <div className="flex items-center justify-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => store.updateCartQty(item.productId, -1)}
                                  className="flex size-11 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                                  aria-label={`${item.name}を減らす`}
                                >
                                  <Minus className="h-4 w-4" />
                                </button>
                                <span className="tabular-nums w-6 text-center text-base font-black text-slate-900">
                                  {item.quantity}
                                </span>
                                <button
                                  type="button"
                                  disabled={atLimit}
                                  onClick={() => store.updateCartQty(item.productId, 1)}
                                  className={`flex size-11 items-center justify-center rounded-lg border ${
                                    atLimit
                                      ? 'border-slate-200 bg-slate-100 text-slate-300'
                                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                                  }`}
                                  aria-label={`${item.name}を増やす`}
                                  title={atLimit ? '在庫上限です' : '1つ増やす'}
                                >
                                  <Plus className="h-4 w-4" />
                                </button>
                              </div>
                            </td>
                            <td className="tabular-nums px-3 py-2.5 text-right text-sm font-black text-slate-900">
                              ¥{(item.price * item.quantity).toLocaleString()}
                            </td>
                            <td className="px-1 py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() => store.removeFromCart(item.productId)}
                                className="inline-grid size-11 place-items-center rounded-lg text-red-700 hover:bg-red-50"
                                aria-label={`${item.name}を削除`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>

              {/* Sticky Footer Action to proceed to Payment (Always visible!) */}
              <div className="bg-slate-50 p-3.5">
                <button
                  type="button"
                  disabled={store.cart.length === 0}
                  onClick={() => {
                    unlockAudio();
                    setRegisterStep('payment');
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 py-4 text-base font-black text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.99] disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {store.cart.length === 0 ? (
                    '商品をカートに追加してください'
                  ) : (
                    <>
                      お支払いへ進む（合計 ¥{store.totalAmount.toLocaleString()}）
                      <ArrowRight className="h-5 w-5" />
                    </>
                  )}
                </button>
              </div>
            </>
          )}

          {/* STEP 2: FOCUSED CASH PAYMENT & CHANGE PANEL (Item 8) */}
          {registerStep === 'payment' && (
            <div className="flex min-h-0 flex-1 flex-col bg-slate-50">
              <div className="min-h-0 flex-1 space-y-2 p-2.5 lg:overflow-y-auto">
                <button
                  type="button"
                  onClick={() => setRegisterStep('items')}
                  className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900 lg:hidden"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  商品追加・明細に戻る
                </button>

                {/* Received & Change / Shortage Big Boxes */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-xl border-2 border-slate-300 bg-white px-3 py-2">
                    <div className="flex flex-wrap items-center justify-between">
                      <span className="text-xs font-black text-slate-600">お預かり</span>
                      <button
                        type="button"
                        onClick={() => setShowNumpad((v) => !v)}
                        className="inline-flex min-h-8 items-center gap-0.5 text-xs font-bold text-slate-700 hover:underline"
                      >
                        <Keyboard className="h-3 w-3" />
                        {showNumpad ? '閉じる' : 'テンキー'}
                      </button>
                    </div>
                    <div className="flex items-center">
                      <span className="mr-1 text-base font-bold text-slate-400">¥</span>
                      <input
                        aria-label="お預かり金額" type="text" autoComplete="off"
                        inputMode="numeric"
                        value={receivedInput}
                        onChange={(e) => {
                          setCheckoutError(null);
                          setReceivedInput(e.target.value.normalize('NFKC').replace(/[^\d]/g, ''));
                        }}
                        placeholder="0"
                        className="tabular-nums min-w-0 w-full bg-transparent text-xl sm:text-2xl font-black text-slate-900 outline-none"
                      />
                    </div>
                  </div>

                  <div
                    className={`rounded-xl border-2 px-3 py-2 ${
                      changeAmount >= 0
                        ? 'border-emerald-600 bg-emerald-50'
                        : 'border-red-400 bg-red-50'
                    }`}
                  >
                    <div
                      className={`text-[11px] font-black ${
                        changeAmount >= 0 ? 'text-emerald-800' : 'text-red-700'
                      }`}
                    >
                      {changeAmount < 0 ? '不足金額（あと）' : 'お釣り'}
                    </div>
                    <div
                      className={`tabular-nums mt-0.5 text-xl sm:text-2xl font-black ${
                        changeAmount >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {changeAmount >= 0
                        ? `¥${changeAmount.toLocaleString()}`
                        : `¥${Math.abs(changeAmount).toLocaleString()}`}
                    </div>
                  </div>
                </div>

                {/* Item 8: Denomination Input History Trail */}
                {tenderLog.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px]">
                    <span className="font-bold text-slate-400">履歴:</span>
                    {tenderLog.slice(-6).map((step, idx) => (
                      <span
                        key={idx}
                        className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-bold text-slate-800"
                      >
                        {step.chipLabel}
                      </span>
                    ))}
                  </div>
                )}

                {/* 1) One-Tap Exact / Candidate Amount Set */}
                {smartCashSuggestions.length > 0 && (
                  <div className="rounded-xl border border-emerald-200 bg-white p-2">
                    <div className="mb-1 text-[11px] font-black text-emerald-900">
                      金額をそのままセット（ワンタップ）
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                      {smartCashSuggestions.map((s) => {
                        const isSelected = receivedAmount === s.amount;
                        return (
                          <button
                            key={s.amount}
                            type="button"
                            onClick={() => setSuggestedAmount(s.amount, s.isExact ? 'ちょうど' : undefined)}
                            className={`flex min-h-[44px] flex-col items-center justify-center rounded-lg border-2 px-1 py-1.5 transition active:scale-[0.97] ${
                              s.isExact
                                ? isSelected
                                  ? 'border-emerald-700 bg-emerald-700 text-white shadow-sm'
                                  : 'border-emerald-600 bg-emerald-50 text-emerald-950 hover:bg-emerald-100'
                                : isSelected
                                ? 'border-slate-900 bg-slate-900 text-white'
                                : 'border-slate-300 bg-slate-50 text-slate-900 hover:border-slate-900'
                            }`}
                          >
                            <span className="tabular-nums text-xs font-black leading-tight">
                              {s.label}
                            </span>
                            {s.sub && (
                              <span
                                className={`tabular-nums mt-0.5 text-[10px] font-bold leading-none ${
                                  isSelected
                                    ? 'text-emerald-200'
                                    : s.isExact
                                    ? 'text-emerald-700'
                                    : 'text-slate-500'
                                }`}
                              >
                                {s.sub}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 2) Distinct Bills Row & Coins Row (+Add) */}
                <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-black text-slate-700">
                      受け取ったお金を足す（＋加算）
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={tenderLog.length === 0}
                        onClick={undoReceived}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-35"
                      >
                        <Undo2 className="h-3 w-3" />
                        1つ戻す
                      </button>
                      <button
                        type="button"
                        disabled={!receivedInput}
                        onClick={clearReceived}
                        className="rounded-md border border-slate-300 bg-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-300 disabled:opacity-35"
                      >
                        クリア
                      </button>
                    </div>
                  </div>

                  {/* Paper Bills (Rectangle Blue/Indigo/Slate Styling) */}
                  <div>
                    <div className="mb-1 flex items-center gap-1 text-[10px] font-bold text-slate-500">
                      <Banknote className="h-3 w-3 text-sky-700" />
                      お札（＋加算）
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {[
                        { v: 1000, cls: 'border-sky-800 bg-sky-900 hover:bg-sky-800' },
                        { v: 5000, cls: 'border-indigo-800 bg-indigo-900 hover:bg-indigo-800' },
                        { v: 10000, cls: 'border-slate-800 bg-slate-900 hover:bg-slate-800' },
                      ].map(({ v, cls }) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => addDenomination(v)}
                          className={`tabular-nums min-h-[44px] rounded-lg border-2 py-2 text-sm font-black text-white shadow-2xs transition active:scale-[0.97] ${cls}`}
                        >
                          +¥{v.toLocaleString()}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Coins (Rounded Coin-Color Styling) */}
                  <div>
                    <div className="mb-1 flex items-center gap-1 text-[10px] font-bold text-slate-500">
                      <Coins className="h-3 w-3 text-amber-600" />
                      硬貨（＋加算）
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                      {[
                        { v: 500, cls: 'border-amber-500 bg-amber-50 text-amber-950 hover:bg-amber-100' },
                        { v: 100, cls: 'border-slate-400 bg-slate-50 text-slate-900 hover:bg-slate-100' },
                        { v: 50, cls: 'border-slate-400 bg-white text-slate-900 hover:bg-slate-50' },
                        { v: 10, cls: 'border-orange-400 bg-orange-50 text-orange-950 hover:bg-orange-100' },
                        { v: 5, cls: 'border-yellow-500 bg-yellow-50 text-yellow-950 hover:bg-yellow-100' },
                        { v: 1, cls: 'border-slate-300 bg-slate-100 text-slate-700 hover:bg-white' },
                      ].map(({ v, cls }) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => addDenomination(v)}
                          className={`tabular-nums min-h-[44px] rounded-full border-2 py-2 text-xs font-black transition active:scale-[0.97] ${cls}`}
                        >
                          +¥{v}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Touch Numpad */}
                {showNumpad && (
                  <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-slate-300 bg-slate-200 p-1.5">
                    {['7', '8', '9', '4', '5', '6', '1', '2', '3', '0', '00', 'BS'].map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => handleNumpad(k)}
                        className="flex h-11 items-center justify-center rounded-md bg-white text-base font-black text-slate-900 shadow-2xs active:bg-slate-100"
                      >
                        {k === 'BS' ? <Delete className="h-4 w-4" /> : k}
                      </button>
                    ))}
                  </div>
                )}

              </div>
              <div className="checkout-confirm sticky bottom-0 shrink-0 border-t border-slate-200 bg-white p-3">
                {checkoutError && <p role="alert" className="mb-2 text-sm font-bold text-red-700">{checkoutError}</p>}

                <button
                  type="button"
                  disabled={!canCheckout}
                  onClick={handleCompleteCheckout}
                  className="w-full rounded-xl bg-emerald-700 py-4 text-base font-black text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.99] disabled:bg-slate-300 disabled:text-slate-500"
                >
                  {!Number.isSafeInteger(receivedAmount) ? 'お預かり金額を確認してください'
                    : checkingOut ? '会計処理中…' : receivedAmount < store.totalAmount
                    ? `あと ¥${(store.totalAmount - receivedAmount).toLocaleString()} 不足しています`
                    : changeAmount === 0
                    ? '会計を確定する（ちょうど・お釣りなし）'
                    : `会計を確定する（お釣り ¥${changeAmount.toLocaleString()}）`}
                </button>
              </div>
            </div>
          )}
        </section>
      </main>

      {/* Mobile / Portrait Tablet Sticky Bottom Checkout Bar */}
      {registerStep === 'items' && (
        <div className="checkout-bar fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-3 py-3 text-white shadow-2xl lg:hidden">
          <div>
            <div className="text-[11px] font-bold text-slate-400">
              合計（{store.totalCount}点）
            </div>
            <div className="tabular-nums text-xl font-black text-emerald-400 sm:text-2xl">
              ¥{store.totalAmount.toLocaleString()}
            </div>
          </div>
          <button type="button" onClick={() => cartRef.current?.scrollIntoView({ block: 'start' })}
            className="ml-auto min-h-11 rounded-xl border border-slate-500 px-3 text-sm font-bold">明細</button>
          <button
            type="button"
            disabled={store.cart.length === 0}
            onClick={() => {
              unlockAudio();
              setRegisterStep('payment');
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-3 text-sm font-black text-white hover:bg-emerald-800 disabled:opacity-40"
          >
            お支払いへ
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Item 9: Change Handoff Protection Modal */}
      {store.lastCompletedSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-4 backdrop-blur-xs">
          <div className="animate-pop-in flex max-h-[94vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border-2 border-emerald-600 bg-white shadow-2xl">
            <div className="shrink-0 bg-emerald-700 px-5 py-3.5 text-center text-white">
              <div className="flex items-center justify-center gap-2">
                <CheckCircle2 className="h-6 w-6" />
                <h2 className="text-lg sm:text-xl font-black">{store.lastCompletedSale.changeAmount > 0 ? '会計完了・お釣りをお渡しください' : '会計完了・お釣りはありません'}</h2>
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
                  <div
                    key={`${i.productId}-${idx}`}
                    className="flex justify-between text-slate-700"
                  >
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
              <p className="mb-2 text-center text-[11px] font-bold text-slate-500">
                下のボタンを押すと、商品の読み取りを再開します。
              </p>
              <button
                type="button"
                onClick={() => store.dismissCompletedSale()}
                className="w-full rounded-xl bg-slate-900 py-3.5 text-base font-black text-white shadow hover:bg-slate-800"
              >
                {store.lastCompletedSale.changeAmount > 0 ? 'お釣りを渡しました・次のお客様へ' : '次のお客様へ'}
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
