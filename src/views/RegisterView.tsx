import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Delete,
  Home,
  Keyboard,
  Minus,
  Package,
  Plus,
  QrCode,
  RefreshCw,
  ScanBarcode,
  Search,
  ShoppingBag,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  Wifi,
  XCircle,
} from 'lucide-react';
import type { ConnectedDevice, Product, ScanFeedback } from '../types';
import type { PosStore } from '../hooks/usePosStore';
import type { AdminTab } from './AdminView';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { PairingModal } from '../components/PairingModal';
import { CountryTag } from '../components/ProductBadges';
import { PosSyncHost, type HostStatus } from '../utils/sync';
import { normalizeJan } from '../utils/jan';
import { unlockAudio } from '../utils/sound';

interface RegisterViewProps {
  store: PosStore;
  initialHostEnabled?: boolean;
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

/**
 * Generates realistic one-tap payment suggestions from the current cart total
 * (e.g. ¥534 -> ちょうど ¥534, ¥550, ¥600, ¥1,000, ¥1,034).
 */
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

  // Classic ¥500 change helper (e.g. ¥534 -> ¥1,034 for ¥500 change)
  if (total >= 500 && total < 5000 && total % 500 !== 0) {
    const plus500 = total + 500;
    if (plus500 > next1000 && plus500 < next1000 + 500) {
      candidates.push({ amount: plus500, sub: '釣¥500' });
    }
  }

  for (const bill of [1000, 2000, 5000, 10000]) {
    if (bill > total) candidates.push({ amount: bill });
  }

  // Sort ascending and keep the 4 most useful buttons after "ちょうど"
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

export function RegisterView({
  store,
  initialHostEnabled = false,
  onGoHome,
  onOpenDashboard,
  onOpenAdminWithJan,
}: RegisterViewProps) {
  const [cameraOpen, setCameraOpen] = useState<boolean>(!initialHostEnabled);
  const [hostEnabled, setHostEnabled] = useState<boolean>(initialHostEnabled);
  const [pairingOpen, setPairingOpen] = useState<boolean>(initialHostEnabled);
  const [hostStatus, setHostStatus] = useState<HostStatus>('offline');
  const [hostError, setHostError] = useState<string | undefined>(undefined);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);

  const [manualInput, setManualInput] = useState('');
  const [selectedGroup, setSelectedGroup] = useState<string>('すべて');
  const [receivedInput, setReceivedInput] = useState<string>('');
  const [receivedHistory, setReceivedHistory] = useState<string[]>([]);
  const [showNumpad, setShowNumpad] = useState<boolean>(false);
  const [checkingOut, setCheckingOut] = useState(false);
  useEffect(() => {
    if (store.cart.length === 0) {
      setReceivedInput('');
      setReceivedHistory([]);
      setCheckoutError(null);
    }
  }, [store.cart.length]);

  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [flashState, setFlashState] = useState<'idle' | 'ok' | 'error'>('idle');
  const [recentRemoteScan, setRecentRemoteScan] = useState<string | null>(null);
  const [clockText, setClockText] = useState<string>(() => formatClock());

  const hostRef = useRef<PosSyncHost | null>(null);
  const customerStateRef = useRef(store.customerDisplayState);
  customerStateRef.current = store.customerDisplayState;

  useEffect(() => {
    const timer = window.setInterval(() => setClockText(formatClock()), 15000);
    return () => clearInterval(timer);
  }, []);

  const triggerFlash = useCallback((status: ScanFeedback['status']) => {
    setFlashState(status === 'added' ? 'ok' : 'error');
    window.setTimeout(() => setFlashState('idle'), 500);
  }, []);

  // Host sync lifecycle
  useEffect(() => {
    if (!hostEnabled) {
      hostRef.current?.stop();
      hostRef.current = null;
      setHostStatus('offline');
      setHostError(undefined);
      setDevices([]);
      return;
    }

    const host = new PosSyncHost(store.roomCode, {
      onStatusChange: (st, err) => {
        setHostStatus(st);
        setHostError(err);
      },
      onDevicesChange: (list) => setDevices(list),
      onRemoteScan: (jan, _reqId, deviceName, reply) => {
        const fb = store.addProductByJan(jan, { playSound: true });
        triggerFlash(fb.status);
        setRecentRemoteScan(`${deviceName} から受信`);
        window.setTimeout(() => setRecentRemoteScan(null), 2200);
        reply(fb);
      },
      getLatestCustomerState: () => customerStateRef.current,
      requiredPassHash: store.session?.passHash,
      getEncryptedSessionForClient: store.buildEncryptedSessionForClient,
    });

    hostRef.current = host;
    host.start();

    return () => {
      host.stop();
      if (hostRef.current === host) hostRef.current = null;
    };
  }, [
    hostEnabled,
    store.roomCode,
    store.session?.passHash,
    store.buildEncryptedSessionForClient,
    store.addProductByJan,
    triggerFlash,
  ]);

  useEffect(() => {
    if (hostEnabled && hostRef.current) {
      hostRef.current.broadcastCustomerState(store.customerDisplayState);
    }
  }, [hostEnabled, store.customerDisplayState]);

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

    // 1. Exact JAN or supplier productCode match (e.g. 4524295004032 or 39141)
    const exactMatch = store.products.find(
      (p) =>
        (cleanDigits.length > 0 && normalizeJan(p.jan) === cleanDigits) ||
        (p.productCode &&
          (p.productCode.trim() === raw ||
            (cleanDigits.length > 0 && normalizeJan(p.productCode) === cleanDigits)))
    );
    if (exactMatch) {
      const fb = store.addProductById(exactMatch.id, { playSound: true });
      triggerFlash(fb.status);
      setManualInput('');
      return;
    }

    // 2. Full 8 or 13 digit unregistered JAN -> offer instant registration
    if (cleanDigits.length === 8 || cleanDigits.length === 13) {
      const fb = store.addProductByJan(cleanDigits, { playSound: true });
      triggerFlash(fb.status);
      setManualInput('');
      return;
    }

    // 3. Single filtered product match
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

  const groups = useMemo(() => {
    const set = new Set<string>(['すべて']);
    store.products.forEach((p) => set.add(p.group || 'その他'));
    return Array.from(set);
  }, [store.products]);

  const filteredProducts = useMemo(() => {
    const q = manualInput.trim().toLowerCase();
    const qDigits = normalizeJan(manualInput);
    return store.products.filter((p) => {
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
  }, [store.products, selectedGroup, manualInput]);

  const cartQtyMap = useMemo(
    () => new Map(store.cart.map((c) => [c.productId, c.quantity])),
    [store.cart]
  );

  const receivedAmount = Math.max(0, Number(receivedInput) || 0);
  const changeAmount = receivedAmount - store.totalAmount;
  const canCheckout = !checkingOut && store.cart.length > 0 && receivedAmount >= store.totalAmount;

  const smartCashSuggestions = useMemo(
    () => buildSmartCashSuggestions(store.totalAmount),
    [store.totalAmount]
  );

  const updateReceivedWithHistory = (nextVal: string) => {
    setCheckoutError(null);
    setReceivedHistory((prev) => [...prev.slice(-19), receivedInput]);
    setReceivedInput(nextVal);
  };

  const addBill = (delta: number) => {
    unlockAudio();
    const next = (Number(receivedInput) || 0) + delta;
    updateReceivedWithHistory(String(next));
  };

  const setSuggestedAmount = (amount: number) => {
    unlockAudio();
    updateReceivedWithHistory(String(amount));
  };

  const undoReceived = () => {
    unlockAudio();
    setCheckoutError(null);
    setReceivedHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setReceivedInput(last);
      return prev.slice(0, -1);
    });
  };

  const clearReceived = () => {
    unlockAudio();
    if (!receivedInput) return;
    updateReceivedWithHistory('');
  };

  const handleNumpad = (key: string) => {
    unlockAudio();
    setCheckoutError(null);
    if (key === 'C') {
      clearReceived();
      return;
    }
    if (key === 'BS') {
      updateReceivedWithHistory(receivedInput.slice(0, -1));
      return;
    }
    const next = ((receivedInput === '0' ? '' : receivedInput) + key).slice(0, 7);
    updateReceivedWithHistory(next);
  };

  const handleCompleteCheckout = async () => {
    if (!canCheckout) return;
    unlockAudio();
    setCheckoutError(null);
    setCheckingOut(true);
    try {
      await store.completeSale(receivedAmount);
      setReceivedInput('');
      setReceivedHistory([]);
      setShowNumpad(false);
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
    if (p.stock <= store.settings.lowStockThreshold) {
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

  const sheetLinked = Boolean(
    store.settings.spreadsheet.enabled && store.settings.spreadsheet.webAppUrl.trim()
  );

  return (
    <div className="flex min-h-screen flex-col bg-slate-100 text-slate-900">
      {/* Store POS Top Utility Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800 bg-slate-900 px-3 py-2 text-white sm:px-4">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-slate-100 hover:bg-slate-700"
            >
              <Home className="h-4 w-4" />
              <span className="hidden sm:inline">メニュー</span>
            </button>
            <div className="h-5 w-px bg-slate-700" />
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-black tracking-tight sm:text-base">
                {store.settings.bazaarName}
              </h1>
              <span className="hidden rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-bold text-emerald-400 md:inline">
                {hostEnabled ? `親機: ${store.roomCode}` : '単独レジ'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="hidden items-center gap-1 rounded-md bg-slate-800 px-2 py-1.5 font-mono text-xs font-bold text-slate-300 xl:inline-flex">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              {clockText}
            </span>

            {/* Spreadsheet Sync Indicator */}
            <button
              type="button"
              onClick={() => {
                if (sheetLinked && store.unsyncedSalesCount > 0) {
                  store.syncAllToSheet();
                } else {
                  onOpenAdminWithJan(undefined, 'sheets');
                }
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                !sheetLinked
                  ? 'bg-slate-800 text-slate-400 hover:bg-slate-700 hover:text-white'
                  : store.sheetSyncState === 'syncing'
                  ? 'bg-sky-700 text-white'
                  : store.sheetSyncState === 'error' || store.unsyncedSalesCount > 0
                  ? 'bg-amber-600 text-white hover:bg-amber-500'
                  : 'bg-emerald-900/80 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-900'
              }`}
              title="Googleスプレッドシート同期ステータス"
            >
              {store.sheetSyncState === 'syncing' ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : sheetLinked ? (
                <Cloud className="h-3.5 w-3.5" />
              ) : (
                <CloudOff className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">
                {!sheetLinked
                  ? 'シート未連携'
                  : store.sheetSyncState === 'syncing'
                  ? '同期中'
                  : store.unsyncedSalesCount > 0
                  ? `未送信${store.unsyncedSalesCount}`
                  : 'シート同期済'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                unlockAudio();
                setCameraOpen((v) => !v);
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                cameraOpen
                  ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {cameraOpen ? <Camera className="h-4 w-4" /> : <CameraOff className="h-4 w-4" />}
              <span>カメラ{cameraOpen ? 'ON' : 'OFF'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!hostEnabled) setHostEnabled(true);
                setPairingOpen(true);
              }}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                hostEnabled
                  ? 'bg-sky-600 text-white hover:bg-sky-500'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {hostEnabled ? <Wifi className="h-4 w-4" /> : <QrCode className="h-4 w-4" />}
              <span>端末連携</span>
              {hostEnabled && (
                <span className="rounded bg-black/30 px-1.5 py-0.5 text-[10px]">
                  {devices.length}台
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
              onClick={() => onOpenAdminWithJan(undefined, 'products')}
              className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-slate-100 hover:bg-slate-700"
            >
              <Package className="h-4 w-4 text-amber-400" />
              <span className="hidden sm:inline">管理</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Split POS Workspace */}
      <main className="mx-auto grid w-full max-w-[1440px] flex-1 gap-3 p-3 lg:grid-cols-12">
        {/* LEFT PANE */}
        <section className="flex flex-col gap-3 lg:col-span-7">
          {/* Fixed-Height Scan Status Bar */}
          <div
            className={`flex min-h-[54px] flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-sm font-bold transition-colors ${
              !store.lastFeedback
                ? 'border-slate-300 bg-white text-slate-600'
                : store.lastFeedback.status === 'added'
                ? 'border-emerald-500 bg-emerald-50 text-emerald-950'
                : store.lastFeedback.status === 'not_found'
                ? 'border-amber-500 bg-amber-50 text-amber-950'
                : 'border-red-500 bg-red-50 text-red-950'
            }`}
          >
            <div className="flex items-center gap-2.5">
              {!store.lastFeedback ? (
                <ScanBarcode className="h-5 w-5 shrink-0 text-slate-400" />
              ) : store.lastFeedback.status === 'added' ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
              ) : store.lastFeedback.status === 'not_found' ? (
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
                      {recentRemoteScan ? `（${recentRemoteScan}）` : ''}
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

          {/* Built-in Camera Scanner */}
          {cameraOpen && (
            <BarcodeScanner
              mode="jan"
              active={cameraOpen}
              cooldownMs={store.settings.scanCooldownMs}
              onDetected={handleCameraDetected}
              compact
              flashState={flashState}
            />
          )}

          {/* JAN / Product Code / Variant Search Bar */}
          <form onSubmit={handleManualSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="JANコード / 商品番号(例: 39141) / 種類名(例: 抹茶, オレンジ)で検索・読込"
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

          {/* Product Group Tabs */}
          <div className="flex gap-1.5 overflow-x-auto border-b border-slate-300 pb-2">
            {groups.map((grp) => (
              <button
                key={grp}
                type="button"
                onClick={() => setSelectedGroup(grp)}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                  selectedGroup === grp
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {grp}
              </button>
            ))}
          </div>

          {/* Store POS Product Grid */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {filteredProducts.map((p) => {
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
                  className={`group relative flex flex-col overflow-hidden rounded-xl border text-left transition ${
                    blocked
                      ? 'border-slate-200 bg-slate-200/70 opacity-60'
                      : inCart > 0
                      ? 'border-emerald-600 bg-white ring-1 ring-emerald-600 hover:shadow-md active:scale-[0.98]'
                      : 'border-slate-300 bg-white hover:border-slate-900 hover:shadow-sm active:scale-[0.98]'
                  }`}
                >
                  <div className="relative h-20 w-full overflow-hidden border-b border-slate-200 bg-slate-100">
                    {p.imageDataUrl ? (
                      <img
                        src={p.imageDataUrl}
                        alt={p.name}
                        className={`h-full w-full object-cover ${blocked ? 'grayscale' : ''}`}
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs font-bold text-slate-400">
                        NO IMAGE
                      </div>
                    )}
                    <div className="absolute right-1.5 top-1.5">{renderStockPill(p)}</div>
                    {inCart > 0 && (
                      <div className="tabular-nums absolute bottom-1.5 left-1.5 rounded bg-emerald-700 px-2 py-0.5 text-[11px] font-black text-white shadow">
                        ×{inCart}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col justify-between p-2.5">
                    <div>
                      <div className="flex items-center justify-between gap-1 text-[10px] font-bold text-slate-500">
                        <span className="truncate">{p.group}</span>
                        {p.productCode && (
                          <span className="shrink-0 font-mono text-slate-700">
                            #{p.productCode}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-xs font-black leading-snug text-slate-900 sm:text-sm">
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
                      <span className="tabular-nums text-base font-black text-slate-900">
                        ¥{p.price.toLocaleString()}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {filteredProducts.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              該当する商品がありません。
              <button
                type="button"
                onClick={() => onOpenAdminWithJan(undefined, 'products')}
                className="ml-2 font-bold text-emerald-700 underline"
              >
                管理画面で商品を追加
              </button>
            </div>
          )}
        </section>

        {/* RIGHT PANE: Digital POS Display + Receipt Table + Cashier Controls */}
        <section className="flex flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-sm lg:col-span-5 lg:sticky lg:top-[60px] lg:max-h-[calc(100vh-76px)]">
          {/* Digital POS Total Display Monitor */}
          <div className="bg-slate-900 px-4 py-3 text-white">
            <div className="flex items-center justify-between text-xs font-bold text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <ShoppingBag className="h-3.5 w-3.5 text-emerald-400" />
                お会計明細（税込）
              </span>
              <div className="flex items-center gap-3">
                <span className="tabular-nums text-slate-200">点数: {store.totalCount}点</span>
                {store.cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      store.clearCart();
                      setReceivedInput('');
                      setReceivedHistory([]);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-slate-300 hover:bg-red-600 hover:text-white"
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
          </div>

          {/* Receipt-style Line Items Table */}
          <div className="flex-1 overflow-y-auto border-b border-slate-200 min-h-[110px]">
            {store.cart.length === 0 ? (
              <div className="flex h-full min-h-[110px] flex-col items-center justify-center p-4 text-center text-slate-400">
                <ScanBarcode className="h-8 w-8 text-slate-300" />
                <p className="mt-2 text-sm font-bold text-slate-500">
                  スキャン待機中（カートは空です）
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  商品をスキャンまたは左の一覧から選択してください
                </p>
              </div>
            ) : (
              <table className="w-full text-left text-xs">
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
                          <div className="font-bold text-slate-900">{item.name}</div>
                          <div className="tabular-nums text-[11px] text-slate-500">
                            {item.group} ・ @¥{item.price.toLocaleString()}（在庫{maxStock}）
                          </div>
                        </td>
                        <td className="px-2 py-2.5">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => store.updateCartQty(item.productId, -1)}
                              className="flex h-7 w-7 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                              aria-label="減らす"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="tabular-nums w-6 text-center text-sm font-black text-slate-900">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              disabled={atLimit}
                              onClick={() => store.updateCartQty(item.productId, 1)}
                              className={`flex h-7 w-7 items-center justify-center rounded-md border ${
                                atLimit
                                  ? 'border-slate-200 bg-slate-100 text-slate-300'
                                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                              }`}
                              aria-label="増やす"
                              title={atLimit ? '在庫上限です' : '1つ増やす'}
                            >
                              <Plus className="h-3.5 w-3.5" />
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
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            aria-label="削除"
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

          {/* Cash Payment & Change Panel */}
          <div className="bg-slate-50 p-3.5">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-500">お預かり</span>
                  <button
                    type="button"
                    onClick={() => setShowNumpad((v) => !v)}
                    className="inline-flex items-center gap-0.5 text-[11px] font-bold text-slate-700 hover:underline"
                  >
                    <Keyboard className="h-3 w-3" />
                    {showNumpad ? '閉じる' : 'テンキー'}
                  </button>
                </div>
                <div className="mt-0.5 flex items-center">
                  <span className="mr-1 text-base font-bold text-slate-400">¥</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    value={receivedInput}
                    onChange={(e) => {
                      setCheckoutError(null);
                      setReceivedInput(e.target.value.replace(/[^\d]/g, ''));
                    }}
                    placeholder="0"
                    className="tabular-nums w-full bg-transparent text-2xl font-black text-slate-900 outline-none"
                  />
                </div>
              </div>

              <div
                className={`rounded-lg border px-3 py-2 ${
                  store.cart.length === 0
                    ? 'border-slate-300 bg-slate-100'
                    : changeAmount >= 0
                    ? 'border-emerald-500 bg-emerald-50'
                    : 'border-red-300 bg-red-50'
                }`}
              >
                <div className="text-[11px] font-bold text-slate-600">
                  {store.cart.length > 0 && changeAmount < 0 ? '不足金額' : 'お釣り'}
                </div>
                <div
                  className={`tabular-nums mt-0.5 text-2xl font-black ${
                    store.cart.length === 0
                      ? 'text-slate-400'
                      : changeAmount >= 0
                      ? 'text-emerald-700'
                      : 'text-red-600'
                  }`}
                >
                  {store.cart.length === 0
                    ? '¥0'
                    : changeAmount >= 0
                    ? `¥${changeAmount.toLocaleString()}`
                    : `-¥${Math.abs(changeAmount).toLocaleString()}`}
                </div>
              </div>
            </div>

            {/* 1) One-Tap Smart Payment Suggestions (sets exact received amount) */}
            {smartCashSuggestions.length > 0 && (
              <div className="mt-2.5">
                <div className="mb-1 text-[10px] font-bold tracking-wide text-slate-500">
                  ワンタップ入力（金額をそのままセット）
                </div>
                <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
                  {smartCashSuggestions.map((s) => {
                    const isSelected = receivedAmount === s.amount;
                    return (
                      <button
                        key={s.amount}
                        type="button"
                        onClick={() => setSuggestedAmount(s.amount)}
                        className={`flex flex-col items-center justify-center rounded-lg border px-1.5 py-2 transition active:scale-[0.97] ${
                          s.isExact
                            ? isSelected
                              ? 'border-emerald-700 bg-emerald-700 text-white shadow-xs'
                              : 'border-emerald-600 bg-emerald-50 text-emerald-950 hover:bg-emerald-100'
                            : isSelected
                            ? 'border-slate-900 bg-slate-900 text-white shadow-xs'
                            : 'border-slate-300 bg-white text-slate-900 hover:border-slate-900 hover:bg-slate-50'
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

            {/* 2) Intuitive Bill & Coin Addition Pad (add actual cash received) */}
            <div className="mt-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold tracking-wide text-slate-500">
                  受け取ったお金を足す（＋加算）
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={receivedHistory.length === 0}
                    onClick={undoReceived}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-35"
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

              {/* Paper Bills Row */}
              <div className="grid grid-cols-3 gap-1.5">
                {[1000, 5000, 10000].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => addBill(v)}
                    className="tabular-nums rounded-lg border-2 border-slate-700 bg-slate-800 py-2.5 text-sm font-black text-white shadow-2xs transition hover:bg-slate-700 active:scale-[0.97]"
                  >
                    +¥{v.toLocaleString()}
                  </button>
                ))}
              </div>

              {/* Coins Row (ordered 500 -> 1, responsive 3x2 on mobile, 6x1 on wider screens) */}
              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                {[500, 100, 50, 10, 5, 1].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => addBill(v)}
                    className={`tabular-nums rounded-lg border py-2.5 text-xs font-black transition active:scale-[0.97] ${
                      v >= 100
                        ? 'border-slate-400 bg-white text-slate-900 hover:border-slate-900 hover:bg-slate-50'
                        : 'border-slate-300 bg-slate-100 text-slate-800 hover:border-slate-700 hover:bg-white'
                    }`}
                  >
                    +¥{v}
                  </button>
                ))}
              </div>
            </div>

            {/* Touch Numpad */}
            {showNumpad && (
              <div className="mt-2 grid grid-cols-3 gap-1.5 rounded-lg border border-slate-300 bg-slate-200 p-1.5">
                {['7', '8', '9', '4', '5', '6', '1', '2', '3', '0', '00', 'BS'].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => handleNumpad(k)}
                    className="flex h-10 items-center justify-center rounded-md bg-white text-sm font-black text-slate-900 shadow-2xs active:bg-slate-100"
                  >
                    {k === 'BS' ? <Delete className="h-4 w-4" /> : k}
                  </button>
                ))}
              </div>
            )}

            {checkoutError && (
              <p className="mt-2 text-xs font-bold text-red-600">{checkoutError}</p>
            )}

            <button
              type="button"
              disabled={!canCheckout}
              onClick={handleCompleteCheckout}
              className="mt-3 w-full rounded-xl bg-emerald-700 py-3.5 text-base font-black text-white shadow-sm transition hover:bg-emerald-800 active:scale-[0.99] disabled:bg-slate-300 disabled:text-slate-500 disabled:shadow-none"
            >
              {store.cart.length === 0
                ? '商品をカートに追加してください'
                : receivedAmount < store.totalAmount
                ? `あと ¥${(store.totalAmount - receivedAmount).toLocaleString()} 不足しています`
                : `会計を確定する（お釣り ¥${changeAmount.toLocaleString()}）`}
            </button>
          </div>
        </section>
      </main>

      {/* Receipt-style Checkout Complete Modal */}
      {store.lastCompletedSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
          <div className="animate-pop-in w-full max-w-md overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-2xl">
            <div className="bg-emerald-700 px-5 py-4 text-center text-white">
              <div className="flex items-center justify-center gap-2">
                <CheckCircle2 className="h-6 w-6" />
                <h2 className="text-xl font-black">会計完了</h2>
              </div>
              <div className="mt-0.5 font-mono text-xs text-emerald-100">
                伝票番号: {store.lastCompletedSale.receiptNo}
              </div>
            </div>

            <div className="p-5">
              <div className="max-h-36 space-y-1 overflow-y-auto border-b border-dashed border-slate-300 pb-3 text-xs">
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

              <div className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between text-slate-600">
                  <span>合計金額</span>
                  <span className="tabular-nums font-bold text-slate-900">
                    ¥{store.lastCompletedSale.totalAmount.toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>お預かり</span>
                  <span className="tabular-nums font-bold text-slate-900">
                    ¥{store.lastCompletedSale.receivedAmount.toLocaleString()}
                  </span>
                </div>
                <div className="flex items-baseline justify-between rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3">
                  <span className="text-sm font-black text-emerald-900">お釣り</span>
                  <span className="tabular-nums text-4xl font-black text-emerald-700">
                    ¥{store.lastCompletedSale.changeAmount.toLocaleString()}
                  </span>
                </div>
              </div>

              <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-700">
                {store.lastCompletedSale.impactMessage}
              </p>

              <button
                type="button"
                onClick={() => store.dismissCompletedSale()}
                className="mt-4 w-full rounded-xl bg-slate-900 py-3.5 text-base font-black text-white hover:bg-slate-800"
              >
                次のお客さまへ（閉じる）
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pairing Modal */}
      <PairingModal
        open={pairingOpen}
        onClose={() => setPairingOpen(false)}
        roomCode={store.roomCode}
        hostEnabled={hostEnabled}
        hostStatus={hostStatus}
        hostError={hostError}
        devices={devices}
        onToggleHost={setHostEnabled}
        onRegenerateRoom={async () => {
          await store.regenerateRoomCode();
        }}
      />
    </div>
  );
}
