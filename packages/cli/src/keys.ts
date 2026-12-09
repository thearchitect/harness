// `harness keys`: what harness receives from this terminal, key by key — the bytes, the key's name
// as the window reads it, and what the policy does with it in the chat — the list of the keys it
// expects (`--list`), and a check of them one by one (`--check`: each asked for, what came told).
// The terminal is put in the window's modes (the kitty protocol, bracketed paste), so what arrives
// here is what arrives in a window on the same stack.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { isKeyRelease, ProcessTerminal } from "@earendil-works/pi-tui";
import { editingKeys } from "#client/input/editing.ts";
import { keymapOf, type Keymap, type KeyRow } from "#client/input/policy.ts";
import { keyLabel } from "#client/input/actions.ts";
import { layoutOf } from "#protocol/layout.ts";
import { decode } from "#protocol/documents/document.ts";
import { CLIENT_SETTINGS } from "#protocol/documents/kinds.ts";
import { readKey } from "#tui/key-read.ts";

/** The client's keymap: its own keys (`keys.<action>`) with the defaults, as the window takes them. */
function clientKeymap(home: string): Keymap {
  const path = layoutOf(home).clientSettings;
  let values: Record<string, unknown> = {};
  try {
    // read through its declaration: an earlier format as this one
    const decoded = decode(CLIENT_SETTINGS, JSON.parse(readFileSync(path, "utf8")) as unknown);
    if (decoded.ok) {
      values = decoded.value;
    } else {
      throw new Error(decoded.detail);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // no settings kept: the keys as they come
    } else {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return keymapOf(values);
}

/** Bytes as they read: control characters escaped. */
export function escapeBytes(data: string): string {
  return [...data]
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return char === "\x1b" ? "\\e" : code < 0x20 || code === 0x7f ? `\\x${code.toString(16).padStart(2, "0")}` : char;
    })
    .join("");
}

/** One key received: its bytes, its name, whether that is the place harness guessed for it, what the chat does with it. */
export type Received = { bytes: string; key: string | undefined; guessed: boolean; route: string };

/** What a key's bytes are to harness: the name the window reads, the chat's action, editing, or nothing of harness's. */
export function received(data: string, keymap: Keymap): Received {
  const chat = { kind: "chat", completing: false } as const;
  const read = readKey(data, keymap);
  const key = keymap.resolve(read, chat);
  const route = keymap.route(chat, key);
  const editing = key !== undefined && editingKeys().includes(key);
  const guessed = key !== undefined && key === read.guessed && key !== read.character && key !== read.place;
  return { bytes: escapeBytes(data), key, guessed, route: route.kind === "action" ? route.action : editing ? "editing" : "-" };
}

function listLine(row: KeyRow): string {
  return `${row.group.padEnd(8)} ${row.label.padEnd(24)} ${row.description}`;
}

export async function keysCommand(home: string, args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { list: { type: "boolean" }, check: { type: "boolean" }, json: { type: "boolean" }, wait: { type: "string" }, skip: { type: "string" }, out: { type: "string" } }, strict: true });
  const keymap = clientKeymap(home);
  if (values.list === true) {
    for (const row of keymap.keyList()) {
      process.stdout.write(`${values.json === true ? JSON.stringify(row) : listLine(row)}\n`);
    }
  } else if (values.check === true) {
    // keys the OS keeps for itself (a Mac's Ctrl+arrows) are not asked for
    const skip = new Set((values.skip ?? "").split(",").filter((key) => key !== ""));
    // the results to a file of their own as well: the terminal (stdout) stays the terminal, its modes on
    const out = values.out;
    if (out !== undefined) {
      writeFileSync(out, "");
    } else {
      // the terminal alone
    }
    const failed = await check(keymap, skip, values.json === true, Number(values.wait ?? CHECK_WAIT_MS / 1000) * 1000, out);
    process.exitCode = failed > 0 ? 1 : 0;
  } else {
    await monitor(keymap, values.json === true);
  }
}

/** How long `--check` waits for each key. */
const CHECK_WAIT_MS = 5000;

/** One key of the check: what was asked for, what came (undefined: nothing in time). */
export type Checked = { key: string; label: string; description: string; got: string | undefined; ok: boolean };

/** Every key the list names, once each, in its order (typing is no key), but those skipped. */
export function keysToCheck(keymap: Keymap, skip: ReadonlySet<string> = new Set()): { key: string; label: string; description: string }[] {
  const seen = new Set<string>(skip);
  return keymap
    .keyList()
    .flatMap((row) => row.keys.map((key) => ({ key, label: keyLabel(key), description: row.description })))
    .filter((entry) => entry.key !== "type" && !seen.has(entry.key) && seen.add(entry.key) !== undefined);
}

/** What a key's check says: ok, what came instead, or nothing. */
export function checked(expected: { key: string; label: string; description: string }, got: string | undefined): Checked {
  return { ...expected, got, ok: got === expected.key };
}

/**
 * Asks for every key in turn and tells what came; the failed ones are counted. A key not pressed
 * within `waitMs` counts as nothing arriving (a machine pressing them goes at its own pace).
 */
function check(keymap: Keymap, skip: ReadonlySet<string>, json: boolean, waitMs: number, out: string | undefined): Promise<number> {
  return new Promise((resolve) => {
    const terminal = new ProcessTerminal();
    // a result: on the terminal, and in `out` when given
    const say = (line: string): void => {
      process.stdout.write(`${line}\r\n`);
      if (out !== undefined) {
        appendFileSync(out, `${line}\n`);
      } else {
        // the terminal alone
      }
    };
    const queue = keysToCheck(keymap, skip);
    const results: Checked[] = [];
    let timer: NodeJS.Timeout | undefined;
    const next = (got: string | undefined): void => {
      const expected = queue[results.length];
      if (expected === undefined) {
        return; // done
      } else {
        clearTimeout(timer);
        const result = checked(expected, got);
        results.push(result);
        say(json ? JSON.stringify(result) : `${result.label.padEnd(22)} ${result.ok ? "ok" : got !== undefined ? `got ${got}` : `nothing (${waitMs / 1000} s)`}`);
        ask();
      }
    };
    const ask = (): void => {
      const expected = queue[results.length];
      if (expected === undefined) {
        terminal.stop();
        const failed = results.filter((result) => !result.ok).length;
        say(json ? JSON.stringify({ checked: results.length, failed }) : `${results.length} keys, ${failed} not as expected`);
        resolve(failed);
      } else {
        if (!json) {
          process.stdout.write(`Press: ${expected.label} — ${expected.description}\r\n`);
        } else {
          // the asked key is in its result line
        }
        timer = setTimeout(() => next(undefined), waitMs);
      }
    };
    terminal.start(
      (data) => {
        if (isKeyRelease(data)) {
          return; // a release acts never
        } else {
          next(received(data, keymap).key);
        }
      },
      () => undefined,
    );
    ask();
  });
}

/** Every key as it arrives, until Ctrl+C twice in a row. */
function monitor(keymap: Keymap, json: boolean): Promise<void> {
  return new Promise((resolve) => {
    const terminal = new ProcessTerminal();
    let interrupts = 0;
    const say = (line: string): void => void process.stdout.write(`${line}\r\n`);
    terminal.start(
      (data) => {
        if (isKeyRelease(data)) {
          return; // a release acts never: not a key of harness
        } else {
          const key = received(data, keymap);
          say(json ? JSON.stringify(key) : `${key.bytes.padEnd(20)} ${`${key.key ?? "?"}${key.guessed ? " (place guessed)" : ""}`.padEnd(20)} ${key.route}`);
          interrupts = key.key === "ctrl+c" ? interrupts + 1 : 0;
          if (interrupts === 2) {
            terminal.stop();
            resolve();
          } else {
            // more keys to come
          }
        }
      },
      () => undefined,
    );
    if (!json) {
      say(`kitty keyboard protocol: ${terminal.kittyProtocolActive ? "on" : "not (yet) confirmed"}; Ctrl+C twice ends`);
      say(`${"bytes".padEnd(20)} ${"key".padEnd(20)} what harness does in the chat`);
    } else {
      // lines of JSON alone
    }
  });
}
