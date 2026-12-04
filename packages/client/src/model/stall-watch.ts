// How long the window's thread was held: a timer due every STALL_CHECK_MS fires late by as much as
// the thread was busy; a delay over STALL_LOG_MS is logged (`loop_stall`) with what the window was
// doing then, so the log says what holds drawing and timers back.

import type { Logger } from "#protocol/log.ts";

/** How often the thread is looked at. */
const STALL_CHECK_MS = 100;
/** A delay worth a line in the log. */
export const STALL_LOG_MS = 100;

/** Watches the thread until the returned stop; `doing` says what was going on when a stall is logged. */
export function watchStalls(log: Logger, doing: () => Record<string, unknown>): () => void {
  let due = Date.now() + STALL_CHECK_MS;
  const timer = setInterval(() => {
    const now = Date.now();
    const late = now - due;
    due = now + STALL_CHECK_MS;
    if (late > STALL_LOG_MS) {
      log.warn("loop_stall", { ms: late, ...doing() });
    } else {
      // on time
    }
  }, STALL_CHECK_MS);
  // a window's process ends without it (Node); a browser has no unref
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
