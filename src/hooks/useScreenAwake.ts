import { useEffect, useState } from 'react';

// The browser may release a screen lock when the tab loses visibility.
export function useScreenAwake(enabled: boolean) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!enabled || !navigator.wakeLock) return;
    let current: WakeLockSentinel | undefined;
    let stopped = false;
    let requesting = false;
    async function acquire() {
      if (document.hidden || requesting || (current && !current.released)) return;
      requesting = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (stopped || document.hidden) {
          await lock.release();
          return;
        }
        current = lock;
        setHeld(true);
        lock.addEventListener(
          'release',
          () => {
            if (current === lock && !stopped) setHeld(false);
          },
          { once: true }
        );
      } catch {
        // Power saving or browser policy may prevent the lock.
        if (!stopped) setHeld(false);
      } finally {
        requesting = false;
      }
    }
    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', acquire);
      void current?.release().catch(() => {});
      setHeld(false);
    };
  }, [enabled]);
  return held;
}
