// `harness output`: a command's output as plain text, whole, for a pipeline (`| jq`, `| rg`) — a bash
// call's (`b57`) or a task's (`t12`) of the session the command runs in (`PI_SESSION_ID`), or of any
// session (`<session>/t12`, its id or at least 8 of its first characters), read-only from the
// sessions' stores of output (store/command-output.ts). Its lines as a terminal shows them, without
// numbers, stamps or channels; a task in a terminal its lines (its history and its screen), or with
// `--screen` its screen's rows (`--styles`: with their colours).
//
//   harness output <ref> [--lines a:b] [--channel stdout|stderr|file|shown] [--screen] [--styles]

import { readdirSync } from "node:fs";
import { parseArgs } from "node:util";
import { layoutOf } from "#protocol/layout.ts";
import { terminalText } from "#protocol/terminal-text.ts";
import { commandOutputPath, CommandOutputReader, DEFAULT_CHANNELS, OUTPUT_CHANNELS, type CommandRow, type OutputChannel } from "#store/command-output.ts";
import { MIN_PREFIX } from "#extension/tasks/refs.ts";
import { parseLines } from "#extension/tasks/output-get.ts";
import { replayTerminal } from "#extension/tasks/tty.ts";

/** The session and the command a reference names; refused, saying why. */
function located(home: string, ref: string): { session: string; id: string } {
  const slash = ref.lastIndexOf("/");
  const head = slash >= 0 ? ref.slice(0, slash) : "";
  const id = slash >= 0 ? ref.slice(slash + 1) : ref;
  if (!/^[tb]\d+$/.test(id)) {
    throw new Error(`${ref}: not a command's output (b57, t12, <session>/t12)`);
  } else if (slash < 0) {
    const session = process.env.PI_SESSION_ID;
    if (session === undefined || session === "") {
      throw new Error(`${ref}: outside a session's command, name its session: <session>/${id}`);
    } else {
      return { session, id };
    }
  } else if (/^t\d+$/.test(head)) {
    throw new Error(`${ref}: name the subagent's session: <session>/${id}`);
  } else if (head.length < MIN_PREFIX) {
    throw new Error(`${ref}: a session by its id, or at least ${MIN_PREFIX} of its first characters`);
  } else {
    const dir = layoutOf(home).commandOutput;
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".db"));
    } catch {
      names = []; // no output kept yet
    }
    const sessions = names.map((name) => name.slice(0, -".db".length)).filter((session) => session.startsWith(head));
    const [only] = sessions;
    if (sessions.includes(head)) {
      return { session: head, id };
    } else if (sessions.length === 1 && only !== undefined) {
      return { session: only, id };
    } else if (sessions.length === 0) {
      throw new Error(`${ref}: no session ${head} keeps output on this machine`);
    } else {
      throw new Error(`${ref}: ${head} starts ${sessions.length} sessions' ids: ${sessions.join(", ")}`);
    }
  }
}

export async function outputCommand(home: string, args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      lines: { type: "string" },
      channel: { type: "string" },
      screen: { type: "boolean", default: false },
      styles: { type: "boolean", default: false },
    },
  });
  const [ref, ...extra] = positionals;
  const channel = values.channel as OutputChannel | undefined;
  if (ref === undefined || extra.length > 0) {
    throw new Error("harness output <b57|t12|<session>/t12> [--lines a:b] [--channel stdout|stderr|file|shown] [--screen] [--styles]");
  } else if (channel !== undefined && !OUTPUT_CHANNELS.includes(channel)) {
    throw new Error(`--channel ${channel}: one of ${OUTPUT_CHANNELS.join(", ")}`);
  } else {
    const at = located(home, ref);
    const reader = CommandOutputReader.openReadOnly(commandOutputPath(layoutOf(home).commandOutput, at.session));
    try {
      const row = reader?.find(at.id.startsWith("b") ? { bash: Number(at.id.slice(1)) } : { task: at.id });
      if (reader === undefined || row === undefined) {
        throw new Error(`${ref}: its output is not kept — too old, or from before harness kept output in log/commands/, or no command of that session`);
      } else if (row.terminal) {
        await printTerminal(reader, row, values.lines, values.screen, values.styles);
      } else if (values.screen || values.styles) {
        throw new Error(`${ref} runs without a terminal: --screen and --styles are a terminal task's`);
      } else {
        printLines(reader, row, channel !== undefined ? [channel] : DEFAULT_CHANNELS, values.lines);
      }
    } finally {
      reader?.close();
    }
  }
}

/** A command's lines on `channels` (a range of them), as a terminal shows them, one at a time. */
function printLines(reader: CommandOutputReader, row: CommandRow, channels: readonly OutputChannel[], lines: string | undefined): void {
  const range = lines !== undefined ? parseLines(lines) : undefined;
  const chosen =
    range === undefined
      ? reader.iterateLines(row.key, { channels })
      : range.kind === "range"
        ? reader.iterateLines(row.key, { channels, from: range.from, ...(range.to !== undefined ? { to: range.to } : {}) })
        : range.kind === "first"
          ? reader.readLines(row.key, { channels, first: range.count })
          : reader.readLines(row.key, { channels, last: range.count });
  for (const line of chosen) {
    process.stdout.write(`${terminalText(line.text)}\n`);
  }
}

/** A task in a terminal replayed: its lines (a range of them), or its screen's rows, with their colours when asked. */
async function printTerminal(reader: CommandOutputReader, row: CommandRow, lines: string | undefined, screen: boolean, styles: boolean): Promise<void> {
  const replayed = await replayTerminal(reader.terminalEvents(row.key));
  try {
    if (screen || styles) {
      const rows = styles ? replayed.screen.view(0).lines : replayed.screen.text();
      process.stdout.write(`${rows.join("\n")}\n`);
    } else {
      const all = replayed.screen.lines();
      const range = lines !== undefined ? parseLines(lines) : undefined;
      const chosen =
        range === undefined
          ? all
          : range.kind === "range"
            ? all.slice(range.from - 1, range.to)
            : range.kind === "first"
              ? all.slice(0, range.count)
              : all.slice(Math.max(0, all.length - range.count));
      process.stdout.write(chosen.length > 0 ? `${chosen.join("\n")}\n` : "");
    }
  } finally {
    replayed.dispose();
  }
}
