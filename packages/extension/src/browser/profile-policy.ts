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
 * Preferences), and so is one just imported from the system's browser (its marker, IMPORTED_MARKER):
 * its data are kept, these preferences laid over them. Any other profile that exists keeps the
 * operator's choices, but for the few the policy cannot do without (`mandatory`): laid over every
 * profile of the browser at each launch, while Chrome is closed (enforce).
 */

import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { IMPORTED_MARKER } from "#protocol/browsers.ts";
import { writeAtomic } from "#store/atomic.ts";

export type ProfileKind = "persistent" | "session";

export type ProfilePolicy = {
  /** Chrome's tabs of the last session, restored when it opens. */
  restoreLastSession: boolean;
  /**
   * What of a page behind other tabs and windows stays as in front: `everything` (Playwright's
   * flags: timers, occluded windows, its renderer's priority) or its renderer's `priority` alone.
   */
  background: "everything" | "priority";
  /** The profile's `Default/Preferences` when it is made. */
  preferences: Record<string, unknown>;
  /** Preferences laid over every profile of the browser at each launch (Chrome closed). */
  mandatory: Record<string, unknown>;
  /**
   * Who keeps WebRTC from going past the proxy: `flag` — its launch flag, whenever it has a proxy
   * (a session's own: always the agents' way); `extension` — harness's extension, as the operator
   * chooses (the machine's browser), strict until it has loaded (`mandatory`).
   */
  webrtc: "flag" | "extension";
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
    // a model works in background tabs of the operator's window: their renderers keep their priority
    // (a busy machine starves a backgrounded one for minutes); timers and Memory Saver stay the
    // operator's economy
    background: "priority",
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
    // until harness's extension sets it as the operator chose: no WebRTC past the proxy
    mandatory: { webrtc: { ip_handling_policy: "disable_non_proxied_udp" } },
    webrtc: "extension",
    // chrome://discards and the other internal pages of a developer
    localState: { internal_only_uis_enabled: true },
    callerGone: "close-tabs",
    attachment: "chosen",
  },
  session: {
    restoreLastSession: false,
    background: "everything",
    preferences: {
      translate: { enabled: false },
      credentials_enable_service: false,
      performance_tuning: { high_efficiency_mode: { state: 0 }, battery_saver_mode: { state: 0 } },
    },
    mandatory: {},
    webrtc: "flag",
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
  /** The proxy it goes out through (the hub's gateway: proxy/gateway.ts). */
  proxy?: string;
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
    // after an end that was no close (a crash, a kill) Chrome would offer the tabs in a bubble and
    // open none: without the bubble it restores them as after any other
    ...(policy.restoreLastSession ? ["--restore-last-session", "--hide-crash-restore-bubble"] : []),
    ...(policy.background === "everything" ? ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows"] : []),
    "--disable-renderer-backgrounding",
    // through the proxy, everything: WebRTC's own UDP would go past it and tell the machine's address
    ...(place.proxy !== undefined ? [`--proxy-server=${place.proxy}`] : []),
    ...(place.proxy !== undefined && policy.webrtc === "flag" ? ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] : []),
    // harness's extension is loaded on the protocol's pipe (extension-link.ts)
    ...(policy.webrtc === "extension" ? ["--enable-unsafe-extension-debugging"] : []),
    // Linux without a display (a server, a container) has no sandbox Chrome can run in
    // ...nor a process inside a sandbox Chrome's cannot nest in (a Nix build, a container)
    ...(!place.sandbox || (headless && place.platform === "linux") ? ["--no-sandbox"] : []),
    // headless: no keychain of a session to ask (macOS would ask the operator for one); a desktop's
    // window size (Chrome's headless default is a small one, which sites take for a phone)
    ...(headless ? ["--headless=new", "--window-size=1280,720", "--password-store=basic", "--use-mock-keychain", ...(place.userAgent !== undefined ? [`--user-agent=${place.userAgent}`] : [])] : []),
  ];
}

/** `over` laid onto `under`: objects merged key by key, anything else of `over` wins. */
export function layOver(under: unknown, over: Record<string, unknown>): Record<string, unknown> {
  const base = typeof under === "object" && under !== null && !Array.isArray(under) ? (under as Record<string, unknown>) : {};
  return Object.fromEntries([
    ...Object.entries(base),
    ...Object.entries(over).map(([key, value]) => [key, typeof value === "object" && value !== null && !Array.isArray(value) ? layOver(base[key], value as Record<string, unknown>) : value]),
  ]);
}

/**
 * Lays the kind's mandatory preferences over every profile of the browser (Chrome closed: it would
 * write them over), each file written whole; a profile's other preferences are kept. How many.
 */
export function enforce(kind: ProfileKind, dir: string): number {
  const mandatory = PROFILE_POLICY[kind].mandatory;
  if (Object.keys(mandatory).length === 0 || !existsSync(dir)) {
    return 0;
  } else {
    const profiles = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "Preferences")));
    for (const profile of profiles) {
      const path = join(dir, profile.name, "Preferences");
      writeAtomic(path, JSON.stringify(layOver(chromeJson(path), mandatory)));
    }
    return profiles.length;
  }
}

/** A JSON file of Chrome's, or nothing when it is not there. */
function chromeJson(path: string): unknown {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as unknown) : {};
}

/**
 * Makes a profile's directory, seeded by its kind's policy, or lays the policy over one just imported
 * (every profile of it); any other that exists stays as it is. What was done.
 */
export function seed(kind: ProfileKind, dir: string): "made" | "imported" | undefined {
  const policy = PROFILE_POLICY[kind];
  if (!existsSync(dir)) {
    // Chrome's files, written whole before Chrome ever reads them
    writeAtomic(join(dir, "Default", "Preferences"), JSON.stringify(layOver(policy.preferences, policy.mandatory)));
    if (Object.keys(policy.localState).length > 0) {
      writeAtomic(join(dir, "Local State"), JSON.stringify(policy.localState));
    } else {
      // nothing of the browser's own to start with
    }
    return "made";
  } else if (existsSync(join(dir, IMPORTED_MARKER))) {
    const profiles = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, "Preferences")));
    for (const profile of profiles) {
      const path = join(dir, profile.name, "Preferences");
      writeAtomic(path, JSON.stringify(layOver(chromeJson(path), policy.preferences)));
    }
    writeAtomic(join(dir, "Local State"), JSON.stringify(layOver(chromeJson(join(dir, "Local State")), policy.localState)));
    rmSync(join(dir, IMPORTED_MARKER));
    return "imported";
  } else {
    return undefined;
  }
}
