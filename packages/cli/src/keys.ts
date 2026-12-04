// `harness keys`: what harness receives from this terminal, key by key — the bytes, the key's name
// as the window reads it, and what the policy does with it in the chat — and the list of the keys
// it expects (`--list`). The terminal is put in the window's modes (the kitty protocol, bracketed
// paste), so what arrives here is what arrives in a window on the same stack.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { isKeyRelease, parseKey, ProcessTerminal } from "@earendil-works/pi-tui";
import { editingKeys } from "#client/input/editing.ts";
import { keymapOf, type Keymap, type KeyRow } from "#client/input/policy.ts";
import { layoutOf } from "#protocol/layout.ts";
import { keyNameOf } from "#tui/app.ts";

/** The client's keymap: its overrides (`keys.<action>`) applied, as the window takes them. */
function clientKeymap(home: string): Keymap {
  const path = layoutOf(home).clientSettings;
  let values: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    values = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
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

/** One key received: its bytes, its name, what the chat does with it. */
export type Received = { bytes: string; key: string | undefined; route: string };

/** What a key's bytes are to harness: the name the window reads, the chat's action, editing, or nothing of harness's. */
export function received(data: string, keymap: Keymap): Received {
  const routed = keyNameOf(data, keymap);
  const key = routed ?? parseKey(data);
  const route = keymap.route({ kind: "chat", completing: false }, routed);
  const editing = key !== undefined && editingKeys().includes(key);
  return { bytes: escapeBytes(data), key, route: route.kind === "action" ? route.action : editing ? "editing" : "-" };
}

function listLine(row: KeyRow): string {
  return `${row.group.padEnd(8)} ${row.label.padEnd(24)} ${row.description}`;
}

export async function keysCommand(home: string, args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { list: { type: "boolean" }, json: { type: "boolean" } }, strict: true });
  const keymap = clientKeymap(home);
  if (values.list === true) {
    for (const row of keymap.keyList()) {
      process.stdout.write(`${values.json === true ? JSON.stringify(row) : listLine(row)}\n`);
    }
  } else {
    await monitor(keymap, values.json === true);
  }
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
          say(json ? JSON.stringify(key) : `${key.bytes.padEnd(20)} ${(key.key ?? "?").padEnd(20)} ${key.route}`);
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
