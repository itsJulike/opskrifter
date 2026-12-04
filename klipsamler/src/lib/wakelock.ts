/**
 * Holder skærmen tændt under eksport (Screen Wake Lock API – Safari 16.4+, Chrome, Edge).
 * På iPhone stopper Safari JavaScript, når skærmen låser eller man skifter app,
 * og så går eksporten i stå. Findes API'et ikke, sker der bare ingenting.
 */
type Sentinel = { release: () => Promise<void> };
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<Sentinel> } };

export async function keepScreenOn(): Promise<{ reacquire: () => Promise<void>; release: () => void }> {
  const nav = navigator as WakeLockNavigator;
  let sentinel: Sentinel | null = null;
  let active = true;
  const acquire = async () => {
    if (!active || !nav.wakeLock || document.hidden) return;
    try {
      sentinel = await nav.wakeLock.request('screen');
    } catch {
      sentinel = null; // fx ikke tilladt eller lavt batteri
    }
  };
  await acquire();
  return {
    // Låsen slippes automatisk, når siden skjules – hent den igen, når man kommer tilbage.
    reacquire: acquire,
    release: () => {
      active = false;
      void sentinel?.release().catch(() => undefined);
      sentinel = null;
    },
  };
}
