import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  CameraOff,
  Flashlight,
  RefreshCw,
  ScanBarcode,
} from 'lucide-react';
import {
  initBarcodeEngine,
  scanVideoFrame,
  type ScanTargetMode,
} from '../utils/barcode';
import { unlockAudio } from '../utils/sound';

interface BarcodeScannerProps {
  mode?: ScanTargetMode;
  square?: boolean;
  active?: boolean;
  paused?: boolean;
  cooldownMs?: number;
  onDetected: (code: string) => void;
  flashState?: 'idle' | 'ok' | 'error';
  overlayMessage?: string;
}

export function BarcodeScanner({
  mode = 'jan',
  square = false,
  active = true,
  paused = false,
  cooldownMs = 1400,
  onDetected,
  flashState = 'idle',
  overlayMessage,
}: BarcodeScannerProps) {
  // Pause decoding without tearing down the MediaStream or reopening permissions.
  const pauseRef = useRef(paused);
  const pausedAtRef = useRef<number | null>(paused ? Date.now() : null);
  const generation = useRef(0);
  const lastScanRef = useRef('');
  useEffect(() => {
    if (paused && !pauseRef.current) {
      pausedAtRef.current = Date.now();
    } else if (!paused && pauseRef.current) {
      if (pausedAtRef.current !== null && Date.now() - pausedAtRef.current >= cooldownMs) {
        lastScanRef.current = '';
      }
      pausedAtRef.current = null;
    }
    pauseRef.current = paused;
    generation.current++;
    if (!paused && videoRef.current?.srcObject) void videoRef.current.play().catch(() => {});
  }, [paused, cooldownMs]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const [cameraReady, setCameraReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [restartNonce, setRestartNonce] = useState(0);

  useEffect(() => {
    if (!active) {
      setCameraReady(false);
      return;
    }

    let cancelled = false;
    let rafTimer: number | null = null;
    let scanning = false;
    let cleanupVisibility: (() => void) | null = null;

    const stopStream = () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };

    const start = async () => {
      setErrorMsg(null);
      setCameraReady(false);
      setTorchOn(false);
      setTorchSupported(false);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        const isInsecure =
          window.location.protocol !== 'https:' &&
          window.location.hostname !== 'localhost' &&
          window.location.hostname !== '127.0.0.1';
        setErrorMsg(
          isInsecure
            ? 'スマホやタブレットでカメラを使うには「https://」でのアクセスが必要です。公開URL（GitHub Pages等）またはHTTPS起動をご利用ください。'
            : 'このブラウザはカメラAPIに対応していません。ChromeまたはSafariをご利用ください。'
        );
        return;
      }

      try {
        const kind = await initBarcodeEngine(mode);
        if (cancelled) return;

        const videoConstraints: MediaTrackConstraints = {
          ...(selectedDeviceId
            ? { deviceId: { exact: selectedDeviceId } }
            : { facingMode: { ideal: 'environment' } }),
          width: { ideal: 1280 },
          height: { ideal: mode === 'jan' ? 960 : 720 },
          ...(mode === 'jan' ? { aspectRatio: { ideal: 4 / 3 } } : {}),
        };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        // Check torch capability & continuous autofocus
        const track = stream.getVideoTracks()[0];
        if (track) {
          try {
            const caps = track.getCapabilities?.() as
              | (MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] })
              | undefined;
            if (caps?.torch) {
              setTorchSupported(true);
            }
            if (caps?.focusMode?.includes('continuous')) {
              await track.applyConstraints({
                advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
              });
            }
          } catch {
            // Optional track capability adjustments
          }
        }

        // Refresh camera list after permission is granted
        try {
          const all = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = all.filter((d) => d.kind === 'videoinput');
          if (!cancelled) setDevices(videoInputs);
        } catch {
          // ignore
        }

        const onTrackEnded = () => {
          if (!cancelled && active && !document.hidden) {
            setRestartNonce((n) => n + 1);
          }
        };
        const onVisibility = () => {
          if (cancelled || document.hidden) return;
          const activeTrack = streamRef.current?.getVideoTracks()[0];
          if (!activeTrack || activeTrack.readyState === 'ended') {
            setRestartNonce((n) => n + 1);
          } else if (!pauseRef.current && videoRef.current?.paused) {
            void videoRef.current.play().catch(() => {});
          }
        };
        track?.addEventListener('ended', onTrackEnded);
        document.addEventListener('visibilitychange', onVisibility);

        const videoEl = videoRef.current;
        if (!videoEl || cancelled) {
          track?.removeEventListener('ended', onTrackEnded);
          document.removeEventListener('visibilitychange', onVisibility);
          return;
        }
        cleanupVisibility = () => {
          track?.removeEventListener('ended', onTrackEnded);
          document.removeEventListener('visibilitychange', onVisibility);
        };
        videoEl.srcObject = stream;
        await videoEl.play();
        if (cancelled) return;
        setCameraReady(true);

        lastScanRef.current = '';
        let missingSince: number | null = null;
        const tick = async () => {
          if (cancelled) return;
          if (!pauseRef.current && !document.hidden && !scanning && videoRef.current && canvasRef.current) {
            scanning = true;
            try {
              const frameGeneration = generation.current;
              const code = await scanVideoFrame(videoRef.current, canvasRef.current, mode, square);
              if (cancelled) return;
              if (frameGeneration !== generation.current || document.hidden) {
                missingSince = null;
              } else if (code) {
                missingSince = null;
                if (code !== lastScanRef.current) {
                  lastScanRef.current = code;
                  onDetectedRef.current(code);
                }
              } else {
                const now = Date.now();
                missingSince ??= now;
                if (now - missingSince >= cooldownMs) lastScanRef.current = '';
              }
            } catch {
              // ignore single frame error
            } finally {
              scanning = false;
            }
          }
          if (!cancelled) {
            rafTimer = window.setTimeout(tick, kind === 'native' ? 110 : 170);
          }
        };

        rafTimer = window.setTimeout(tick, 180);
      } catch (err) {
        if (cancelled) return;
        const e = err as { name?: string; message?: string };
        if (e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError') {
          setErrorMsg(
            'カメラの使用が許可されていません。ブラウザのアドレスバーからカメラを許可して「再読み込み」を押してください。'
          );
        } else if (e?.name === 'NotFoundError' || e?.name === 'DevicesNotFoundError') {
          setErrorMsg('カメラが見つかりませんでした。商品一覧ボタンや手入力をご利用ください。');
        } else {
          setErrorMsg(`カメラを起動できませんでした（${e?.message || e?.name || 'エラー'}）`);
        }
      }
    };

    start();

    return () => {
      cancelled = true;
      if (rafTimer !== null) clearTimeout(rafTimer);
      cleanupVisibility?.();
      stopStream();
    };
  }, [active, mode, square, cooldownMs, selectedDeviceId, restartNonce]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // ignore if unsupported
    }
  };

  useEffect(() => {
    if (paused && torchOn) {
      const track = streamRef.current?.getVideoTracks()[0];
      void track?.applyConstraints({ advanced: [{torch:false} as MediaTrackConstraintSet] })
        .then(() => setTorchOn(false)).catch(() => {});
    }
  }, [paused, torchOn]);

  const switchCamera = () => {
    if (devices.length <= 1) return;
    const activeTrackDeviceId =
      selectedDeviceId || streamRef.current?.getVideoTracks()[0]?.getSettings?.().deviceId || '';
    const currentIdx = devices.findIndex((d) => d.deviceId === activeTrackDeviceId);
    const nextIdx = (currentIdx + 1) % devices.length;
    setSelectedDeviceId(devices[nextIdx].deviceId);
  };

  const borderFlashClass =
    flashState === 'ok'
      ? 'ring-4 ring-emerald-400'
      : flashState === 'error'
      ? 'ring-4 ring-rose-500'
      : 'ring-1 ring-black/10';

  return (
    <div
      onClick={() => unlockAudio()}
      className={`relative w-full overflow-hidden rounded-2xl bg-[#1A1715] text-white transition-all ${borderFlashClass} ${
        square ? 'aspect-square' : mode === 'qr' ? 'aspect-[4/3] sm:aspect-[16/10]' : 'aspect-[4/3]'
      }`}
    >
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        className={square ? 'absolute inset-0 h-full w-full object-cover object-center' : mode === 'jan' ? 'h-full w-full object-contain' : 'h-full w-full object-cover'}
      />
      <canvas ref={canvasRef} className="hidden" />

      {/* Scanning reticle overlay */}
      {cameraReady && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <div
            className={`relative flex items-center justify-center rounded-xl border-2 transition-colors ${
              flashState === 'ok'
                ? 'border-emerald-400 bg-emerald-400/10'
                : flashState === 'error'
                ? 'border-rose-400 bg-rose-500/15'
                : 'border-white/75 bg-black/10'
            } ${mode === 'jan' ? 'h-[42%] w-[84%] max-w-sm' : 'h-44 w-44 sm:h-52 sm:w-52'}`}
          >
            {/* Corner brackets */}
            <span className="absolute -left-1 -top-1 h-5 w-5 rounded-tl-lg border-l-4 border-t-4 border-amber-300" />
            <span className="absolute -right-1 -top-1 h-5 w-5 rounded-tr-lg border-r-4 border-t-4 border-amber-300" />
            <span className="absolute -bottom-1 -left-1 h-5 w-5 rounded-bl-lg border-b-4 border-l-4 border-amber-300" />
            <span className="absolute -bottom-1 -right-1 h-5 w-5 rounded-br-lg border-b-4 border-r-4 border-amber-300" />

            {mode === 'jan' && !paused && (
              <div aria-hidden="true" className="scan-line" data-state={flashState} />
            )}
          </div>
          {(overlayMessage || mode === 'qr') && (
            <p className="absolute bottom-2 rounded-full bg-black/65 px-3 py-1 text-center text-xs font-medium text-white">
              {overlayMessage ?? '親機レジのQRコードを枠内に合わせてください'}
            </p>
          )}
        </div>
      )}

      {/* Top status bar */}
      <div className="absolute left-3 right-3 top-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-medium text-white/90 backdrop-blur-sm">
          <ScanBarcode className="h-3.5 w-3.5 text-amber-300" />
          <span>{mode === 'jan' ? 'バーコード' : 'QRペアリング'}</span>
        </div>

        <div className="flex items-center gap-1.5">
          {torchSupported && !paused && (
            <button
              type="button"
              onClick={toggleTorch}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium backdrop-blur-sm transition ${
                torchOn
                  ? 'bg-amber-400 text-stone-950'
                  : 'bg-black/55 text-white hover:bg-black/75'
              }`}
              title="ライトON/OFF"
            >
              <Flashlight className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{torchOn ? 'ライトON' : 'ライト'}</span>
            </button>
          )}
          {devices.length > 1 && (
            <button
              type="button"
              onClick={switchCamera}
              className="inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-1.5 text-xs font-medium text-white backdrop-blur-sm transition hover:bg-black/75"
              title="カメラ切替"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">カメラ切替</span>
            </button>
          )}
        </div>
      </div>

      {/* Loading / Error overlay */}
      {!cameraReady && !errorMsg && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#1A1715] p-6 text-center">
          <Camera className="h-9 w-9 animate-pulse text-amber-300" />
          <p className="text-sm font-medium text-white/90">カメラと読取エンジンを起動中...</p>
          <p className="text-xs text-white/60">カメラ許可のダイアログが出たら「許可」を選んでください</p>
        </div>
      )}

      {errorMsg && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#1F1A17] p-5 text-center">
          <CameraOff className="h-9 w-9 text-rose-400" />
          <p className="max-w-sm text-sm leading-relaxed text-white/90">{errorMsg}</p>
          <button
            type="button"
            onClick={() => setRestartNonce((n) => n + 1)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-4 py-2 text-xs font-semibold text-white hover:bg-white/25"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            カメラを再試行
          </button>
        </div>
      )}
    </div>
  );
}
