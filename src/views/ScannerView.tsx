import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Home,
  QrCode,
  ScanBarcode,
  Send,
  ShoppingCart,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import type { CustomerDisplayState, ScanFeedback } from '../types';
import { BarcodeScanner } from '../components/BarcodeScanner';
import {
  normalizeRoomCode,
  parsePairingInput,
  PosSyncClient,
  type ClientStatus,
  type TransportKind,
} from '../utils/sync';
import { normalizeJan } from '../utils/jan';
import { playBeepError, playBeepOk, unlockAudio } from '../utils/sound';

interface ScannerViewProps {
  initialRoomCode?: string;
  authHash?: string;
  soundEnabled: boolean;
  onToggleSound: () => void;
  onGoHome: () => void;
  onSwitchToStandaloneRegister: () => void;
}

export function ScannerView({
  initialRoomCode = '',
  authHash,
  soundEnabled,
  onToggleSound,
  onGoHome,
  onSwitchToStandaloneRegister,
}: ScannerViewProps) {
  const [roomInput, setRoomInput] = useState(normalizeRoomCode(initialRoomCode));
  const [activeRoom, setActiveRoom] = useState(normalizeRoomCode(initialRoomCode));
  const [qrPairMode, setQrPairMode] = useState(false);

  const [status, setStatus] = useState<ClientStatus>('disconnected');
  const [transport, setTransport] = useState<TransportKind | undefined>(undefined);
  const [statusError, setStatusError] = useState<string | undefined>(undefined);
  const [reconnectNonce, setReconnectNonce] = useState(0);

  const [hostSummary, setHostSummary] = useState<{
    bazaarName: string;
    totalAmount: number;
    totalCount: number;
  } | null>(null);

  const [lastFeedback, setLastFeedback] = useState<ScanFeedback | null>(null);
  const [history, setHistory] = useState<ScanFeedback[]>([]);
  const [flashState, setFlashState] = useState<'idle' | 'ok' | 'error'>('idle');
  const [manualJan, setManualJan] = useState('');

  const clientRef = useRef<PosSyncClient | null>(null);
  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;

  useEffect(() => {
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
            reason || 'パスワード認証に失敗しました。メニューから「ロック / 切替」で再同期してください。'
          );
        },
        onWelcome: (info) => {
          setHostSummary(info);
        },
        onCustomerState: (state: CustomerDisplayState) => {
          setHostSummary({
            bazaarName: state.bazaarName,
            totalAmount: state.totalAmount,
            totalCount: state.totalCount,
          });
        },
        onScanResult: (fb: ScanFeedback) => {
          setLastFeedback(fb);
          setHistory((prev) => [fb, ...prev].slice(0, 10));
          if (fb.status === 'added') {
            playBeepOk(soundRef.current);
            setFlashState('ok');
          } else {
            playBeepError(soundRef.current);
            setFlashState('error');
          }
          window.setTimeout(() => setFlashState('idle'), 500);
        },
      },
      { authHash }
    );

    clientRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      if (clientRef.current === client) clientRef.current = null;
    };
  }, [activeRoom, authHash, reconnectNonce]);

  const handleConnectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudio();
    const parsed = parsePairingInput(roomInput);
    if (parsed?.room) {
      setActiveRoom(parsed.room);
      setRoomInput(parsed.room);
      setQrPairMode(false);
    }
  };

  const handleQrDetected = useCallback((raw: string) => {
    const parsed = parsePairingInput(raw);
    if (parsed?.room) {
      playBeepOk(soundRef.current);
      setRoomInput(parsed.room);
      setActiveRoom(parsed.room);
      setQrPairMode(false);
    }
  }, []);

  const handleJanDetected = useCallback((jan: string) => {
    const clean = normalizeJan(jan);
    if (!clean || !clientRef.current) return;
    const reqId = clientRef.current.sendBarcode(clean);
    if (!reqId) {
      playBeepError(soundRef.current);
      setFlashState('error');
      window.setTimeout(() => setFlashState('idle'), 500);
    }
  }, []);

  const handleManualSend = (e: React.FormEvent) => {
    e.preventDefault();
    unlockAudio();
    const clean = normalizeJan(manualJan);
    if (!clean) return;
    handleJanDetected(clean);
    setManualJan('');
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-white">
      {/* Handheld Terminal Top Bar */}
      <header className="flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onGoHome}
            className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
            aria-label="メニューへ戻る"
          >
            <Home className="h-4 w-4" />
          </button>
          <div>
            <div className="flex items-center gap-1.5 text-sm font-black">
              <ScanBarcode className="h-4 w-4 text-emerald-400" />
              <span>ハンドスキャナー端末</span>
            </div>
            <div className="font-mono text-[11px] text-slate-400">
              {activeRoom ? `CODE: ${activeRoom}` : 'UNPAIRED'}
              {hostSummary ? ` / ${hostSummary.bazaarName}` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold ${
              status === 'connected'
                ? 'bg-emerald-600/25 text-emerald-300 ring-1 ring-emerald-500/40'
                : status === 'connecting'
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
                ? '接続済(同一PC)'
                : transport === 'peer'
                ? '接続済(P2P)'
                : '接続済(HTTPS)'
              : status === 'connecting'
              ? '接続中'
              : '未接続'}
          </span>

          <button
            type="button"
            onClick={() => {
              unlockAudio();
              onToggleSound();
            }}
            className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
            title={soundEnabled ? '効果音ON' : '効果音OFF'}
          >
            {soundEnabled ? (
              <Volume2 className="h-4 w-4 text-emerald-400" />
            ) : (
              <VolumeX className="h-4 w-4 text-slate-500" />
            )}
          </button>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-3 p-3 sm:p-4">
        {!activeRoom ? (
          <div className="my-auto space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-5">
            <div className="text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-sky-600 text-white">
                <QrCode className="h-6 w-6" />
              </div>
              <h2 className="mt-3 text-lg font-black">親機レジへ接続</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                親機レジに表示された4桁の数字コードを入力するか、QRコードを読み取ってください。
              </p>
            </div>

            {qrPairMode ? (
              <div className="space-y-2">
                <BarcodeScanner
                  mode="qr"
                  active={qrPairMode}
                  cooldownMs={1500}
                  onDetected={handleQrDetected}
                  overlayMessage="親機レジの「ハンドスキャナー用QR」をかざしてください"
                />
                <button
                  type="button"
                  onClick={() => setQrPairMode(false)}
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
          </div>
        ) : (
          <>
            {/* Host Register Live Totals Strip */}
            <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900 px-4 py-3">
              <div>
                <div className="text-[11px] font-bold text-slate-400">親機レジ 現在の合計</div>
                <div className="tabular-nums mt-0.5 text-2xl font-black text-emerald-400">
                  ¥{(hostSummary?.totalAmount ?? 0).toLocaleString()}
                  <span className="ml-2 text-xs font-bold text-slate-300">
                    （{hostSummary?.totalCount ?? 0}点）
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveRoom('')}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700"
              >
                接続変更
              </button>
            </div>

            {statusError && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-3.5 py-2.5 text-xs text-amber-200">
                {statusError}
              </div>
            )}

            {/* Main JAN Camera Scanner (show clear status card while connecting) */}
            {status === 'connected' ? (
              <BarcodeScanner
                mode="jan"
                active
                cooldownMs={1400}
                onDetected={handleJanDetected}
                flashState={flashState}
                overlayMessage="商品のJANバーコードを横向きにかざしてください"
              />
            ) : (
              <div className="flex aspect-[16/10] flex-col items-center justify-center gap-3 rounded-2xl border border-slate-700 bg-slate-900 p-6 text-center">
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
                      : '親機側で「連携親機で起動」または「端末連携ON」のレジ画面を開いたままにしてください。'}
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

            {/* High-Contrast Result Banner */}
            <div
              key={lastFeedback?.id ?? 'idle'}
              className={`flex min-h-[68px] items-center gap-3 rounded-xl border px-4 py-3 ${
                !lastFeedback
                  ? 'border-slate-800 bg-slate-900 text-slate-400'
                  : lastFeedback.status === 'added'
                  ? 'border-emerald-500 bg-emerald-950/90 text-emerald-100'
                  : lastFeedback.status === 'not_found'
                  ? 'border-amber-500 bg-amber-950/90 text-amber-100'
                  : 'border-red-500 bg-red-950/90 text-red-100'
              }`}
            >
              {!lastFeedback ? (
                <ScanBarcode className="h-6 w-6 shrink-0 text-slate-500" />
              ) : lastFeedback.status === 'added' ? (
                <CheckCircle2 className="h-7 w-7 shrink-0 text-emerald-400" />
              ) : lastFeedback.status === 'not_found' ? (
                <AlertTriangle className="h-7 w-7 shrink-0 text-amber-400" />
              ) : (
                <XCircle className="h-7 w-7 shrink-0 text-red-400" />
              )}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-black">
                  {lastFeedback ? lastFeedback.message : 'スキャン待機中'}
                </div>
                {lastFeedback?.status === 'added' && (
                  <div className="tabular-nums mt-0.5 text-xs font-semibold text-emerald-300">
                    ¥{lastFeedback.price?.toLocaleString()} ・ カート{lastFeedback.cartQuantity}点
                    （残在庫 {lastFeedback.remainingStock}）
                  </div>
                )}
              </div>
            </div>

            {/* Fallback Manual JAN Send */}
            <form onSubmit={handleManualSend} className="flex gap-2">
              <input
                type="text"
                inputMode="numeric"
                value={manualJan}
                onChange={(e) => setManualJan(e.target.value)}
                placeholder="読めない場合はJAN番号を手入力..."
                className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-3 font-mono text-sm text-white placeholder:text-slate-500 outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={status !== 'connected' || !manualJan.trim()}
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
                            : item.status === 'not_found'
                            ? 'text-amber-300'
                            : 'text-red-400'
                        }`}
                      >
                        {item.status === 'added'
                          ? `[OK] ${item.productName}`
                          : item.status === 'not_found'
                          ? `[未登録] ${item.jan}`
                          : `[ブロック] ${item.productName ?? item.jan}`}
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
          </>
        )}
      </main>
    </div>
  );
}
