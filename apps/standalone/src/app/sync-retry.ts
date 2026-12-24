/** The waits before the first retries of a failed sync, in milliseconds. */
const RETRY_MS = [2000, 4000, 8000, 16000, 32000] as const;
/** The wait before every later retry. */
const RETRY_CAP_MS = 60_000;

/**
 * How long to wait before retrying after `attempt` failed runs in a row (1
 * after the first): 2 s, 4 s, 8 s, 16 s, 32 s, then 60 s for every later one.
 */
export function nextSyncRetryMs(attempt: number): number {
  return RETRY_MS[attempt - 1] ?? RETRY_CAP_MS;
}

/**
 * One timer per independent queue on a pairing. Going offline cancels the
 * timer but preserves the failure count. Only a successful pass resets it.
 */
export function createSyncRetry() {
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    cancel,
    due: () => failures > 0 && timer === null,
    succeed() {
      cancel();
      failures = 0;
    },
    fail(online: boolean, run: () => void) {
      cancel();
      failures += 1;
      if (online) {
        timer = setTimeout(() => {
          timer = null;
          run();
        }, nextSyncRetryMs(failures));
      }
    },
  };
}
