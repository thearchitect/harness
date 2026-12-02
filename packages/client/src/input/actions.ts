// The workbench's actions and their keys, one registry for every UI: the TUI and the app turn a key
// into an action through the policy (policy.ts), test drivers act by id, the panel lists them all.
//
// A global action has one key (the client may set another: policy.ts Keymap) and answers to it with Ctrl and with Alt alike — wherever one of the
// two does not reach the client (a browser takes Ctrl+N, a Mac terminal prints Option+N), the other
// does; no other duplicates. The chat's own actions belong to the chat mode alone. Key names follow
// pi-tui (`ctrl+n`, `alt+pageDown`, `shift+tab`).

export type GlobalSpec = { key: string; description: string };

export const GLOBAL_ACTIONS = {
  "tabs.new": { key: "n", description: "New session" },
  "tabs.open": { key: "o", description: "Open a session" },
  "tabs.close": { key: "d", description: "Close the tab" },
  "tabs.next": { key: "down", description: "Next session" },
  "tabs.prev": { key: "up", description: "Previous session" },
  "items.next": { key: "shift+down", description: "Next task or subagent of the session" },
  "items.prev": { key: "shift+up", description: "Previous task or subagent of the session (back to it)" },
  "queue.edit": { key: "u", description: "The queued messages back into the field" },
  "resources.reload": { key: "r", description: "Reload what the session loaded (AGENTS.md, skills, settings…); during a run the instructions go to the model at once" },
  "strip.tabs": { key: "s", description: "The strip" },
  "terminal.toggle": { key: "/", description: "Terminal" },
  "panel.toggle": { key: "\\", description: "Panel" },
  "prompt.edit": { key: "g", description: "Write the message in an editor" },
  "model.select": { key: "l", description: "Choose the model" },
  "model.cycle": { key: "p", description: "Next model" },
  "tools.expand": { key: "e", description: "Expand tool output" },
  "transcript.search": { key: "f", description: "Search" },
  "app.quit": { key: "q", description: "Quit" },
  "clipboard.copy": { key: "c", description: "Clear the message" },
  "clipboard.paste": { key: "v", description: "Paste" },
} as const satisfies Record<string, GlobalSpec>;

/** The chat's own keys: sending, a new line, stopping the run, the thinking level. */
export const CHAT_ACTIONS = {
  "editor.submit": { keys: ["ctrl+enter", "alt+enter"], description: "Send" },
  "editor.newline": { keys: ["enter", "shift+enter"], description: "New line" },
  "run.abort": { keys: ["escape"], description: "Stop the run" },
  "thinking.cycle": { keys: ["shift+tab"], description: "Next thinking level" },
  "transcript.pageUp": { keys: ["pageUp"], description: "Transcript a page up" },
  "transcript.pageDown": { keys: ["pageDown"], description: "Transcript a page down" },
} as const;

export type GlobalActionId = keyof typeof GLOBAL_ACTIONS;
export type ChatActionId = keyof typeof CHAT_ACTIONS;
export type ActionId = GlobalActionId | ChatActionId | `tabs.goto.${number}`;

/** Ctrl/Alt+1…9: the tab of that number. */
export const TAB_GOTO = Array.from({ length: 9 }, (_, index) => ({ key: String(index + 1), action: `tabs.goto.${index + 1}` as ActionId }));

/** The keys of a global action: its key with Ctrl and with Alt. */
export function globalKeys(key: string): [string, string] {
  return [`ctrl+${key}`, `alt+${key}`];
}

/** How a key reads in hints: `Ctrl/Alt+N`, `Ctrl/Alt+Shift+PgUp`. */
export function hintOf(key: string): string {
  const names: Record<string, string> = { pageDown: "PgDn", pageUp: "PgUp", down: "↓", up: "↑", shift: "Shift" };
  return `Ctrl/Alt+${key.split("+").map((part) => names[part] ?? part.toUpperCase()).join("+")}`;
}

