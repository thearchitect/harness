/**
 * harness - the one policy of the browsers harness runs (docs/operations/browser.md): what each kind
 * of profile is launched with, what a new one starts with, how the models attach to it. Every other
 * module of the browser reads this table; none decides on its own.
 *
 * - `persistent`: a browser of the machine (`default`, the ones the operator made), shared with the
 *   operator, in a window where there is a display. A daily browser: Chrome's own behavior (memory
 *   saver, energy saver, backgrounded windows), the system's keychain in a window, the tabs restored
 *   when it opens.
 * - `session`: a session's own profile, headless until shown; a work browser of one session: no
 *   saving of memory or energy that would slow a model down.
 *
 * Both: launched by harness itself (chrome.ts) on the protocol's pipe — no debugging port; through
 * the spawner on macOS, so that the browser answers to the privacy checks itself; with the sandbox
 * but where Chrome cannot have it (Linux without a display: a server, a container); without the
 * marks of automation (Patchright's own flags); Patchright attached to the tabs the policy says
 * (`attachment`: relay.ts, attach.ts), every other tab treated by Chrome as in any Chrome.
 *
 * A new profile's directory is seeded with preferences Chrome does not protect (no MAC in Secure
 * Preferences): a profile that exists is never touched; the operator changes them as in any Chrome.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "#store/atomic.ts";

export type ProfileKind = "persistent" | "session";

export type ProfilePolicy = {
  /** Chrome's tabs of the last session, restored when it opens. */
  restoreLastSession: boolean;
  /** Playwright's flags that keep a page working at full speed behind other windows. */
  keepBackgroundWorking: boolean;
  /** The profile's `Default/Preferences` when it is made. */
  preferences: Record<string, unknown>;
  /** The browser's `Local State` when the profile is made. */
  localState: Record<string, unknown>;
  /** What becomes of a model's tabs when its session ends. */
  callerGone: "close-tabs" | "close-browser";
  /**
   * Which tabs Patchright is attached to (relay.ts): `chosen` — those a model works in (its own, the
   * popups of its tabs; an operator's tab for the call that names it); `all` — every tab.
   */
  attachment: "chosen" | "all";
};

export const PROFILE_POLICY: Record<ProfileKind, ProfilePolicy> = {
  persistent: {
    restoreLastSession: true,
    keepBackgroundWorking: false,
    preferences: {
      // links reach it through harness's own system browser (`harness browser default`): Chrome does
      // not ask to be the default
      browser: { theme: { color_scheme2: 2 }, show_forward_button: true, check_default_browser: false },
      vertical_tabs: { enabled: true },
      bookmark_bar: { show_on_all_tabs: true },
      translate: { enabled: false },
      credentials_enable_service: false,
      // Memory Saver at its most: a model's tab it discarded is opened again at its next call
      // Energy Saver on battery
      performance_tuning: { high_efficiency_mode: { state: 2, aggressiveness: 2 }, battery_saver_mode: { state: 2 } },
    },
    // chrome://discards and the other internal pages of a developer
    localState: { internal_only_uis_enabled: true },
    callerGone: "close-tabs",
    attachment: "chosen",
  },
  session: {
    restoreLastSession: false,
    keepBackgroundWorking: true,
    preferences: {
      translate: { enabled: false },
      credentials_enable_service: false,
      performance_tuning: { high_efficiency_mode: { state: 0 }, battery_saver_mode: { state: 0 } },
    },
    localState: {},
    callerGone: "close-browser",
    attachment: "all",
  },
};

export type LaunchPlace = {
  /** The profile's directory. */
  dir: string;
  /** In a window (else headless). */
  window: boolean;
  platform: NodeJS.Platform;
  /** Whether Chrome can have its sandbox here: not inside a sandbox it cannot nest in (host.ts SANDBOX_ENV). */
  sandbox: boolean;
  /** The regular browser's user agent, for a headless one (sites treat HeadlessChrome as a bot). */
  userAgent?: string;
};

/** The flags Chrome is launched with: the protocol's pipe and the profile, then the kind's policy. */
export function launchArgs(kind: ProfileKind, place: LaunchPlace): string[] {
  const policy = PROFILE_POLICY[kind];
  const headless = !place.window;
  return [
    "--remote-debugging-pipe",
    `--user-data-dir=${place.dir}`,
    // no marks of automation (Patchright's own launch: no --enable-automation, no webdriver)
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-search-engine-choice-screen",
    ...(policy.restoreLastSession ? ["--restore-last-session"] : []),
    ...(policy.keepBackgroundWorking ? ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] : []),
    // Linux without a display (a server, a container) has no sandbox Chrome can run in
    // ...nor a process inside a sandbox Chrome's cannot nest in (a Nix build, a container)
    ...(!place.sandbox || (headless && place.platform === "linux") ? ["--no-sandbox"] : []),
    // headless: no keychain of a session to ask (macOS would ask the operator for one); a desktop's
    // window size (Chrome's headless default is a small one, which sites take for a phone)
    ...(headless ? ["--headless=new", "--window-size=1280,720", "--password-store=basic", "--use-mock-keychain", ...(place.userAgent !== undefined ? [`--user-agent=${place.userAgent}`] : [])] : []),
  ];
}

/** Makes a profile's directory, seeded by its kind's policy; one that exists stays as it is. Whether it was made. */
export function seed(kind: ProfileKind, dir: string): boolean {
  if (existsSync(dir)) {
    return false;
  } else {
    const policy = PROFILE_POLICY[kind];
    // Chrome's files, written whole before Chrome ever reads them
    writeAtomic(join(dir, "Default", "Preferences"), JSON.stringify(policy.preferences));
    if (Object.keys(policy.localState).length > 0) {
      writeAtomic(join(dir, "Local State"), JSON.stringify(policy.localState));
    } else {
      // nothing of the browser's own to start with
    }
    return true;
  }
}
