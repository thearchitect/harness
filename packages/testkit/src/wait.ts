// How a test waits: for a condition, never for a duration (docs/extending/testkit.md, the testing
// skill). `until` checks a condition on what the test observes (a model's state, a file, a process,
// a page) until it holds, and fails with what it waited for when it does not within its guard — a
// guard against hanging, never the expected path. The few waits for time itself (a filesystem's
// timestamp resolution) are named in tests/no-sleeps.test.ts with why.

/** How often a condition outside the test's process is looked at again. */
const LOOK_AGAIN_MS = 10;

/**
 * The guard against hanging: reaching it is a failure. Long, for a machine under load (a build
 * running every test at once, agents starting slowly): a guard never decides a test's outcome on a
 * machine that only runs slower. A wait may ask for a longer one, never a shorter.
 */
export const UNTIL_GUARD_MS = 120_000;

export class WaitFailed extends Error {}

/**
 * Resolves once `condition` holds; rejects with `what` after `guardMs`. The condition may be async
 * (a page's state); it is looked at again every few milliseconds, so it holds on facts, not on time.
 */
export async function until(condition: () => boolean | Promise<boolean>, what: string, guardMs = UNTIL_GUARD_MS): Promise<void> {
  const guard = Math.max(guardMs, UNTIL_GUARD_MS);
  const deadline = Date.now() + guard;
  for (;;) {
    if (await condition()) {
      return;
    } else if (Date.now() > deadline) {
      throw new WaitFailed(`waited ${guard / 1000} s for: ${what}`);
    } else {
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
    }
  }
}

/** Resolves with the value once `read` gives one (not undefined); rejects with `what` after `guardMs`. */
export async function untilValue<T>(read: () => T | undefined | Promise<T | undefined>, what: string, guardMs = UNTIL_GUARD_MS): Promise<T> {
  let value: T | undefined;
  await until(
    async () => {
      value = await read();
      return value !== undefined;
    },
    what,
    guardMs,
  );
  return value as T;
}

/** Whether a process is gone (its pid answers no signal). */
export function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
