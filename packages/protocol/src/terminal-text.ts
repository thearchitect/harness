// A process's output as a terminal's lines would show it, as plain text. A process writes for a
// terminal: a progress line goes back to its start (CR) and is written over, a status line is
// erased (CSI K), colors and titles come as escape sequences. Drawn as it is, its CR takes the
// cursor to the start of the screen's row and its sequences act on the screen around it; read as
// it is, it is noise. Each line is played as a terminal plays it within one row: CR, BS and
// horizontal moves place the cursor, text writes over what is there, CSI K erases; tabs become
// spaces to the next eighth column; every other escape sequence and control character is dropped
// (colors too: a task writes to a pipe, rarely in color). A sequence the text ends inside of is
// left out until the rest of it comes.

const ESC = "\u001B";
const TAB_STOP = 8;

/** A line's time since its command started, of one width: `+HH:MM:SS.mmm`. */
export function stampOf(ms: number): string {
  const at = Math.max(0, Math.floor(ms));
  const pad = (n: number, width: number): string => String(n).padStart(width, "0");
  return `+${pad(Math.floor(at / 3_600_000), 2)}:${pad(Math.floor(at / 60_000) % 60, 2)}:${pad(Math.floor(at / 1000) % 60, 2)}.${pad(at % 1000, 3)}`;
}

/** The time stamp a line of a command's full log starts with (`+HH:MM:SS.mmm `): since the command started. */
export const OUTPUT_STAMP = /^\+\d{2,}:\d{2}:\d{2}\.\d{3} /;

/**
 * Stamped lines (a command's output as a task's view reads it) as a terminal's lines would show it: each line
 * played on its own, after its stamp — the stamp is harness's, not the process's, so a CR returns to
 * the line's own start and its tabs count from there.
 */
export function stampedTerminalText(raw: string): string {
  if (!/[\u0000-\u0009\u000B-\u001F\u007F\u009B]/.test(raw)) {
    return raw; // nothing a terminal would act on
  } else {
    return raw
      .split("\n")
      .map((line, index, lines) => {
        const stamp = OUTPUT_STAMP.exec(line)?.[0] ?? "";
        const own = line.slice(stamp.length);
        return `${stamp}${playLine(index === lines.length - 1 ? withoutUnfinished(own) : own)}`;
      })
      .join("\n");
  }
}

/** The text a terminal would show of `raw`, line by line. */
export function terminalText(raw: string): string {
  if (!/[\u0000-\u0009\u000B-\u001F\u007F\u009B]/.test(raw)) {
    return raw; // nothing a terminal would act on
  } else {
    return raw.split("\n").map((line, index, lines) => playLine(index === lines.length - 1 ? withoutUnfinished(line) : line)).join("\n");
  }
}

/** The line without an escape sequence it ends inside of (more output completes it). */
function withoutUnfinished(line: string): string {
  const unfinished = /(?:\u001B\][^\u0007\u001B]*(?:\u001B)?|\u001B\[[0-9;:<=>?]*[ -/]*|\u001B[ -/]*|\u009B[0-9;:<=>?]*)$/.exec(line);
  return unfinished !== null ? line.slice(0, unfinished.index) : line;
}

/** One line played into one row: what the row shows at its end. */
function playLine(line: string): string {
  const row: string[] = [];
  let cursor = 0;

  const write = (char: string): void => {
    while (row.length < cursor) {
      row.push(" ");
    }
    row[cursor] = char;
    cursor += 1;
  };

  for (let at = 0; at < line.length; ) {
    const char = line[at] ?? "";
    if (char === ESC || char === "\u009B") {
      const sequence = escapeAt(line, at);
      if (sequence.kind === "csi") {
        cursor = csi(sequence.params, sequence.final, row, cursor);
      } else {
        // an OSC (title, link), a one-character escape or a charset choice: nothing in the row
      }
      at = sequence.end;
    } else if (char === "\r") {
      cursor = 0;
      at += 1;
    } else if (char === "\b") {
      cursor = Math.max(0, cursor - 1);
      at += 1;
    } else if (char === "\t") {
      const stop = (Math.floor(cursor / TAB_STOP) + 1) * TAB_STOP;
      while (cursor < stop) {
        write(" ");
      }
      at += 1;
    } else if (char < " " || char === "\u007F") {
      at += 1; // another control character: a terminal shows nothing of it
    } else {
      // text, a surrogate pair as one character
      const code = line.codePointAt(at) ?? 0;
      const text = String.fromCodePoint(code);
      write(text);
      at += text.length;
    }
  }
  return row.join("");
}

type Escape = { kind: "csi"; params: string; final: string; end: number } | { kind: "other"; end: number };

/** The escape sequence that starts at `at`: where it ends, and a CSI's parameters and final byte. */
function escapeAt(line: string, at: number): Escape {
  const rest = line.slice(at);
  const csiMatch = /^(?:\u001B\[|\u009B)([0-9;:<=>?]*)[ -/]*([@-~])/.exec(rest);
  const osc = /^\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/.exec(rest);
  const other = /^\u001B[ -/]*[0-~]/.exec(rest);
  if (csiMatch !== null) {
    return { kind: "csi", params: csiMatch[1] ?? "", final: csiMatch[2] ?? "", end: at + csiMatch[0].length };
  } else if (osc !== null) {
    return { kind: "other", end: at + osc[0].length };
  } else if (other !== null) {
    return { kind: "other", end: at + other[0].length };
  } else {
    return { kind: "other", end: at + 1 }; // a lone ESC
  }
}

/** A CSI within the row: erase in line and horizontal moves act; the rest (colors, rows) does not. The cursor after it. */
function csi(params: string, final: string, row: string[], cursor: number): number {
  const count = Math.max(1, Number.parseInt(params, 10) || 1);
  switch (final) {
    case "K": {
      const mode = params === "" ? 0 : Number.parseInt(params, 10);
      if (mode === 0) {
        row.length = Math.min(row.length, cursor);
      } else if (mode === 1) {
        for (let index = 0; index <= cursor && index < row.length; index += 1) {
          row[index] = " ";
        }
      } else {
        row.length = 0;
      }
      return cursor;
    }
    case "G":
      return count - 1;
    case "C":
      return cursor + count;
    case "D":
      return Math.max(0, cursor - count);
    default:
      return cursor; // colors, moves between rows, modes: nothing within the row
  }
}
