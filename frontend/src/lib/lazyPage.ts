const RELOADED_KEY = 'zeta-chunk-reload';
const never = () => new Promise<never>(() => undefined);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Loads a page's file, and does not give up on the first dropped request: two retries, then one reload
 * (a tab left open across a deploy asks for a file that no longer exists; the reload gets the new one).
 * Only after that does the page show an error.
 */
export async function loadPage<T>(load: () => Promise<T | undefined>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await wait(500 * attempt);
    try {
      const page = await load();
      // Nothing came back: UpdateWatcher took the failure over and is already reloading.
      return page ?? (await never());
    } catch (err) {
      last = err;
    }
  }
  if (Date.now() - Number(sessionStorage.getItem(RELOADED_KEY) ?? 0) > 60_000) {
    sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    window.location.reload();
    return never();
  }
  throw last;
}

/** The Flow Builder has its own file. The flows list calls this too, so the canvas is ready before it is opened. */
export const loadFlowBuilder = () => loadPage(() => import('../pages/FlowBuilderPage'));
