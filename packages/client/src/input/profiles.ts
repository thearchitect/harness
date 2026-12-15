// Where harness runs and which keys do not reach it there: taken by the host (a browser's tab keys)
// or never sent (a terminal without the kitty protocol cannot tell Ctrl+Enter from Enter; a Mac
// terminal prints Option+letter as a character). The policy's test checks that every action has a
// key that arrives in every one of them, or is reached otherwise (`elsewhere`, with why).

export type Profile = {
  name: string;
  /** Keys that do not arrive (exact names). */
  lost: (key: string) => boolean;
  /** Actions no key of which arrives here, reached otherwise: why. */
  elsewhere: Record<string, string>;
};

const isAlt = (key: string): boolean => key.startsWith("alt+");

export const PROFILES: Profile[] = [
  {
    name: "TUI with the kitty protocol (Ghostty, kitty, WezTerm, foot)",
    lost: () => false,
    elsewhere: {},
  },
  {
    name: "TUI without it (tmux, xterm, Windows Terminal)",
    // Ctrl+Enter is Enter's byte; Ctrl+/ comes as 0x1f, which harness reads as Ctrl+/ (Ctrl+- is no key of harness);
    // Ctrl+Backspace is Ctrl+H's byte (0x08): the help opens, Alt+Backspace deletes the word;
    // Ctrl+Home/End come as legacy sequences most of them send
    lost: (key) => key === "ctrl+enter" || key === "ctrl+backspace",
    elsewhere: {},
  },
  {
    name: "TUI in macOS Terminal.app (Option prints characters)",
    // and macOS's own Ctrl+arrows (Mission Control, Spaces)
    lost: (key) => isAlt(key) || key === "ctrl+enter" || /^ctrl\+(shift\+)?(up|down|left|right)$/.test(key),
    elsewhere: {
      "editor.submit": "Option as Meta in Terminal's settings (Profiles → Keyboard)",
      "tabs.next": "a click on the session in the strip",
      "tabs.prev": "a click on the session in the strip",
      "tabs.moveDown": "dragging the session in the strip",
      "tabs.moveUp": "dragging the session in the strip",
    },
  },
  {
    name: "TUI in Ghostty on Linux (its defaults)",
    // its tab keys: Ctrl+PgUp/PgDn, Ctrl+Shift+PgUp/PgDn and Ctrl+Shift+↑/↓ (Alt ones arrive)
    lost: (key) => /^ctrl\+(shift\+)?(pageUp|pageDown)$/.test(key) || /^ctrl\+shift\+(up|down)$/.test(key),
    elsewhere: {},
  },
  {
    name: "TUI in Ghostty on macOS (its defaults)",
    // Option+←/→ come as Alt+B/F (Ghostty's `alt+arrow_*=esc:*`; unbound, they are Alt+←/→), macOS's
    // Ctrl+arrows are Mission Control's and Spaces'
    lost: (key) => /^alt\+(left|right)$/.test(key) || /^ctrl\+(shift\+)?(up|down|left|right)$/.test(key),
    elsewhere: {},
  },
  {
    name: "a browser tab",
    // the browser's own: new window/tab, tab switching and moving, the page's source, the home page
    // (Alt+Home) and the end of the history (its Ctrl+D, a bookmark, gives way to the page)
    lost: (key) => ["ctrl+n", "ctrl+t", "ctrl+u", "ctrl+pageUp", "ctrl+pageDown", "ctrl+shift+pageUp", "ctrl+shift+pageDown", "alt+home", "alt+end"].includes(key),
    elsewhere: {},
  },
  {
    name: "the app's window (harness app)",
    lost: (key) => ["ctrl+n", "ctrl+t"].includes(key),
    elsewhere: {},
  },
  {
    name: "a phone with a keyboard",
    lost: () => false,
    elsewhere: {},
  },
];
