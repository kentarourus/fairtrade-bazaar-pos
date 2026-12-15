import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, RefreshCw, X } from 'lucide-react';
import { compressVideoFrame } from '../utils/image';

interface PhotoCaptureCameraProps {
  active: boolean;
  onCapture: (dataUrl: string) => void;
  onClose: () => void;
}

export function PhotoCaptureCamera({ active, onCapture, onClose }: PhotoCaptureCameraProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceIndex, setDeviceIndex] = useState<number>(-1);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setReady(false);
  }, []);

  useEffect(() => {
    if (!active) {
      stopStream();
      return;
    }

    let cancelled = false;

    const startCamera = async () => {
      stopStream();
      setError(null);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setError('このブラウザではカメラ直接起動に対応していません。「端末カメラ」または「画像ファイルを選択」をご利用ください。');
        return;
      }

      const selectedDevice = deviceIndex >= 0 ? devices[deviceIndex] : undefined;
      const primaryConstraints: MediaStreamConstraints = {
        audio: false,
        video: selectedDevice
          ? {
              deviceId: { exact: selectedDevice.deviceId },
              width: { ideal: 1280 },
              height: { ideal: 960 },
            }
          : {
              facingMode: { ideal: facingMode },
              width: { ideal: 1280 },
              height: { ideal: 960 },
            },
      };

      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia(primaryConstraints);
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        } catch (err) {
          if (!cancelled) {
            const msg =
              err instanceof Error && err.name === 'NotAllowedError'
                ? 'カメラの使用が許可されていません。ブラウザのカメラ権限を許可するか、「端末カメラ」をご利用ください。'
                : 'カメラを起動できませんでした。他のアプリやJANスキャナがカメラを使用していないか確認してください。';
            setError(msg);
          }
          return;
        }
      }

      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        try {
          await videoRef.current.play();
        } catch {
          // autoplay may resolve via onLoadedMetadata
        }
      }

      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) {
          setDevices(all.filter((d) => d.kind === 'videoinput'));
        }
      } catch {
        // ignore device enumeration failure
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [active, facingMode, deviceIndex, stopStream]);

  const handleSwitchCamera = () => {
    if (devices.length > 1) {
      setDeviceIndex((prev) => (prev < 0 ? 1 : (prev + 1) % devices.length));
    } else {
      setDeviceIndex(-1);
      setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'));
    }
  };

  const handleShutter = () => {
    const video = videoRef.current;
    if (!video || !ready) return;
    try {
      const dataUrl = compressVideoFrame(video, 480, 0.82);
      stopStream();
      onCapture(dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : '撮影に失敗しました');
    }
  };

  if (!active) return null;

  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-slate-300 bg-slate-950 text-white">
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
          <Camera className="h-3.5 w-3.5" />
          商品カメラ撮影（自動で軽量圧縮されます）
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleSwitchCamera}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-bold text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className="h-3 w-3" />
            カメラ切替
          </button>
          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="カメラを閉じる"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {error ? (
        <div className="flex items-start gap-2 p-4 text-xs text-amber-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>{error}</span>
        </div>
      ) : (
        <div className="relative bg-black">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            onLoadedMetadata={() => setReady(true)}
            className="max-h-64 w-full object-contain"
          />
          {!ready && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/75 text-xs font-bold text-slate-300">
              カメラを起動しています…
            </div>
          )}
          <div className="pointer-events-none absolute inset-4 rounded-xl border-2 border-dashed border-white/40" />
        </div>
      )}

      <div className="flex items-center justify-between gap-2 bg-slate-900 px-3 py-2.5">
        <span className="text-[11px] text-slate-300">
          枠内に商品を合わせて「撮影する」を押してください
        </span>
        <button
          type="button"
          disabled={!ready || Boolean(error)}
          onClick={handleShutter}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-black text-white shadow hover:bg-emerald-500 disabled:opacity-40"
        >
          <Camera className="h-4 w-4" />
          撮影する
        </button>
      </div>
    </div>
  );
}
