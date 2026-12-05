// How long a thread was held: a timer due every STALL_CHECK_MS fires late by as much as the thread
// was busy; a delay over STALL_LOG_MS is told (`onStall`), so a log says what holds a thread back —
// the window's (drawing, input) and the hub's (its clients and agents) each watch their own.

/** How often the thread is looked at. */
const STALL_CHECK_MS = 100;
/** A delay worth telling. */
export const STALL_LOG_MS = 100;

/** Watches this thread until the returned stop; `onStall` gets each delay worth telling. */
export function watchStalls(onStall: (ms: number) => void): () => void {
  let due = Date.now() + STALL_CHECK_MS;
  const timer = setInterval(() => {
    const now = Date.now();
    const late = now - due;
    due = now + STALL_CHECK_MS;
    if (late > STALL_LOG_MS) {
      onStall(late);
    } else {
      // on time
    }
  }, STALL_CHECK_MS);
  // a process ends without it (Node); a browser has no unref
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}
