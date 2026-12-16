import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  Globe2,
  HeartHandshake,
  Home,
  KeyRound,
  Maximize2,
  Minimize2,
  Monitor,
  QrCode,
  RefreshCw,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { CustomerDisplayState } from '../types';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { CloudReceiptQr } from '../components/CloudReceiptQr';
import { CertificationBadgeList, CountryTag } from '../components/ProductBadges';
import {
  findCatalogEntry,
  isPlaceholderStory,
  resolveCatalogProductImage,
} from '../utils/catalogImages';
import {
  normalizeRoomCode,
  parsePairingInput,
  PosSyncClient,
  type ClientStatus,
} from '../utils/sync';

interface CustomerViewProps {
  initialRoomCode?: string;
  authHash?: string;
  relaySecret?: string;
  channelId?: string;
  localPreviewState: CustomerDisplayState;
  requirePasswordToExit?: boolean;
  onVerifyExitPassword?: (password: string) => Promise<boolean>;
  onGoHome: () => void;
  onKicked?: () => void;
}

export function CustomerView({
  initialRoomCode = '',
  authHash,
  relaySecret,
  channelId,
  localPreviewState,
  requirePasswordToExit = false,
  onVerifyExitPassword,
  onGoHome,
  onKicked,
}: CustomerViewProps) {
  const [roomInput, setRoomInput] = useState(normalizeRoomCode(initialRoomCode));
  const [activeRoom, setActiveRoom] = useState(normalizeRoomCode(initialRoomCode));
  const [activeChannelId, setActiveChannelId] = useState<string | undefined>(channelId);
  const [previewMode, setPreviewMode] = useState(false);
  const [qrPairMode, setQrPairMode] = useState(false);
  const [qrPairError, setQrPairError] = useState<string | null>(null);
  const [qrFlashState, setQrFlashState] = useState<'idle' | 'ok' | 'error'>('idle');
  const [reconnectNonce, setReconnectNonce] = useState(0);

  const [status, setStatus] = useState<ClientStatus>('disconnected');
  const [statusError, setStatusError] = useState<string | undefined>(undefined);
  const [remoteState, setRemoteState] = useState<CustomerDisplayState | null>(null);
  const [slideIndex, setSlideIndex] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Item 2: Password guard so customers cannot exit customer display into admin screens
  const [exitModalOpen, setExitModalOpen] = useState(false);
  const [exitPass, setExitPass] = useState('');
  const [exitError, setExitError] = useState<string | null>(null);

  const clientRef = useRef<PosSyncClient | null>(null);
  const receiptScrollRef = useRef<HTMLDivElement | null>(null);
  const onKickedRef = useRef(onKicked);
  onKickedRef.current = onKicked;

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (!activeRoom || previewMode) {
      clientRef.current?.disconnect();
      clientRef.current = null;
      if (!previewMode) setStatus('disconnected');
      return;
    }

    const client = new PosSyncClient(
      activeRoom,
      'customer',
      'お客さん画面',
      {
        onStatusChange: (st, _tr, err) => {
          setStatus(st);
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
          onKickedRef.current?.();
        },
        onCustomerState: (st) => {
          setRemoteState(st);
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
  }, [activeRoom, authHash, relaySecret, activeChannelId, previewMode, reconnectNonce]);

  const rawState = previewMode ? localPreviewState : remoteState;

  // Hydrate product photos and full verbatim stories from local catalog if compact relay truncated them
  const displayState = (() => {
    if (!rawState) return null;
    if (previewMode) return rawState;

    const findLocalMeta = (
      id?: string,
      jan?: string,
      name?: string,
      productCode?: string,
      remoteStory?: string
    ) => {
      const hit = localPreviewState.showcaseProducts.find(
        (p) =>
          (id && p.id === id) ||
          (productCode && p.productCode === productCode) ||
          (jan && p.jan === jan) ||
          (name && p.name === name)
      );
      const catalog = findCatalogEntry({ id, productCode, name });
      const catalogImg = resolveCatalogProductImage({ id, productCode, name });
      const fallbackStory =
        (hit && !isPlaceholderStory(hit.story) ? hit.story : undefined) || catalog?.story;
      const trimmedRemote = (remoteStory ?? '').trim();
      const shouldUseFallbackStory =
        Boolean(fallbackStory) &&
        (!trimmedRemote ||
          isPlaceholderStory(trimmedRemote) ||
          (fallbackStory!.length > trimmedRemote.length &&
            fallbackStory!.startsWith(trimmedRemote)));

      return {
        imageDataUrl: hit?.imageDataUrl || catalogImg,
        story: shouldUseFallbackStory ? fallbackStory! : remoteStory || fallbackStory || '',
      };
    };

    const hydratedShowcase =
      rawState.showcaseProducts.length > 0
        ? rawState.showcaseProducts.map((p) => {
            const meta = findLocalMeta(p.id, p.jan, p.name, p.productCode, p.story);
            return {
              ...p,
              imageDataUrl: p.imageDataUrl || meta.imageDataUrl,
              story: meta.story,
            };
          })
        : localPreviewState.showcaseProducts;

    const hydratedSpotlight = rawState.spotlightProduct
      ? (() => {
          const sp = rawState.spotlightProduct;
          const meta = findLocalMeta(sp.id, sp.jan, sp.name, sp.productCode, sp.story);
          return {
            ...sp,
            imageDataUrl: sp.imageDataUrl || meta.imageDataUrl,
            story: meta.story,
          };
        })()
      : null;

    const hydratedCart = rawState.cart.map((c) => {
      const meta = findLocalMeta(c.productId, c.jan, c.name, c.productCode, c.story);
      return {
        ...c,
        imageDataUrl: c.imageDataUrl || meta.imageDataUrl,
        story: meta.story,
      };
    });

    return {
      ...rawState,
      cart: hydratedCart,
      spotlightProduct: hydratedSpotlight,
      showcaseProducts: hydratedShowcase,
    };
  })();

  // Item 12: Auto-scroll receipt list to the latest scanned item whenever cart updates
  useEffect(() => {
    if (receiptScrollRef.current) {
      receiptScrollRef.current.scrollTop = receiptScrollRef.current.scrollHeight;
    }
  }, [displayState?.cart.length, displayState?.totalCount]);

  const showcaseList = displayState?.showcaseProducts ?? [];

  useEffect(() => {
    if (!displayState || displayState.phase !== 'idle' || showcaseList.length <= 1) return;
    const timer = window.setInterval(() => {
      setSlideIndex((i) => (i + 1) % showcaseList.length);
    }, 8000);
    return () => clearInterval(timer);
  }, [displayState?.phase, showcaseList.length]);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore unsupported fullscreen
    }
  };

  const handleRequestHome = () => {
    if (!requirePasswordToExit) {
      onGoHome();
      return;
    }
    setExitPass('');
    setExitError(null);
    setExitModalOpen(true);
  };

  const handleVerifyExit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onVerifyExitPassword) {
      onGoHome();
      return;
    }
    const ok = await onVerifyExitPassword(exitPass);
    if (!ok) {
      setExitError('パスワードが一致しません。');
      return;
    }
    setExitModalOpen(false);
    onGoHome();
  };

  const handleConnectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parsePairingInput(roomInput);
    if (parsed?.room) {
      setPreviewMode(false);
      setActiveRoom(parsed.room);
      if (parsed.channelId) setActiveChannelId(parsed.channelId);
      setRoomInput(parsed.room);
      setQrPairMode(false);
    }
  };

  // Pairing Setup Screen
  if (!activeRoom && !previewMode) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-100 p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-300 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={handleRequestHome}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100"
            >
              <Home className="h-3.5 w-3.5" />
              メニューへ
            </button>
            <span className="rounded bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-emerald-900">
              表示専用
            </span>
          </div>

          <div className="mt-5 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Monitor className="h-6 w-6 text-emerald-400" />
            </div>
            <h1 className="mt-3 text-xl font-black text-slate-900">お客様用画面を接続</h1>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              親機レジに表示された4桁の数字コードを入力すると、お買い上げ金額と商品のフェアトレード情報が自動連動します。
            </p>
          </div>

          {qrPairMode ? (
            <div className="mt-4 space-y-2">
              <BarcodeScanner
                mode="qr"
                active={qrPairMode}
                flashState={qrFlashState}
                onDetected={(raw) => {
                  const parsed = parsePairingInput(raw);
                  if (parsed?.room) {
                    setQrPairError(null);
                    setQrFlashState('ok');
                    setActiveRoom(parsed.room);
                    if (parsed.channelId) setActiveChannelId(parsed.channelId);
                    setRoomInput(parsed.room);
                    setQrPairMode(false);
                  } else {
                    setQrFlashState('error');
                    setQrPairError(
                      raw.includes('receipt=')
                        ? 'これはクラウドレシート用QRです。端末接続には親機レジの「端末連携」QRを読み取ってください。'
                        : '接続用のQRコードではありません。親機レジの「端末連携」QRを読み取ってください。'
                    );
                    window.setTimeout(() => setQrFlashState('idle'), 700);
                  }
                }}
                overlayMessage="親機レジの「お客さん画面用QR」をかざしてください"
              />
              {qrPairError && (
                <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
                  {qrPairError}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  setQrPairError(null);
                  setQrPairMode(false);
                }}
                className="w-full rounded-lg bg-slate-100 py-2.5 text-xs font-bold text-slate-700"
              >
                コード入力に戻る
              </button>
            </div>
          ) : (
            <form onSubmit={handleConnectSubmit} className="mt-5 space-y-3">
              <input
                type="text"
                inputMode="numeric"
                maxLength={4}
                value={roomInput}
                onChange={(e) => setRoomInput(normalizeRoomCode(e.target.value))}
                placeholder="4桁コード（例: 2026）"
                className="w-full rounded-xl border border-slate-300 bg-slate-50 px-4 py-3.5 text-center font-mono text-2xl font-black tracking-[0.22em] text-slate-900 outline-none focus:border-slate-900"
              />
              <button
                type="submit"
                disabled={roomInput.length < 4}
                className="w-full rounded-xl bg-emerald-700 py-3.5 text-sm font-black text-white hover:bg-emerald-800 disabled:opacity-40"
              >
                親機レジに接続して表示
              </button>
              <button
                type="button"
                onClick={() => {
                  setQrPairError(null);
                  setQrPairMode(true);
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
              >
                <QrCode className="h-4 w-4" />
                カメラで親機のQRコードを読む
              </button>
            </form>
          )}

          <div className="mt-5 border-t border-slate-200 pt-4 text-center">
            <button
              type="button"
              onClick={() => setPreviewMode(true)}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 hover:underline"
            >
              <Eye className="h-3.5 w-3.5" />
              この端末のデータで表示プレビューを確認
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Waiting for first sync
  if (!displayState) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-100 p-6 text-center">
        <div
          className={`flex h-14 w-14 items-center justify-center rounded-xl ${
            status === 'error' ? 'bg-red-700 text-white' : 'bg-slate-900 text-emerald-400'
          }`}
        >
          {status === 'error' ? (
            <WifiOff className="h-7 w-7" />
          ) : (
            <Wifi className="h-7 w-7 animate-pulse" />
          )}
        </div>
        <h2 className="mt-4 text-xl font-black text-slate-900">
          {status === 'error'
            ? `親機レジ（コード ${activeRoom}）への接続エラー`
            : `親機レジ（コード ${activeRoom}）へ接続中...`}
        </h2>
        {statusError && (
          <p className="mt-2 max-w-md rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-950">
            {statusError}
          </p>
        )}
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={() => setActiveRoom('')}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700"
          >
            コード変更
          </button>
          <button
            type="button"
            onClick={handleRequestHome}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white"
          >
            メニューへ戻る
          </button>
        </div>
      </div>
    );
  }

  const currentSlide = showcaseList[slideIndex % Math.max(1, showcaseList.length)];
  const spotlight =
    displayState.spotlightProduct ??
    (displayState.cart.length > 0
      ? {
          id: displayState.cart[displayState.cart.length - 1].productId,
          jan: displayState.cart[displayState.cart.length - 1].jan,
          name: displayState.cart[displayState.cart.length - 1].name,
          price: displayState.cart[displayState.cart.length - 1].price,
          countryCode: displayState.cart[displayState.cart.length - 1].countryCode,
          countryName: displayState.cart[displayState.cart.length - 1].countryName,
          region: displayState.cart[displayState.cart.length - 1].region,
          story: displayState.cart[displayState.cart.length - 1].story,
          badges: displayState.cart[displayState.cart.length - 1].badges,
          imageDataUrl: displayState.cart[displayState.cart.length - 1].imageDataUrl,
        }
      : null);

  const isConnectionLost = !previewMode && status !== 'connected';

  return (
    <div className="relative flex min-h-screen flex-col bg-slate-100 text-slate-900">
      {/* Crisp Store Display Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3 sm:px-5 py-3 text-white">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-white">
            <Globe2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-black tracking-tight sm:text-xl">
              {displayState.bazaarName}
            </h1>
            <p className="hidden text-xs text-slate-300 sm:block">{displayState.subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold ${
              previewMode
                ? 'bg-amber-500/20 text-amber-300'
                : status === 'connected'
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'bg-red-500/20 text-red-300'
            }`}
          >
            {previewMode ? (
              'プレビュー'
            ) : status === 'connected' ? (
              <>
                <Wifi className="h-3 w-3" /> レジ連動中
              </>
            ) : (
              <>
                <WifiOff className="h-3 w-3" /> 再接続中
              </>
            )}
          </span>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
            title={isFullscreen ? '全画面解除' : '全画面表示'}
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
          <button
            type="button"
            onClick={handleRequestHome}
            className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
            aria-label="メニューへ戻る" title={requirePasswordToExit ? '担当者メニュー（パスワード保護）' : 'メニューへ戻る'}
          >
            <Home className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Item 12: Prominent Reconnecting Overlay during checkout/completed (never traps user; non-blocking banner on idle) */}
      {isConnectionLost && displayState.phase === 'idle' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-5 py-2.5 text-xs font-bold text-amber-950">
          <div className="flex items-center gap-2">
            <RefreshCw className="h-4 w-4 animate-spin text-amber-700" />
            <span>
              レジと再接続しています...{statusError ? `（${statusError}）` : ''}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setReconnectNonce((n) => n + 1)}
              className="rounded-md bg-slate-900 px-3 py-1 text-[11px] font-bold text-white hover:bg-slate-800"
            >
              今すぐ再接続
            </button>
            <button
              type="button"
              onClick={() => setPreviewMode(true)}
              className="rounded-md border border-amber-400 bg-white px-3 py-1 text-[11px] font-bold text-amber-950 hover:bg-amber-100"
            >
              プレビュー表示
            </button>
          </div>
        </div>
      )}

      {isConnectionLost && displayState.phase !== 'idle' && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-slate-950/80 p-6 text-center text-white backdrop-blur-sm">
          <RefreshCw className="h-12 w-12 animate-spin text-emerald-400" />
          <h2 className="mt-4 text-2xl font-black">レジと再接続しています...</h2>
          <p className="mt-2 max-w-md text-sm text-slate-300">
            通信が一時的に途切れています。正確な合計金額を表示するため、接続が復帰するまでお待ちください。
          </p>
          {statusError && (
            <p className="mt-3 rounded-lg bg-amber-500/20 px-4 py-2 text-xs text-amber-200">
              {statusError}
            </p>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setReconnectNonce((n) => n + 1)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-black text-white hover:bg-emerald-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              今すぐ再接続
            </button>
            <button
              type="button"
              onClick={handleRequestHome}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-500 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:bg-slate-700"
            >
              <Home className="h-3.5 w-3.5" />
              メニューへ戻る
            </button>
          </div>
        </div>
      )}

      {/* PHASE 1: IDLE / WELCOME & PRODUCT STORY SHOWCASE */}
      {displayState.phase === 'idle' && (
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center gap-5 p-5 sm:p-7">
          <div className="rounded-xl border border-slate-300 bg-white px-6 py-4 text-center shadow-2xs">
            <div className="text-xs font-black uppercase tracking-widest text-emerald-700">
              WELCOME / FAIRTRADE BAZAAR
            </div>
            <p className="mt-1 text-xl font-black text-slate-900 sm:text-2xl">
              {displayState.welcomeMessage}
            </p>
          </div>

          {currentSlide && (
            <div
              key={currentSlide.id}
              className="animate-pop-in grid overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-sm lg:grid-cols-12"
            >
              <div className="relative flex items-center justify-center border-b border-slate-200 bg-white lg:col-span-5 lg:border-b-0 lg:border-r">
                {currentSlide.imageDataUrl ? (
                  <img
                    src={currentSlide.imageDataUrl}
                    alt={currentSlide.name}
                    className="h-64 w-full bg-white object-contain p-3 lg:h-full lg:min-h-[360px]"
                  />
                ) : (
                  <div className="flex h-64 w-full items-center justify-center text-sm font-bold text-slate-400 lg:h-full">
                    NO IMAGE
                  </div>
                )}
                {currentSlide.stock <= 0 && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-900/55">
                    <span className="rounded-lg bg-red-600 px-5 py-2 text-xl font-black tracking-wider text-white shadow-lg">
                      SOLD OUT（売り切れ）
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-col justify-between p-6 sm:p-8 lg:col-span-7">
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-4">
                    <CountryTag
                      countryCode={currentSlide.countryCode}
                      countryName={currentSlide.countryName}
                      region={currentSlide.region}
                      size="lg"
                    />
                    <div className="text-right">
                      <span className="text-xs font-bold text-slate-500">税込価格</span>
                      <div className="tabular-nums text-3xl font-black text-slate-900">
                        ¥{currentSlide.price.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  <h2 className="mt-4 text-2xl font-black leading-tight text-slate-900 sm:text-3xl">
                    {currentSlide.name}
                  </h2>

                  <div className="mt-3">
                    <CertificationBadgeList badges={currentSlide.badges} />
                  </div>

                  <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
                    <div className="text-xs font-black tracking-wider text-emerald-800">
                      商品のストーリー・生産地紹介
                    </div>
                    <p className="mt-2 max-h-56 overflow-y-auto whitespace-pre-line pr-1 text-sm font-medium leading-relaxed text-slate-800 sm:text-base">
                      {currentSlide.story}
                    </p>
                  </div>
                </div>

                {showcaseList.length > 1 && (
                  <div className="mt-5 flex items-center justify-between pt-2">
                    <span className="text-xs font-bold text-slate-500">
                      取り扱い商品のご案内（自動切替）
                    </span>
                    <div className="flex gap-1.5">
                      {showcaseList.map((p, idx) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setSlideIndex(idx)}
                          className={`h-2 rounded-full transition-all ${
                            idx === slideIndex % showcaseList.length
                              ? 'w-7 bg-slate-900'
                              : 'w-2 bg-slate-300'
                          }`}
                          aria-label={`${idx + 1}番目の商品`}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      )}

      {/* PHASE 2: ACTIVE CHECKOUT (AUTO-SCROLL FULL RECEIPT + LATEST SCANNED SPOTLIGHT) */}
      {displayState.phase === 'scanning' && (
        <main className="mx-auto grid w-full max-w-7xl flex-1 gap-4 p-4 sm:p-5 lg:grid-cols-12">
          {/* Left: High-Contrast Receipt & Total Monitor */}
          <section className="flex flex-col overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-sm lg:col-span-6">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
              <h2 className="text-base font-black text-slate-900">
                お買い上げ明細（全{displayState.cart.length}品目）
              </h2>
              <span className="tabular-nums rounded-md bg-slate-900 px-3 py-1 text-sm font-black text-white">
                計 {displayState.totalCount} 点
              </span>
            </div>

            <div
              ref={receiptScrollRef}
              className="max-h-[44vh] flex-1 divide-y divide-slate-200 overflow-y-auto px-5"
            >
              {displayState.cart.map((item) => {
                const isLatest = spotlight && spotlight.id === item.productId;
                return (
                  <div
                    key={item.productId}
                    className={`flex items-center justify-between gap-3 py-3.5 transition ${
                      isLatest ? '-mx-5 bg-emerald-50/80 px-5' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        {isLatest && (
                          <span className="shrink-0 rounded bg-emerald-700 px-1.5 py-0.5 text-[10px] font-black text-white">
                            NEW
                          </span>
                        )}
                        <div className="truncate text-base font-black text-slate-900 sm:text-lg">
                          {item.name}
                        </div>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-xs text-slate-600">
                        <CountryTag
                          countryCode={item.countryCode}
                          countryName={item.countryName}
                          size="xs"
                        />
                        <span className="tabular-nums font-semibold">
                          ¥{item.price.toLocaleString()} × {item.quantity}
                        </span>
                      </div>
                    </div>
                    <div className="tabular-nums text-2xl font-black text-slate-900">
                      ¥{(item.price * item.quantity).toLocaleString()}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Huge High-Contrast Total Footer */}
            <div className="border-t-2 border-slate-900 bg-slate-900 px-5 py-4 text-white">
              <div className="flex items-baseline justify-between">
                <span className="text-base font-bold text-slate-300">お支払い合計（税込）</span>
                <span className="tabular-nums text-5xl font-black tracking-tight text-emerald-400 sm:text-6xl">
                  ¥{displayState.totalAmount.toLocaleString()}
                </span>
              </div>
              {displayState.impactMessageEnabled !== false &&
                (displayState.impactTitle || displayState.impactMessage) && (
                  <div className="mt-3 rounded-lg bg-white/10 px-3.5 py-2.5 text-sm">
                    <div className="flex items-center gap-1.5 text-xs font-black text-emerald-300">
                      <HeartHandshake className="h-4 w-4" />
                      <span>{displayState.impactTitle}</span>
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-slate-100 sm:text-sm">
                      {displayState.impactMessage}
                    </p>
                  </div>
                )}
            </div>
          </section>

          {/* Right: Current Scanned Product Information Card */}
          <section className="flex flex-col overflow-hidden rounded-2xl border border-slate-300 bg-white shadow-sm lg:col-span-6">
            {spotlight ? (
              <div key={spotlight.id} className="animate-pop-in flex flex-1 flex-col">
                <div className="relative h-56 w-full border-b border-slate-200 bg-white sm:h-64">
                  {spotlight.imageDataUrl ? (
                    <img
                      src={spotlight.imageDataUrl}
                      alt={spotlight.name}
                      className="h-full w-full bg-white object-contain p-2"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-sm font-bold text-slate-400">
                      NO IMAGE
                    </div>
                  )}
                  <div className="absolute left-4 top-4">
                    <span className="rounded-md bg-slate-900/90 px-3 py-1 text-xs font-bold text-emerald-300 shadow">
                      ただいまスキャンした商品
                    </span>
                  </div>
                </div>

                <div className="flex flex-1 flex-col justify-between p-5 sm:p-6">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CountryTag
                        countryCode={spotlight.countryCode}
                        countryName={spotlight.countryName}
                        region={spotlight.region}
                        size="lg"
                      />
                      <span className="tabular-nums text-3xl font-black text-slate-900">
                        ¥{spotlight.price.toLocaleString()}
                      </span>
                    </div>

                    <h3 className="mt-3 text-2xl font-black leading-snug text-slate-900 sm:text-3xl">
                      {spotlight.name}
                    </h3>

                    <div className="mt-2.5">
                      <CertificationBadgeList badges={spotlight.badges} />
                    </div>

                    <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                      <div className="text-[11px] font-black tracking-wider text-emerald-800">
                        フェアトレード・ストーリー
                      </div>
                      <p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-line pr-1 text-sm font-medium leading-relaxed text-slate-800 sm:text-base">
                        {spotlight.story}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center p-8 text-sm font-bold text-slate-400">
                商品をスキャンすると詳細が表示されます
              </div>
            )}
          </section>
        </main>
      )}

      {/* PHASE 3: CHECKOUT COMPLETED (LARGE CHANGE + FAIRTRADE IMPACT) */}
      {displayState.phase === 'completed' && displayState.lastCompletedSale && (
        <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-center justify-center p-3 sm:p-5">
          <div className="animate-pop-in w-full overflow-hidden rounded-2xl border-2 border-slate-900 bg-white shadow-xl">
            <div className="flex flex-col items-center bg-emerald-700 px-5 py-4 text-center text-white sm:px-6 sm:py-5">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-8 w-8 sm:h-9 sm:w-9" />
                <h2 className="text-2xl font-black tracking-tight sm:text-3xl">
                  ありがとうございました
                </h2>
              </div>
              <p className="mt-0.5 font-mono text-xs text-emerald-100">
                お会計完了 ・ 伝票番号 {displayState.lastCompletedSale.receiptNo}
              </p>
            </div>

            <div
              className={`grid gap-5 p-4 sm:p-6 ${
                displayState.cloudReceiptEnabled !== false
                  ? 'md:grid-cols-[minmax(0,1fr)_minmax(290px,360px)] md:items-stretch'
                  : ''
              }`}
            >
              <div className="flex flex-col justify-between gap-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-300 bg-slate-50 p-3.5 text-center">
                    <div className="text-xs font-bold text-slate-500">お支払い合計</div>
                    <div className="tabular-nums mt-1 text-2xl font-black text-slate-900 lg:text-3xl">
                      ¥{displayState.lastCompletedSale.totalAmount.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-300 bg-slate-50 p-3.5 text-center">
                    <div className="text-xs font-bold text-slate-500">お預かり</div>
                    <div className="tabular-nums mt-1 text-2xl font-black text-slate-900 lg:text-3xl">
                      ¥{displayState.lastCompletedSale.receivedAmount.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-xl border-2 border-emerald-600 bg-emerald-50 p-3.5 text-center">
                    <div className="text-xs font-black text-emerald-800">お釣り</div>
                    <div className="tabular-nums mt-1 text-3xl font-black text-emerald-700 lg:text-4xl">
                      {displayState.lastCompletedSale.changeAmount === 0
                        ? 'ちょうど'
                        : `¥${displayState.lastCompletedSale.changeAmount.toLocaleString()}`}
                    </div>
                  </div>
                </div>

                {displayState.impactMessageEnabled !== false &&
                  (displayState.impactTitle || displayState.lastCompletedSale.impactMessage) && (
                    <div className="flex flex-1 flex-col justify-center rounded-xl border border-slate-300 bg-slate-50 p-4 text-center sm:p-5">
                      <div className="mx-auto inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1 text-xs font-bold text-emerald-300">
                        <HeartHandshake className="h-4 w-4" />
                        {displayState.impactTitle}
                      </div>

                      {displayState.countriesInCart.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap justify-center gap-2">
                          {displayState.countriesInCart.map((c) => (
                            <CountryTag
                              key={`${c.code}-${c.name}`}
                              countryCode={c.code}
                              countryName={c.name}
                              size="lg"
                            />
                          ))}
                        </div>
                      )}

                      <p className="mt-3 text-base font-bold leading-relaxed text-slate-900 lg:text-lg">
                        {displayState.lastCompletedSale.impactMessage}
                      </p>
                    </div>
                  )}
              </div>

              {displayState.cloudReceiptEnabled !== false && (
                <div>
                  <CloudReceiptQr
                    sale={displayState.lastCompletedSale}
                    bazaarName={displayState.bazaarName}
                    subtitle={displayState.subtitle}
                    size={260}
                    showActions={false}
                    customerDisplay
                  />
                </div>
              )}
            </div>
          </div>
        </main>
      )}

      {/* Password Exit Guard Modal for Customer Display */}
      {exitModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleVerifyExit}
            className="animate-pop-in w-full max-w-sm rounded-2xl border border-slate-300 bg-white p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-black text-slate-900">
                <KeyRound className="h-4 w-4 text-emerald-700" />
                担当者確認（お客様画面の終了）
              </div>
              <button
                type="button"
                onClick={() => setExitModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-xs text-slate-600">
              お客様画面から戻るにはパスワードを入力してください。
            </p>
            <input
              type="password"
              autoFocus
              value={exitPass}
              onChange={(e) => setExitPass(e.target.value)}
              placeholder="パスワードを入力"
              className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900"
            />
            {exitError && <p className="mt-1.5 text-xs font-bold text-red-600">{exitError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setExitModalOpen(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold text-slate-700"
              >
                キャンセル
              </button>
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-black text-white"
              >
                ロック画面へ戻る
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
