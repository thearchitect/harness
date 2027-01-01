// A command's output by line for a window (output_lines): read from its session's store
// (store/command-output.ts) read-only, opened for the one request — only the session's agent writes
// it, and its agent need not be up. The lines a window shows are stdout, stderr and a file's; each
// is played as a terminal's line shows it (terminal-text.ts), and a line the store keeps in pieces
// comes as its pieces. An answer holds at most OUTPUT_LINES_MAX lines and OUTPUT_LINES_BYTES of their
// text, the lines from `from` on first, then those before it: what is in sight comes before the room
// around it.

import { HarnessError } from "#protocol/errors.ts";
import { OUTPUT_LINES_BYTES, OUTPUT_LINES_MAX, type HubOps, type OutputLine } from "#protocol/hub.ts";
import { terminalText } from "#protocol/terminal-text.ts";
import { commandOutputPath, CommandOutputReader, DEFAULT_CHANNELS, type CommandRow, type StoredLine } from "#store/command-output.ts";

type Args = HubOps["output_lines"]["args"];
type Result = HubOps["output_lines"]["result"];

/** A session's id as its file names it: nothing that leaves the directory. */
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A command of a session: a task (`t12`) or a bash call (`b57`). */
const REF = /^([tb])([1-9][0-9]*)$/;

/** The lines of `lines`, in their order, whose text fits in `room` bytes (`first`: the first one however long); and the bytes they took. */
function within(lines: readonly StoredLine[], room: number, first: boolean): { kept: StoredLine[]; bytes: number } {
  const kept: StoredLine[] = [];
  let bytes = 0;
  for (const line of lines) {
    const size = Buffer.byteLength(line.text);
    if ((kept.length > 0 || !first) && bytes + size > room) {
      break;
    } else {
      kept.push(line);
      bytes += size;
    }
  }
  return { kept, bytes };
}

function shown(line: StoredLine, row: CommandRow): OutputLine {
  const channel = line.channel === "stderr" ? "stderr" : line.channel === "file" ? "file" : "stdout";
  return { n: line.number, ms: line.at - row.startedAt, channel, ...(line.path !== undefined ? { path: line.path } : {}), text: terminalText(line.text) };
}

/** The lines asked of a command's output; `dir`: the stores' directory (layout's commandOutput). */
export function readOutputLines(dir: string, args: Args, retentionDays: number): Result {
  const ref = REF.exec(args.ref);
  const gone = `${args.ref}: its output is not kept — older than ${retentionDays} days, or from before harness kept output in log/commands/`;
  if (!SESSION.test(args.session)) {
    throw new HarnessError("forbidden", `${args.session} is not a session's id`);
  } else if (ref === null) {
    throw new HarnessError("not_found", `${args.ref} is not a command: a task (t12) or a bash call (b57)`);
  } else {
    const reader = CommandOutputReader.openReadOnly(commandOutputPath(dir, args.session));
    if (reader === undefined) {
      throw new HarnessError("not_found", gone);
    } else {
      try {
        const row = ref[1] === "b" ? reader.find({ bash: Number(ref[2]) }) : reader.find({ task: args.ref });
        if (row === undefined) {
          throw new HarnessError("not_found", gone);
        } else if (row.terminal) {
          throw new HarnessError("unsupported", `${args.ref} runs in a terminal: its screen is its output`);
        } else {
          return page(reader, row, args);
        }
      } finally {
        reader.close();
      }
    }
  }
}

function page(reader: CommandOutputReader, row: CommandRow, args: Args): Result {
  const channels = DEFAULT_CHANNELS;
  const end = reader.lastNumber(row.key) + 1;
  const total = row.lines.stdout + row.lines.stderr + row.lines.file;
  const count = Math.min(Math.max(1, args.count), OUTPUT_LINES_MAX);
  if (args.from === "end") {
    // the last lines, from the end back within the bytes
    const last = reader.readLines(row.key, { channels, last: count });
    const { kept } = within([...last].reverse(), OUTPUT_LINES_BYTES, true);
    const lines = kept.reverse();
    const first = lines[0];
    const from = last.length < count && lines.length === last.length ? 1 : (first?.number ?? 1);
    return { lines: lines.map((line) => shown(line, row)), from, to: end, end, total };
  } else {
    const start = args.from;
    const after = reader.readLines(row.key, { channels, from: start, first: count });
    const forward = within(after, OUTPUT_LINES_BYTES, true);
    const lastKept = forward.kept.at(-1);
    const to = after.length < count && forward.kept.length === after.length ? end : (lastKept?.number ?? start) + 1;
    // then the lines before it, as many as asked within what is left
    const wanted = Math.min(args.before ?? 0, OUTPUT_LINES_MAX - forward.kept.length);
    const prior = wanted > 0 && start > 1 ? reader.readLines(row.key, { channels, to: start - 1, last: wanted }) : [];
    const before = within([...prior].reverse(), OUTPUT_LINES_BYTES - forward.bytes, false).kept.reverse();
    const from = wanted > 0 && prior.length < wanted && before.length === prior.length ? 1 : (before[0]?.number ?? Math.min(start, end));
    return { lines: [...before, ...forward.kept].map((line) => shown(line, row)), from, to: Math.max(to, from), end, total };
  }
}
