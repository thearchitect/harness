// The workbench's actions and their keys, one registry for every UI: the TUI and the app turn a key
// into an action through the policy (policy.ts), test drivers act by id, the help and the panel list
// them all, by group.
//
// A global action has one key (the client may set another: policy.ts Keymap) and answers to it with Ctrl and with Alt alike — wherever one of the
// two does not reach the client (a browser takes Ctrl+N, a Mac terminal prints Option+N), the other
// does; no other duplicates. Hints and the help name the Ctrl one alone and say once that Alt works
// as Ctrl. The chat's own actions belong to the chat mode alone. Key names follow pi-tui (`ctrl+n`,
// `alt+pageDown`, `shift+tab`).

export type GlobalSpec = { key: string; description: string };

export const GLOBAL_ACTIONS = {
  "tabs.new": { key: "n", description: "New session" },
  "tabs.open": { key: "o", description: "Open a session of this hub" },
  "tabs.close": { key: "d", description: "Close what is shown: the tab (its agent keeps running), or stop the task shown (again: kill it)" },
  "tabs.next": { key: "down", description: "Next session" },
  "tabs.prev": { key: "up", description: "Previous session" },
  "tabs.moveDown": { key: "shift+down", description: "Move the session down among its hub's" },
  "tabs.moveUp": { key: "shift+up", description: "Move the session up among its hub's" },
  "items.next": { key: "pageDown", description: "Next task or subagent of the session" },
  "items.prev": { key: "pageUp", description: "Previous task or subagent of the session (back to it)" },
  "hubs.next": { key: "shift+pageDown", description: "Next hub (its last session)" },
  "hubs.prev": { key: "shift+pageUp", description: "Previous hub (its last session)" },
  "model.select": { key: "l", description: "Choose the model" },
  "resources.reload": { key: "r", description: "Reload what the session loaded (AGENTS.md, skills, settings…); a change reloads by itself" },
  "queue.edit": { key: "u", description: "The queued messages back into the field" },
  "tools.expand": { key: "e", description: "Expand tool output" },
  "transcript.search": { key: "f", description: "Search" },
  "prompt.edit": { key: "g", description: "Write the message in an editor" },
  "terminal.toggle": { key: "/", description: "Terminal" },
  "panel.toggle": { key: "\\", description: "Panel" },
  "clipboard.paste": { key: "v", description: "Paste (text or a picture)" },
  "help.open": { key: "h", description: "Help: keys, commands, documents" },
  "app.quit": { key: "q", description: "Quit" },
} as const satisfies Record<string, GlobalSpec>;

/** The chat's own keys: sending, a new line, stopping the run, the thinking level, the transcript. */
export const CHAT_ACTIONS = {
  "editor.submit": { keys: ["ctrl+enter", "alt+enter"], description: "Send" },
  "editor.newline": { keys: ["enter"], description: "New line" },
  "run.abort": { keys: ["escape"], description: "Stop the run; close what is open (one level)" },
  "thinking.cycle": { keys: ["shift+tab"], description: "Next thinking level" },
  "transcript.pageUp": { keys: ["pageUp"], description: "Transcript a page up" },
  "transcript.pageDown": { keys: ["pageDown"], description: "Transcript a page down" },
  "transcript.top": { keys: ["ctrl+home", "alt+home"], description: "Transcript to its beginning" },
  "transcript.bottom": { keys: ["ctrl+end", "alt+end"], description: "Transcript to its end (following it again)" },
} as const;

/** Editing a field, the chat's and every single-line one (editing.ts installs them): as the help lists them. */
export const EDITING_HELP: { keys: string[]; description: string }[] = [
  { keys: ["left", "right", "up", "down"], description: "Cursor" },
  { keys: ["home", "end"], description: "Line start / end" },
  { keys: ["ctrl+left", "ctrl+right"], description: "A word left / right" },
  { keys: ["backspace", "delete"], description: "Delete a character" },
  { keys: ["ctrl+backspace", "ctrl+delete"], description: "Delete a word" },
  { keys: ["ctrl+z"], description: "Undo" },
];

/** A list in the editor's place (models, sessions, the tree, settings, logins, help): its keys. */
export const LIST_KEYS: { keys: string[]; description: string }[] = [
  { keys: ["type"], description: "Filter" },
  { keys: ["up", "down", "pageUp", "pageDown"], description: "Select a row" },
  { keys: ["enter"], description: "Choose" },
  { keys: ["escape"], description: "Cancel" },
  { keys: ["tab"], description: "Favorites / All (models)" },
  { keys: ["left", "right"], description: "Thinking level (models)" },
  { keys: ["space"], description: "Favorite (models)" },
  { keys: ["ctrl+space"], description: "The model new sessions start with (models)" },
];

export type GlobalActionId = keyof typeof GLOBAL_ACTIONS;
export type ChatActionId = keyof typeof CHAT_ACTIONS;
export type ActionId = GlobalActionId | ChatActionId;

/** The groups the help and the panel list keys in. */
export type KeyGroup = "global" | "chat" | "commands" | "editing" | "lists";

/** The keys of a global action: its key with Ctrl and with Alt. */
export function globalKeys(key: string): [string, string] {
  return [`ctrl+${key}`, `alt+${key}`];
}

const KEY_NAMES: Record<string, string> = {
  pageDown: "PgDn",
  pageUp: "PgUp",
  down: "↓",
  up: "↑",
  left: "←",
  right: "→",
  shift: "Shift",
  ctrl: "Ctrl",
  alt: "Alt",
  home: "Home",
  end: "End",
  space: "Space",
  enter: "Enter",
  escape: "Esc",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  type: "type",
};

/** How a key reads: `Ctrl+N`, `Shift+Tab`, `PgUp`, `Ctrl+Shift+↓`. */
export function keyLabel(key: string): string {
  return key
    .split("+")
    .map((part) => KEY_NAMES[part] ?? part.toUpperCase())
    .join("+");
}

/** How a global key reads in hints and the help: the Ctrl one (`Ctrl+N`); Alt works alike. */
export function hintOf(key: string): string {
  return keyLabel(`ctrl+${key}`);
}
