// How a test waits: for a condition or an event, never for time (AGENTS.md, the testing skill,
// docs/extending/testkit.md). `until` looks at a condition on what the test observes (a model's
// state, a file, a process, a page) until it holds. It has no deadline: a wait that will never be
// met is a hang, and the watchdog (watchdog.ts) fails it when the system under test falls silent,
// with what was awaited, where, and what each part did last.

import { watchdog } from "./watchdog.ts";

/** How often a condition outside the test's process is looked at again. */
const LOOK_AGAIN_MS = 10;

/** Resolves once `condition` holds (it may be async: a page's state); fails only by the watchdog. */
export function until(condition: () => boolean | Promise<boolean>, what: string): Promise<void> {
  let over = false;
  const look = async (): Promise<void> => {
    while (!over && !(await condition())) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
    }
  };
  return watchdog.wait(look(), what).finally(() => {
    over = true; // met, failed or failed by the watchdog: the condition is not looked at again
  });
}

/** Resolves with the value once `read` gives one (not undefined). */
export async function untilValue<T>(read: () => T | undefined | Promise<T | undefined>, what: string): Promise<T> {
  let value: T | undefined;
  await until(async () => {
    value = await read();
    return value !== undefined;
  }, what);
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
