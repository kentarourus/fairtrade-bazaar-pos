import { useScreenAwake } from '../hooks/useScreenAwake';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Home,
  Package,
  Plus,
  QrCode,
  RefreshCw,
  ScanBarcode,
  Send,
  ShoppingCart,
  Undo2,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import type { CustomerDisplayState, Product, ScanFeedback } from '../types';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { JanRegistration } from '../components/JanRegistration';
import { createBazaarCatalogProducts } from '../utils/catalogImages';
import {
  normalizeRoomCode,
  parsePairingInput,
  PosSyncClient,
  type ClientStatus,
  type TransportKind,
} from '../utils/sync';
import { isValidJan, normalizeJan } from '../utils/jan';
import {
  getScannerSoundPreset,
  playBeepError,
  playBeepOk,
  playBeepUndo,
  playScanCapture,
  SCANNER_SOUND_PRESETS,
  setScannerSoundPreset,
  unlockAudio,
  type ScannerSoundPreset,
} from '../utils/sound';

interface ScannerViewProps {
  initialRoomCode?: string;
  authHash?: string;
  relaySecret?: string;
  channelId?: string;
  catalogProducts?: Product[];
  soundEnabled: boolean;
  onToggleSound: () => void;
  onGoHome: () => void;
  onKicked?: () => void;
  onSwitchToStandaloneRegister?: () => void;
}

function vibrate(pattern: number | number[]) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // ignore unsupported vibrate
  }
}

export function ScannerView({
  initialRoomCode = '',
  authHash,
  relaySecret,
  channelId,
  catalogProducts,
  soundEnabled,
  onToggleSound,
  onGoHome,
  onKicked,
  onSwitchToStandaloneRegister,
}: ScannerViewProps) {
  const [roomInput, setRoomInput] = useState(normalizeRoomCode(initialRoomCode));
  const [activeRoom, setActiveRoom] = useState(normalizeRoomCode(initialRoomCode));
  const [activeChannelId, setActiveChannelId] = useState<string | undefined>(channelId);
  const [qrPairMode, setQrPairMode] = useState(false);
  const [qrPairError, setQrPairError] = useState<string | null>(null);
  const [qrFlashState, setQrFlashState] = useState<'idle' | 'ok' | 'error'>('idle');

  const [status, setStatus] = useState<ClientStatus>('disconnected');
  const [transport, setTransport] = useState<TransportKind | undefined>(undefined);
  const [manualPause, setManualPause] = useState(false);
  const [registerJan, setRegisterJan] = useState<string | null>(null);
  const [waitingForApproval, setWaitingForApproval] = useState(false);
  const registering = registerJan !== null;
  const [paymentPaused, setPaymentPaused] = useState(false);
  const awake = useScreenAwake(status === 'connected' || status === 'reconnecting');
  const [statusError, setStatusError] = useState<string | undefined>(undefined);
  const [pendingAckCount, setPendingAckCount] = useState<number>(0);
  const [reconnectNonce, setReconnectNonce] = useState(0);

  // Item 10: Quantity multiplier selector (x1 / x2 / x3 / x5)
  const [scanQuantity, setScanQuantity] = useState<number>(1);
  const [soundPreset, setSoundPreset] = useState<ScannerSoundPreset>(() => getScannerSoundPreset());

  const [hostSummary, setHostSummary] = useState<{
    bazaarName: string;
    totalAmount: number;
    totalCount: number;
  } | null>(null);

  const [lastFeedback, setLastFeedback] = useState<ScanFeedback | null>(null);
  const [lastAddedItem, setLastAddedItem] = useState<ScanFeedback | null>(null);
  const [history, setHistory] = useState<ScanFeedback[]>([]);
  const [flashState, setFlashState] = useState<'idle' | 'ok' | 'error'>('idle');
  const [manualJan, setManualJan] = useState('');
  const [shaplaPickerOpen, setShaplaPickerOpen] = useState(false);
  const [shaplaGroup, setShaplaGroup] = useState<string>('すべて');
  const [shaplaQuery, setShaplaQuery] = useState('');

  const shaplaProducts = useMemo(() => {
    const src =
      catalogProducts && catalogProducts.length > 0
        ? catalogProducts
        : createBazaarCatalogProducts();
    return src.filter((p) => p.company === 'シャプラニール');
  }, [catalogProducts]);

  const shaplaGroups = useMemo(() => {
    const set = new Set<string>(['すべて']);
    shaplaProducts.forEach((p) => set.add(p.group || 'その他'));
    return Array.from(set);
  }, [shaplaProducts]);

  const filteredShaplaProducts = useMemo(() => {
    const q = shaplaQuery.trim().toLowerCase();
    return shaplaProducts.filter((p) => {
      if (shaplaGroup !== 'すべて' && (p.group || 'その他') !== shaplaGroup) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.variant || '').toLowerCase().includes(q) ||
        (p.productCode || '').toLowerCase().includes(q) ||
        p.group.toLowerCase().includes(q)
      );
    });
  }, [shaplaProducts, shaplaGroup, shaplaQuery]);

  const clientRef = useRef<PosSyncClient | null>(null);
  const soundRef = useRef(soundEnabled);
  const soundPresetRef = useRef<ScannerSoundPreset>(soundPreset);
  const scanQuantityRef = useRef(scanQuantity);
  const onKickedRef = useRef(onKicked);
  soundRef.current = soundEnabled;
  soundPresetRef.current = soundPreset;
  scanQuantityRef.current = scanQuantity;
  onKickedRef.current = onKicked;

  // Automatically unlock mobile Web Audio (iOS Safari / Android Chrome) on the very first touch or key press
  useEffect(() => {
    const onFirstGesture = () => {
      unlockAudio();
    };
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });
    window.addEventListener('touchstart', onFirstGesture, { passive: true });
    window.addEventListener('keydown', onFirstGesture);
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('touchstart', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, []);

  useEffect(() => {
    setPaymentPaused(false);
    if (!activeRoom) {
      clientRef.current?.disconnect();
      clientRef.current = null;
      setStatus('disconnected');
      setTransport(undefined);
      setStatusError(undefined);
      return;
    }

    const ua = navigator.userAgent;
    const deviceLabel = /iPhone/i.test(ua)
      ? 'iPhone スキャナー'
      : /iPad/i.test(ua)
      ? 'iPad スキャナー'
      : /Android/i.test(ua)
      ? 'Android スキャナー'
      : 'ハンドスキャナー';

    const client = new PosSyncClient(
      activeRoom,
      'scanner',
      deviceLabel,
      {
        onStatusChange: (st, tr, err) => {
          setStatus(st);
          setTransport(tr);
          setStatusError(err);
        },
        onAuthFailed: (reason) => {
          setStatus('error');
          setStatusError(
            reason ||
              'パスワード認証に失敗しました。メニューから「ロック / 切替」で再同期してください。'
          );
        },
        onKicked: (reason) => {
          setStatus('error');
          setStatusError(reason);
          vibrate([120, 60, 120]);
          onKickedRef.current?.();
        },
        onScanDeliveryState: (count) => {
          setPendingAckCount(count);
        },
        onWelcome: (info) => {
          setHostSummary(info);
        },
        onCustomerState: (state: CustomerDisplayState) => {
          setPaymentPaused(state.phase === 'completed' || state.tenderPreview !== undefined);
          if (state.phase !== 'scanning') {
            setLastAddedItem(null);
            setScanQuantity(1);
          }
          setHostSummary({
            bazaarName: state.bazaarName,
            totalAmount: state.totalAmount,
            totalCount: state.totalCount,
          });
        },
        onScanResult: (fb: ScanFeedback) => {
          // A single addition is already shown in the last-item card.
          setLastFeedback(fb.status === 'added' && fb.quantityDelta === 1 ? null : fb);
          setHistory((prev) => [fb, ...prev].slice(0, 10));
          if (fb.status === 'added') {
            setLastAddedItem(fb);
            playBeepOk(soundRef.current, soundPresetRef.current);
            vibrate(40);
            setFlashState('ok');
            // Reset multiplier back to 1 after multi-qty scan to avoid accidental repeat
            if (scanQuantityRef.current > 1) setScanQuantity(1);
          } else if (fb.status === 'undone') {
            playBeepUndo(soundRef.current);
            vibrate([25, 25, 25]);
            setFlashState('ok');
            if (fb.cartQuantity === 0) {
              setLastAddedItem(null);
            } else {
              setLastAddedItem((prev) =>
                prev && prev.productId === fb.productId
                  ? { ...prev, cartQuantity: fb.cartQuantity, remainingStock: fb.remainingStock }
                  : prev
              );
            }
          } else {
            playBeepError(soundRef.current);
            vibrate([90, 50, 90]);
            setFlashState('error');
          }
          window.setTimeout(() => setFlashState('idle'), 500);
        },
      },
      { authHash, relaySecret, channelId: activeChannelId }
    );

    clientRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [activeRoom, authHash, relaySecret, activeChannelId, reconnectNonce]);

  const handleConnectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudio();
    const parsed = parsePairingInput(roomInput);
    if (parsed?.room) {
      setActiveRoom(parsed.room);
      if (parsed.channelId) setActiveChannelId(parsed.channelId);
      setRoomInput(parsed.room);
      setQrPairMode(false);
    }
  };

  const handleQrDetected = useCallback((raw: string) => {
    const parsed = parsePairingInput(raw);
    if (parsed?.room) {
      playBeepOk(soundRef.current, soundPresetRef.current);
      setQrPairError(null);
      setQrFlashState('ok');
      setRoomInput(parsed.room);
      setActiveRoom(parsed.room);
      if (parsed.channelId) setActiveChannelId(parsed.channelId);
      setQrPairMode(false);
    } else {
      playBeepError(soundRef.current);
      setQrFlashState('error');
      setQrPairError(
        raw.includes('receipt=')
          ? 'これはクラウドレシート用QRです。端末接続には親機レジの「端末連携」QRを読み取ってください。'
          : '接続用のQRコードではありません。親機レジの「端末連携」QRを読み取ってください。'
      );
      window.setTimeout(() => setQrFlashState('idle'), 700);
    }
  }, []);

  const handleJanDetected = useCallback((jan: string, overrideQty?: number) => {
    const clean = normalizeJan(jan);
    if (paymentPaused || !clean || !clientRef.current) return;
    unlockAudio();
    playScanCapture(soundRef.current);
    const qty = overrideQty ?? scanQuantityRef.current;
    const reqId = clientRef.current.sendBarcode(clean, qty);
    if (!reqId) {
      playBeepError(soundRef.current);
      vibrate([90, 50, 90]);
      setFlashState('error');
      window.setTimeout(() => setFlashState('idle'), 500);
    }
  }, [paymentPaused]);

  const handleRepeatLast = () => {
    if (!lastAddedItem?.jan || !clientRef.current) return;
    unlockAudio();
    handleJanDetected(lastAddedItem.jan, 1);
  };

  const handleUndoLast = () => {
    if (paymentPaused || !lastAddedItem || !clientRef.current) return;
    unlockAudio();
    clientRef.current.sendUndoScan({
      productId: lastAddedItem.productId,
      jan: lastAddedItem.jan,
    });
  };

  const handleManualSend = (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudio();
    const clean = normalizeJan(manualJan);
    if (!clean) return;
    handleJanDetected(clean);
    setManualJan('');
  };

  return (
    <div className="market-reader flex min-h-screen flex-col bg-slate-950 text-white">
      {/* Handheld Terminal Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onGoHome}
            className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
            aria-label="メニュー / ロックへ戻る"
          >
            <Home className="h-4 w-4" />
          </button>
          <div>
            <div className="flex items-center gap-1.5 text-sm font-black">
              <ScanBarcode className="h-4 w-4 text-emerald-400" />
              <span>スキャナー</span>
            </div>
            <div className="max-w-24 truncate text-xs text-slate-300 sm:max-w-64">
              {activeRoom ? `親機 ${activeRoom}` : '未接続'}
              {hostSummary ? ` / ${hostSummary.bazaarName}` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold ${
              status === 'connected'
                ? 'bg-emerald-600/25 text-emerald-300 ring-1 ring-emerald-500/40'
                : status === 'connecting' || status === 'reconnecting'
                ? 'bg-amber-500/20 text-amber-300'
                : 'bg-red-500/20 text-red-300'
            }`}
          >
            {status === 'connected' ? (
              <Wifi className="h-3.5 w-3.5" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" />
            )}
            {status === 'connected'
              ? transport === 'local'
                ? '同じ端末で接続'
                : transport === 'peer'
                ? '直接接続中'
                : '接続済(暗号化)'
              : status === 'reconnecting'
              ? '再接続中'
              : status === 'connecting'
              ? '接続中'
              : '未接続'}
          </span>

          <button
            type="button"
            onClick={() => {
              unlockAudio();
              if (!soundEnabled) {
                playBeepOk(true, soundPreset);
              }
              onToggleSound();
            }}
            className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
            aria-label="効果音" aria-pressed={soundEnabled} title={soundEnabled ? '効果音ON' : '効果音OFF'}
          >
            {soundEnabled ? (
              <Volume2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <VolumeX className="h-4 w-4 text-slate-500" />
            )}
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-3 p-3 sm:p-4">
        {!activeRoom ? (
          <div className="my-auto space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <div className="text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-700 text-white">
                <QrCode className="h-6 w-6" />
              </div>
              <h2 className="mt-3 text-lg font-black">レジとつなぐ</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                親機の「端末連携」を開き、4桁のコードを入力するか、QRを読み取ってください。
              </p>
            </div>

            {qrPairMode ? (
              <div className="space-y-2">
                <BarcodeScanner
                  mode="qr"
                  active={qrPairMode}
                  cooldownMs={1500}
                  flashState={qrFlashState}
                  onDetected={handleQrDetected}
                  overlayMessage="親機レジの「ハンドスキャナー用QR」をかざしてください"
                />
                {qrPairError && (
                  <div className="rounded-lg border border-rose-500/50 bg-rose-950/70 px-3 py-2 text-xs font-bold text-rose-200">
                    {qrPairError}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setQrPairError(null);
                    setQrPairMode(false);
                  }}
                  className="w-full rounded-lg bg-slate-800 py-2.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
                >
                  コード手入力に戻る
                </button>
              </div>
            ) : (
              <>
                <form onSubmit={handleConnectSubmit} className="space-y-3">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={roomInput}
                    onChange={(e) => setRoomInput(normalizeRoomCode(e.target.value))}
                    placeholder="例: 2026"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3.5 text-center font-mono text-2xl font-black tracking-[0.25em] text-white outline-none focus:border-emerald-500"
                  />
                  <button
                    type="submit"
                    disabled={roomInput.length < 4}
                    className="w-full rounded-xl bg-emerald-600 py-3.5 text-sm font-black text-white hover:bg-emerald-500 disabled:opacity-40"
                  >
                    接続する
                  </button>
                </form>

                <button
                  type="button"
                  onClick={() => {
                    unlockAudio();
                    setQrPairMode(true);
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 py-3 text-sm font-bold text-slate-100 hover:bg-slate-700"
                >
                  <QrCode className="h-4 w-4 text-emerald-400" />
                  カメラで親機のQRコードを読む
                </button>
              </>
            )}

            {onSwitchToStandaloneRegister && (
              <div className="border-t border-slate-800 pt-3 text-center">
                <button
                  type="button"
                  onClick={onSwitchToStandaloneRegister}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-400 hover:underline"
                >
                  <ShoppingCart className="h-3.5 w-3.5" />
                  このスマホを単独レジとして使う
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Host Register Live Totals Strip */}
            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900 px-4 py-3">
              <div>
                <div className="text-[11px] font-bold text-slate-400">現在の合計</div>
                <div className="tabular-nums mt-0.5 text-2xl font-black text-emerald-400">
                  ¥{(hostSummary?.totalAmount ?? 0).toLocaleString()}
                  <span className="ml-2 text-xs font-bold text-slate-300">
                    （{hostSummary?.totalCount ?? 0}点）
                  </span>
                </div>
              </div>
              <button
                type="button"
                disabled={waitingForApproval}
                onClick={() => { setRegisterJan(null); setActiveRoom(''); }}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
              >
                接続変更
              </button>
            </div>

            {pendingAckCount > 0 && (
              <div className="flex items-center gap-2 rounded-xl border border-purple-500/50 bg-purple-950/70 px-3.5 py-2 text-xs font-bold text-purple-200">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                親機レジからの受領確認を待機中（自動再送中: {pendingAckCount}件）
              </div>
            )}

            {statusError && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                {statusError}
              </div>
            )}

            <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1 text-sm font-bold text-slate-900">
              <button aria-pressed={!registering} disabled={waitingForApproval}
                className="rounded-lg aria-pressed:bg-emerald-800 aria-pressed:text-white"
                onClick={() => {
                  if (!registering) return;
                  setManualPause(true);
                  setRegisterJan(null);
                  setLastFeedback(null);
                }}>会計スキャン</button>
              <button aria-pressed={registering} disabled={paymentPaused || status !== 'connected'}
                className="rounded-lg aria-pressed:bg-emerald-800 aria-pressed:text-white"
                onClick={() => {
                  if (!registering) setRegisterJan('');
                }}>バーコード登録</button>
            </div>
            {!registering && <>
            {/* Item 10: Quantity Selector Bar before Scan */}
            <div className="reader-quantity flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900 px-3 py-2">
              <span className="text-xs font-bold text-slate-300">次の数量</span>
              <div className="flex items-center gap-1.5">
                {[1, 2, 3, 5].map((q) => (
                  <button
                    key={q}
                    aria-pressed={scanQuantity === q}
                    type="button"
                    onClick={() => {
                      unlockAudio();
                      setScanQuantity(q);
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-black transition ${
                      scanQuantity === q
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    ×{q}
                  </button>
                ))}
              </div>
            </div>

            {/* Scanner Sound Preset Selector & 1-Tap Audio Test */}
            {soundEnabled && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2">
                <span className="flex items-center gap-1 text-xs font-bold text-slate-300">
                  <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
                  読取音
                </span>
                <div className="flex items-center gap-1">
                  {SCANNER_SOUND_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        unlockAudio();
                        setSoundPreset(preset.id);
                        setScannerSoundPreset(preset.id);
                        playBeepOk(true, preset.id);
                      }}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                        soundPreset === preset.id
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                      title={`${preset.label}（タップで試聴）`}
                    >
                      {preset.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span role="status" className="text-sm font-bold text-emerald-900">
                {paymentPaused ? '支払い中・自動停止' : manualPause ? 'カメラ待機中' : 'カメラ読取'}
                {awake && <span className="block text-xs font-normal">画面の点灯を維持</span>}
              </span>
              <button type="button" aria-pressed={manualPause}
                onClick={() => setManualPause(v => !v)}
                className="min-h-11 rounded-xl bg-emerald-100 px-4 text-sm font-bold text-emerald-950">
                {manualPause ? '読み取りを再開' : '読み取りを一時停止'}
              </button>
            </div>
            </>}
            {/* Main JAN Camera Scanner */}
            <div className="-mx-3 sm:mx-0" hidden={!!registerJan}>
            {status === 'connected' || status === 'reconnecting' ? (
              <BarcodeScanner
                mode="jan"
                active
                paused={(registering ? !!registerJan : manualPause) || paymentPaused || status !== 'connected'}
                cooldownMs={1400}
                onDetected={(jan) => {
                  if (paymentPaused || status !== 'connected') return;
                  if (registering) {
                    setRegisterJan(current => current === '' ? normalizeJan(jan) : current);
                  } else if (!manualPause) handleJanDetected(jan);
                }}
                flashState={flashState}
                overlayMessage={
                  paymentPaused ? '支払い中・読み取り一時停止' :
                  registering ? '登録するJANを読み取ってください' :
                  manualPause ? '接続を保ったまま待機しています' :
                  status !== 'connected' ? '再接続中・読み取り一時停止' :
                  scanQuantity > 1
                    ? `次の商品を「${scanQuantity}個まとめて」追加します`
                    : undefined
                }
              />
            ) : (
              <div className="flex aspect-[4/3] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-700 bg-slate-900 p-6 text-center">
                {status === 'error' ? (
                  <WifiOff className="h-9 w-9 text-red-400" />
                ) : (
                  <Wifi className="h-9 w-9 animate-pulse text-emerald-400" />
                )}
                <div>
                  <div className="text-sm font-black text-white">
                    {status === 'error'
                      ? `親機レジ（コード ${activeRoom}）への接続エラー`
                      : `親機レジ（コード ${activeRoom}）へ接続中...`}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    {status === 'error'
                      ? '4桁コードまたはパスワードが親機と一致しない可能性があります。メニューから再同期してください。'
                      : '親機側で「連携親機」が起動しているか確認してください。'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReconnectNonce((n) => n + 1)}
                  className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500"
                >
                  今すぐ再接続
                </button>
              </div>
            )}

            </div>
            {registering ? (
              <JanRegistration key={registerJan} client={clientRef.current} jan={registerJan}
                capture={setRegisterJan} waiting={waitingForApproval} setWaiting={setWaitingForApproval}
                disabled={paymentPaused || status !== 'connected'} />
            ) : <>
            {/* Item 10: Prominent Last Scanned Product Card with "+1 More" & "Undo Last" */}
            {lastAddedItem && (
              <div className="rounded-xl border-2 border-emerald-500/70 bg-emerald-950/70 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-emerald-300">直前の商品</div>
                    <div className="truncate text-base font-black text-white">
                      {lastAddedItem.productName}
                    </div>
                    <div className="tabular-nums mt-0.5 text-xs font-bold text-emerald-200">
                      単価 ¥{lastAddedItem.price?.toLocaleString()} ／ カート内{' '}
                      <span className="text-sm font-black text-white">
                        {lastAddedItem.cartQuantity ?? 1}個
                      </span>
                      {lastAddedItem.remainingStock !== undefined &&
                        `（残在庫 ${lastAddedItem.remainingStock}）`}
                    </div>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={paymentPaused || status !== 'connected'}
                    onClick={handleRepeatLast}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 py-3 text-xs font-black text-white hover:bg-emerald-500 active:scale-[0.98] disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" />
                    同じ商品をもう1個
                  </button>
                  <button
                    type="button"
                    disabled={paymentPaused || status !== 'connected'}
                    onClick={handleUndoLast}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 py-3 text-xs font-black text-slate-100 hover:bg-red-700 hover:border-red-500 active:scale-[0.98] disabled:opacity-40"
                  >
                    <Undo2 className="h-4 w-4" />
                    直前の読取を取消
                  </button>
                </div>
              </div>
            )}

            {lastFeedback && (
              <div
                key={lastFeedback.id}
                className={`flex min-h-[64px] items-center gap-3 rounded-xl border px-4 py-3 ${
                  lastFeedback.status === 'added' || lastFeedback.status === 'undone'
                    ? 'border-emerald-500 bg-emerald-950/90 text-emerald-100'
                    : lastFeedback.status === 'change_handoff'
                    ? 'border-sky-500 bg-sky-950/90 text-sky-100'
                    : lastFeedback.status === 'not_found'
                    ? 'border-amber-500 bg-amber-950/90 text-amber-100'
                    : 'border-red-500 bg-red-950/90 text-red-100'
                }`}
              >
                {lastFeedback.status === 'added' || lastFeedback.status === 'undone' ? (
                  <CheckCircle2 className="h-7 w-7 shrink-0 text-emerald-400" />
                ) : lastFeedback.status === 'not_found' ||
                  lastFeedback.status === 'change_handoff' ? (
                  <AlertTriangle className="h-7 w-7 shrink-0 text-amber-400" />
                ) : (
                  <XCircle className="h-7 w-7 shrink-0 text-red-400" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-black">
                    {lastFeedback.message}
                    {lastFeedback.status === 'not_found' && isValidJan(lastFeedback.jan) && (
                      <button className="mt-2 block rounded-lg bg-white px-4 text-emerald-900"
                        disabled={paymentPaused || status !== 'connected'}
                        onClick={() => setRegisterJan(lastFeedback.jan)}>このJANを登録</button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Shapla Neer Direct Picker (for craft items without commercial barcodes) */}
            <div className="overflow-hidden rounded-xl border border-emerald-700/60 bg-slate-900">
              <button
                type="button"
                onClick={() => {
                  unlockAudio();
                  setShaplaPickerOpen((v) => !v);
                }}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-slate-800/80"
              >
                <div className="flex items-center gap-2">
                  <Package className="h-4 w-4 text-emerald-400" />
                  <span className="text-xs font-black text-emerald-200">
                    シャプラニール商品から選んで送信（{shaplaProducts.length}種）
                  </span>
                </div>
                {shaplaPickerOpen ? (
                  <ChevronUp className="h-4 w-4 text-slate-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400" />
                )}
              </button>

              {shaplaPickerOpen && (
                <div className="space-y-2 border-t border-slate-800 p-3">
                  <input
                    type="text"
                    value={shaplaQuery}
                    onChange={(e) => setShaplaQuery(e.target.value)}
                    placeholder="商品名・柄・商品番号で絞り込み（例: ねこ, 8316）"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-emerald-500"
                  />
                  <div className="flex gap-1 overflow-x-auto pb-1">
                    {shaplaGroups.map((grp) => (
                      <button
                        key={grp}
                        type="button"
                        onClick={() => setShaplaGroup(grp)}
                        className={`shrink-0 rounded-md px-2.5 py-1 text-[11px] font-bold ${
                          shaplaGroup === grp
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {grp}
                      </button>
                    ))}
                  </div>
                  <div className="grid max-h-64 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
                    {filteredShaplaProducts.map((p) => {
                      const codeToSend = p.productCode || p.jan;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={paymentPaused || status !== 'connected' || !codeToSend}
                          onClick={() => {
                            if (codeToSend) handleJanDetected(codeToSend);
                          }}
                          className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 p-2 text-left transition hover:border-emerald-500 hover:bg-slate-800 active:scale-[0.98] disabled:opacity-40"
                        >
                          <div className="h-10 w-10 shrink-0 overflow-hidden rounded bg-white">
                            {p.imageDataUrl ? (
                              <img
                                src={p.imageDataUrl}
                                alt={p.name}
                                className="h-full w-full object-contain p-0.5"
                              />
                            ) : (
                              <div className="flex h-full items-center justify-center text-[8px] font-bold text-slate-400">
                                NO IMG
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[11px] font-bold text-white">
                              {p.name}
                            </div>
                            <div className="flex items-center justify-between gap-1 text-[10px] text-slate-400">
                              <span className="font-mono">#{p.productCode}</span>
                              <span className="tabular-nums font-bold text-emerald-300">
                                ¥{p.price.toLocaleString()}
                              </span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Fallback Manual JAN Send */}
            <form onSubmit={handleManualSend} className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                value={manualJan}
                onChange={(e) => setManualJan(e.target.value)}
                placeholder="読めない場合はJAN・商品番号を手入力..."
                className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-3 font-mono text-sm text-white placeholder:text-slate-500 outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={paymentPaused || status !== 'connected' || !manualJan.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-3 text-xs font-black text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                <Send className="h-4 w-4" />
                送信
              </button>
            </form>

            {/* Recent Scan Log */}
            {history.length > 0 && (
              <div className="rounded-xl border border-slate-800 bg-slate-900 p-3">
                <div className="text-[11px] font-bold text-slate-400">送信履歴（直近5件）</div>
                <div className="mt-2 divide-y divide-slate-800">
                  {history.slice(0, 5).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 py-2 text-xs"
                    >
                      <span
                        className={`truncate font-bold ${
                          item.status === 'added'
                            ? 'text-emerald-300'
                            : item.status === 'undone'
                            ? 'text-sky-300'
                            : item.status === 'not_found'
                            ? 'text-amber-300'
                            : 'text-red-400'
                        }`}
                      >
                        {item.status === 'added'
                          ? `[OK] ${item.productName}${
                              (item.quantityDelta ?? 1) > 1 ? ` ×${item.quantityDelta}` : ''
                            }`
                          : item.status === 'undone'
                          ? `[取消] ${item.productName}`
                          : item.status === 'not_found'
                          ? `[未登録] ${item.jan}`
                          : `[停止] ${item.message}`}
                      </span>
                      {item.price !== undefined && (
                        <span className="tabular-nums shrink-0 font-mono font-bold text-slate-300">
                          ¥{item.price.toLocaleString()}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            </>}
          </>
        )}
      </main>
    </div>
  );
}
