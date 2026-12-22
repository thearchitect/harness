// Completion in the chat's field, one model for every client: where its prefix begins, what it
// offers, what a choice puts in, whether Enter on it sends. `/commands` on the first line (pi's
// matching: fuzzy, a skill by its bare name too), `@files` anywhere, a path by Tab; the files come
// from the session's hub (harness_complete runs in its agent, in its directory) whatever machine the
// client is on. The TUI hands it to pi-tui's editor as its provider; the app's field runs it itself.

import { fuzzyFilter } from "../fuzzy.ts";

export type CompletionItem = { value: string; label: string; description?: string };

/** What a field offers now: its items, the text before the cursor they complete, their block's name. */
export type Suggestions = { prefix: string; kind: "commands" | "arguments" | "files"; items: CompletionItem[] };

export type CompletionSource = {
  commands(): Promise<{ name: string; description?: string }[]>;
  /** What a command of the client's own takes (`/panel <row>`); none for the others. */
  arguments(command: string): CompletionItem[];
  /** Paths on the session's machine starting with `prefix` (a directory ends with `/`). */
  files(prefix: string): Promise<string[]>;
};

/** A field's text and cursor as pi-tui's editor holds them. */
export type FieldState = { lines: string[]; line: number; col: number };

const MENTION = /(?:^|\s)@(\S*)$/;
/** A command's first argument being typed, on the first line. */
const ARGUMENT = /^\s*\/(\S+) (\S*)$/;

/** Typing opens completion here: `/` starting the first line, a command's first argument, an `@` starting a word. */
export function opens(field: FieldState): boolean {
  const before = (field.lines[field.line] ?? "").slice(0, field.col);
  return MENTION.test(before) || (field.line === 0 && (/^\s*\/\S*$/.test(before) || ARGUMENT.test(before)));
}

/** The command name being typed: `/` starting the first line, no space yet. */
export function inCommandName(field: FieldState): boolean {
  return field.line === 0 && /^\s*\/\S*$/.test((field.lines[0] ?? "").slice(0, field.col));
}

/** What to offer at the cursor; `force` (Tab): the path being typed too. Undefined: nothing. */
export async function suggest(field: FieldState, source: CompletionSource, force: boolean): Promise<Suggestions | undefined> {
  const before = (field.lines[field.line] ?? "").slice(0, field.col);
  const mention = MENTION.exec(before);
  const argument = field.line === 0 ? ARGUMENT.exec(before) : null;
  const taken = argument !== null ? source.arguments(argument[1] ?? "") : [];
  if (mention !== null) {
    const typed = mention[1] ?? "";
    const found = await source.files(typed);
    return found.length > 0 ? { prefix: `@${typed}`, kind: "files", items: found.map((path) => ({ value: `@${path}`, label: path })) } : undefined;
  } else if (!force && inCommandName(field)) {
    const text = before.trimStart();
    const typed = text.slice(1);
    const commands = (await source.commands()).map((command) => ({ name: command.name, description: command.description }));
    const bare = fuzzyFilter(commands, typed, (command) => (command.name.startsWith("skill:") ? command.name.slice("skill:".length) : command.name));
    const full = fuzzyFilter(
      commands.filter((command) => command.name.startsWith("skill:") && !bare.includes(command)),
      typed,
      (command) => command.name,
    );
    const items = [...bare, ...full].map((command) => ({ value: command.name, label: command.name, ...(command.description !== undefined && command.description !== "" ? { description: command.description } : {}) }));
    return items.length > 0 ? { prefix: text, kind: "commands", items } : undefined;
  } else if (argument !== null && taken.length > 0) {
    const typed = argument[2] ?? "";
    const items = fuzzyFilter(taken, typed, (item) => item.value);
    return items.length > 0 ? { prefix: typed, kind: "arguments", items } : undefined;
  } else if (force) {
    const word = /(\S*)$/.exec(before)?.[1] ?? "";
    const found = await source.files(word);
    return found.length > 0 ? { prefix: word, kind: "files", items: found.map((path) => ({ value: path, label: path })) } : undefined;
  } else {
    return undefined; // nothing completes here
  }
}

/** The field with a choice put in for `prefix`: a command and a space, a file and a space, a directory open for its entries. */
export function apply(field: FieldState, item: CompletionItem, prefix: string): FieldState {
  const line = field.lines[field.line] ?? "";
  const start = field.col - prefix.length;
  const before = line.slice(0, start);
  const after = line.slice(field.col);
  const command = prefix.startsWith("/") && before.trim() === "" && !prefix.slice(1).includes("/");
  const inserted = command ? `/${item.value} ` : item.value.endsWith("/") ? item.value : `${item.value} `;
  const lines = [...field.lines];
  lines[field.line] = `${before}${inserted}${after}`;
  return { lines, line: field.line, col: before.length + inserted.length };
}

/** Enter on a command name's completion puts it in and sends it (pi's rule); elsewhere Enter only puts the choice in. */
export function submitsOnEnter(field: FieldState, prefix: string): boolean {
  return prefix.startsWith("/") && inCommandName(field);
}
