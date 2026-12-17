import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { describe, it, vi, expect, afterEach } from 'vitest';
import { BarcodeScanner } from '../src/components/BarcodeScanner';
import { scanVideoFrame } from '../src/utils/barcode';
import { useScreenAwake } from '../src/hooks/useScreenAwake';

vi.mock('../src/utils/barcode', () => ({
  initBarcodeEngine: async () => 'native',
  scanVideoFrame: vi.fn(),
}));

describe('リーダーの待機と再開', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('切替中の読取結果を破棄し、同じカメラで再開して終了時に解放する', async () => {
    vi.useFakeTimers();
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }], getVideoTracks: () => [] }));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices: async () => [] } });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const root = createRoot(document.createElement('div'));
    const detected = vi.fn();
    const render = (paused: boolean) =>
      flushSync(() => root.render(createElement(BarcodeScanner, { paused, onDetected: detected })));
    let resolveFrame!: (code: string) => void;
    const scan = vi.mocked(scanVideoFrame);
    scan.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFrame = resolve;
        })
    );
    scan.mockResolvedValue('078751');
    try {
      render(false);
      await vi.advanceTimersByTimeAsync(220);
      expect(scan).toHaveBeenCalledTimes(1);
      render(true);
      resolveFrame('078751');
      await vi.advanceTimersByTimeAsync(2000);
      expect(detected).not.toHaveBeenCalled();
      expect(scan).toHaveBeenCalledTimes(1);
      render(false);
      await vi.advanceTimersByTimeAsync(450);
      expect(detected).toHaveBeenCalledWith('078751');
      render(true);
      render(false);
      await vi.advanceTimersByTimeAsync(450);
      expect(detected).toHaveBeenCalledTimes(1);
      // 支払い画面などで cooldownMs(1400ms) 以上一時停止した後は、次のお客様が同じ商品を最初に出しても即座に読み取れる
      render(true);
      await vi.advanceTimersByTimeAsync(1500);
      render(false);
      await vi.advanceTimersByTimeAsync(450);
      expect(detected).toHaveBeenCalledTimes(2);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('画面が再表示されたら失効した画面ロックを再取得し、終了時に解除する', async () => {
    const lock = { released: false, release: vi.fn(async () => {}), addEventListener: vi.fn() };
    const request = vi.fn(async () => lock);
    vi.stubGlobal('navigator', { wakeLock: { request } });
    const root = createRoot(document.createElement('div'));
    function Reader() {
      useScreenAwake(true);
      return null;
    }
    try {
      flushSync(() => root.render(createElement(Reader)));
      await Promise.resolve();
      expect(request).toHaveBeenCalledWith('screen');
      lock.released = true;
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      root.unmount();
    }
    expect(lock.release).toHaveBeenCalledTimes(1);
  });
});
