import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { isSupportedBarcode, normalizeJan } from './jan';

export type ScannerEngineKind = 'native' | 'wasm';
export type ScanTargetMode = 'jan' | 'qr';

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue: string; format: string }>>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

let zxingPrepared = false;
let zxingPromise: Promise<void> | null = null;
let nativeJanDetector: NativeBarcodeDetector | null | undefined = undefined;
let nativeQrDetector: NativeBarcodeDetector | null | undefined = undefined;
const nativeMissCounter: Record<ScanTargetMode, number> = { jan: 0, qr: 0 };

function getWasmUrl(): string {
  const base = import.meta.env.BASE_URL || './';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const originBase =
    (typeof document !== 'undefined' && document.baseURI) || window.location.href;
  return new URL(`${normalizedBase}wasm/zxing_reader.wasm`, originBase).href;
}

async function ensureZxingReady(): Promise<void> {
  if (zxingPrepared) return;
  if (!zxingPromise) {
    zxingPromise = prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) => {
          if (path.endsWith('.wasm')) {
            return getWasmUrl();
          }
          return prefix + path;
        },
      },
      fireImmediately: true,
    })
      .then(() => {
        zxingPrepared = true;
      })
      .catch((err) => {
        zxingPromise = null;
        throw err;
      });
  }
  await zxingPromise;
}

async function getNativeDetector(mode: ScanTargetMode): Promise<NativeBarcodeDetector | null> {
  if (mode === 'jan' && nativeJanDetector !== undefined) return nativeJanDetector;
  if (mode === 'qr' && nativeQrDetector !== undefined) return nativeQrDetector;

  const ctor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorConstructor })
    .BarcodeDetector;

  if (!ctor) {
    if (mode === 'jan') nativeJanDetector = null;
    else nativeQrDetector = null;
    return null;
  }

  try {
    const supported = ctor.getSupportedFormats ? await ctor.getSupportedFormats() : [];
    const desired = mode === 'jan' ? ['ean_13', 'ean_8', 'code_128'] : ['qr_code'];
    const available = desired.filter((f) => supported.includes(f));
    if (available.length !== desired.length) {
      if (mode === 'jan') nativeJanDetector = null;
      else nativeQrDetector = null;
      return null;
    }
    const detector = new ctor({ formats: available });
    if (mode === 'jan') nativeJanDetector = detector;
    else nativeQrDetector = detector;
    return detector;
  } catch {
    if (mode === 'jan') nativeJanDetector = null;
    else nativeQrDetector = null;
    return null;
  }
}

export async function initBarcodeEngine(mode: ScanTargetMode): Promise<ScannerEngineKind> {
  const native = await getNativeDetector(mode);
  if (native) return 'native';
  await ensureZxingReady();
  return 'wasm';
}

/**
 * Scan one video frame for either JAN-13/JAN-8 or QR code.
 * Uses native BarcodeDetector when available (fast on Android Chrome / Edge / Chromebook)
 * and automatically falls back to zxing-wasm (fast C++ WASM, works reliably on iOS Safari).
 */
export async function scanVideoFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  mode: ScanTargetMode,
  square = false
): Promise<string | null> {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }

  // Match the centered object-cover preview for both detection engines.
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const sw = square ? Math.min(vw, vh) : vw;
  const sh = square ? sw : vh;
  const scale = Math.min(1, (mode === 'jan' ? 1080 : 960) / sw, 1280 / sh);
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  function drawFrame() {
    if (canvas.width !== dw) canvas.width = dw;
    if (canvas.height !== dh) canvas.height = dh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx?.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, dw, dh);
    return ctx;
  }
  const cropped = square ? drawFrame() : null;
  if (square && !cropped) return null;
  const native = await getNativeDetector(mode);
  if (native) {
    try {
      const results = await native.detect(square ? canvas : video);
      for (const r of results) {
        const val = r.rawValue?.trim();
        if (!val) continue;
        if (mode === 'jan') {
          const clean = normalizeJan(val);
          if (/^\d{5,6}$/.test(val) || isSupportedBarcode(clean)) {
            nativeMissCounter.jan = 0;
            return clean;
          }
        } else {
          nativeMissCounter.qr = 0;
          return val;
        }
      }
      nativeMissCounter[mode] += 1;
      const wasmInterval = mode === 'qr' ? 2 : 3;
      if (nativeMissCounter[mode] % wasmInterval !== 0) {
        return null;
      }
    } catch {
      // Fall through to WASM if native fails on a frame
    }
  }

  await ensureZxingReady();

  const ctx = cropped ?? drawFrame();
  if (!ctx) return null;
  const imageData = ctx.getImageData(0, 0, dw, dh);
  const results = await readBarcodes(imageData, {
    formats: mode === 'jan' ? ['EAN-13', 'EAN-8', 'Code128'] : ['QRCode'],
    binarizer: 'LocalAverage',
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
    maxNumberOfSymbols: 1,
  });

  for (const r of results) {
    if (!r.isValid || !r.text) continue;
    if (mode === 'jan') {
      const clean = normalizeJan(r.text);
      if (/^\d{5,6}$/.test(r.text) || isSupportedBarcode(clean)) return clean;
    } else {
      return r.text.trim();
    }
  }

  return null;
}
