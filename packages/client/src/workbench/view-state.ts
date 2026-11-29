// The state of a window: per tab what depends on its screen (where the transcript was scrolled,
// expanded tool output, the item shown, the terminal shown), the active tab and the hub chosen in
// the strip. It belongs to the client: each UI keeps it in its own store (the TUI a file under a
// lock, the web localStorage, the phones a file). The tabs and their drafts are the hub's
// (its workspace).

/** Where a tab's transcript is: following its end, or a transcript entry's line at the top. */
export type ScrollAnchor = "follow" | { key: string; offset: number };

export type TabView = {
  scroll: ScrollAnchor;
  /** Tool output expanded (Ctrl+E). */
  expanded: boolean;
  /** Blocks opened one by one (by item key): a search's match left with Enter. */
  open?: string[];
  /** The item the main area shows: the session itself, a task, a subagent. */
  selected: string;
  /** The session's terminal shown over the main area (Ctrl/Alt+/). */
  terminal?: boolean;
};

export type WindowState = {
  version: 2;
  /** By `hub/sessionId`. */
  tabs: Record<string, TabView>;
  active?: { hub: string; sessionId: string };
  hub?: string;
  /** What the intro showed last in each session (`hub/sessionId`: its fingerprint), the latest last. */
  intro?: Record<string, string>;
};

/** The sessions whose intro is kept: the latest ones. */
export const INTRO_KEPT = 1000;

/** The latest `INTRO_KEPT` of the intros shown (in the order they were shown). */
export function latestIntros(intro: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(intro).slice(-INTRO_KEPT));
}

/** Where a UI keeps its window's state. */
export type ViewStateStore = {
  load(): Promise<WindowState | undefined>;
  save(state: WindowState): Promise<void>;
};

export const DEFAULT_VIEW: TabView = { scroll: "follow", expanded: false, selected: "session" };

/** The state as read: a stored value of another shape counts as none. */
export function windowState(value: unknown): WindowState | undefined {
  const state = value as Partial<WindowState> | null | undefined;
  if (typeof state !== "object" || state === null || state.version !== 2 || typeof state.tabs !== "object" || state.tabs === null) {
    return undefined;
  } else {
    return state as WindowState;
  }
}

/**
 * Two windows' states in one store: the tabs and the intros merged by key (each window's own win),
 * the active tab and the hub of the window that saved last.
 */
export function mergeWindowStates(stored: WindowState | undefined, mine: WindowState): WindowState {
  const intro = { ...(stored?.intro ?? {}) };
  for (const [key, fingerprint] of Object.entries(mine.intro ?? {})) {
    // shown again: among the latest
    delete intro[key];
    intro[key] = fingerprint;
  }
  return { ...mine, tabs: { ...(stored?.tabs ?? {}), ...mine.tabs }, intro: latestIntros(intro) };
}
