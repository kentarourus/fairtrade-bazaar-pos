/**
 * Synthesized POS audio cues using Web Audio API (zero external audio files).
 * Works cleanly on iOS Safari, Android Chrome, Windows, and Chromebook once unlocked.
 */

export type ScannerSoundPreset = 'pos_crisp' | 'chime_pop' | 'crystal';

export const SCANNER_SOUND_PRESETS: Array<{
  id: ScannerSoundPreset;
  label: string;
  shortLabel: string;
}> = [
  { id: 'pos_crisp', label: '定番レジ（ピッ！）', shortLabel: 'ピッ！' },
  { id: 'chime_pop', label: 'チャイム（ピポッ♪）', shortLabel: 'ピポッ♪' },
  { id: 'crystal', label: 'ベル（ティリン♪）', shortLabel: 'ティリン♪' },
];

const SOUND_PRESET_KEY = 'pos.scanner.soundPreset';

let audioCtx: AudioContext | null = null;
let unlockedOnce = false;

export function getScannerSoundPreset(): ScannerSoundPreset {
  try {
    const saved =
      typeof localStorage !== 'undefined' ? localStorage.getItem(SOUND_PRESET_KEY) : null;
    if (saved === 'pos_crisp' || saved === 'chime_pop' || saved === 'crystal') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'pos_crisp';
}

export function setScannerSoundPreset(preset: ScannerSoundPreset): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SOUND_PRESET_KEY, preset);
    }
  } catch {
    // ignore
  }
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioContextCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioContextCtor) return null;
  if (!audioCtx) {
    audioCtx = new AudioContextCtor();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function unlockAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  // Play a silent 1-sample buffer once to reliably unlock iOS Safari audio output
  if (!unlockedOnce) {
    try {
      const buf = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
      unlockedOnce = true;
    } catch {
      // ignore
    }
  }
}

function playTone(
  ctx: AudioContext,
  opts: {
    type: OscillatorType;
    freqStart: number;
    freqEnd?: number;
    startOffset?: number;
    attack?: number;
    duration: number;
    peakGain: number;
  }
): void {
  const start = ctx.currentTime + (opts.startOffset ?? 0);
  const attack = opts.attack ?? 0.006;
  const end = start + opts.duration;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.freqStart, start);
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    osc.frequency.exponentialRampToValueAtTime(opts.freqEnd, end);
  }

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(opts.peakGain, start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(end + 0.01);
}

/**
 * Ultra-brief optical shutter tick played on the scanner the instant a barcode is detected
 * (before the host register sends back the confirmed SCAN_RESULT).
 */
export function playScanCapture(enabled = true): void {
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  playTone(ctx, {
    type: 'sine',
    freqStart: 1650,
    freqEnd: 2100,
    duration: 0.032,
    attack: 0.003,
    peakGain: 0.09,
  });
}

/**
 * Crisp, pleasant store POS scan confirmation sound.
 */
export function playBeepOk(enabled = true, presetOverride?: ScannerSoundPreset): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate(40);
    } catch {
      // ignore unsupported vibration
    }
  }
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const preset = presetOverride ?? getScannerSoundPreset();

  if (preset === 'chime_pop') {
    // Cheerful two-note ascending chime (C6 -> G6)
    playTone(ctx, {
      type: 'triangle',
      freqStart: 1046.5,
      startOffset: 0,
      duration: 0.11,
      attack: 0.006,
      peakGain: 0.24,
    });
    playTone(ctx, {
      type: 'sine',
      freqStart: 1567.98,
      startOffset: 0.065,
      duration: 0.19,
      attack: 0.006,
      peakGain: 0.24,
    });
    playTone(ctx, {
      type: 'sine',
      freqStart: 3135.96,
      startOffset: 0.065,
      duration: 0.14,
      attack: 0.006,
      peakGain: 0.05,
    });
    return;
  }

  if (preset === 'crystal') {
    // Bright bell-like sparkle (E6 -> B6 with soft overtone)
    playTone(ctx, {
      type: 'sine',
      freqStart: 1318.51,
      startOffset: 0,
      duration: 0.14,
      attack: 0.005,
      peakGain: 0.22,
    });
    playTone(ctx, {
      type: 'sine',
      freqStart: 1975.53,
      startOffset: 0.055,
      duration: 0.24,
      attack: 0.005,
      peakGain: 0.22,
    });
    playTone(ctx, {
      type: 'triangle',
      freqStart: 3951.07,
      startOffset: 0.055,
      duration: 0.16,
      attack: 0.005,
      peakGain: 0.05,
    });
    return;
  }

  // Default: 'pos_crisp' — authentic retail optical scanner "ピッ!" (E7 + harmonic sheen)
  playTone(ctx, {
    type: 'sine',
    freqStart: 2637.02,
    startOffset: 0,
    duration: 0.095,
    attack: 0.004,
    peakGain: 0.26,
  });
  playTone(ctx, {
    type: 'triangle',
    freqStart: 5274.04,
    startOffset: 0,
    duration: 0.065,
    attack: 0.004,
    peakGain: 0.045,
  });
}

/**
 * Distinct soft descending two-tone played when undoing/removing the last scanned item.
 */
export function playBeepUndo(enabled = true): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate([25, 30, 25]);
    } catch {
      // ignore
    }
  }
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  playTone(ctx, {
    type: 'triangle',
    freqStart: 987.77, // B5
    startOffset: 0,
    duration: 0.09,
    attack: 0.005,
    peakGain: 0.2,
  });
  playTone(ctx, {
    type: 'triangle',
    freqStart: 659.25, // E5
    startOffset: 0.075,
    duration: 0.14,
    attack: 0.005,
    peakGain: 0.2,
  });
}

/**
 * Clear, non-harsh double low alert tone for unregistered barcodes or stock shortage.
 */
export function playBeepError(enabled = true): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate([80, 60, 120]);
    } catch {
      // ignore
    }
  }
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  [
    { offset: 0, freq: 360 },
    { offset: 0.145, freq: 270 },
  ].forEach(({ offset, freq }) => {
    playTone(ctx, {
      type: 'triangle',
      freqStart: freq,
      startOffset: offset,
      duration: 0.12,
      attack: 0.008,
      peakGain: 0.24,
    });
    playTone(ctx, {
      type: 'sine',
      freqStart: freq * 0.5,
      startOffset: offset,
      duration: 0.12,
      attack: 0.008,
      peakGain: 0.12,
    });
  });
}

/**
 * Warm three-note checkout completion chime.
 */
export function playCashRegister(enabled = true): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate([35, 35, 70]);
    } catch {
      // ignore
    }
  }
  if (!enabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const notes = [880, 1174.66, 1760]; // A5 -> D6 -> A6 pleasant chime
  notes.forEach((freq, idx) => {
    playTone(ctx, {
      type: 'triangle',
      freqStart: freq,
      startOffset: idx * 0.07,
      duration: 0.34,
      attack: 0.01,
      peakGain: 0.22,
    });
    playTone(ctx, {
      type: 'sine',
      freqStart: freq * 2,
      startOffset: idx * 0.07,
      duration: 0.22,
      attack: 0.01,
      peakGain: 0.04,
    });
  });
}
