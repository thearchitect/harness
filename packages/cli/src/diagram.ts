// `harness diagram`: a Mermaid diagram from a file or stdin as text, SVG or PNG, by the clients' one
// engine (client/src/diagrams/). Its exit code: 0 drawn; 1 the diagram's error (mermaid's code
// frame on stderr) or a usage error; 2 a format the diagram's type cannot draw. main.ts loads this
// module only for this command: mermaid and resvg stay out of every other process.

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DIAGRAM_THEMES, prepare, svg, text, type DiagramCharset, type DiagramFailure, type DiagramTheme } from "#client/diagrams/mermaid.ts";
import { initRaster, png } from "#client/diagrams/raster.ts";

/** Where the command reads and writes: the process's own streams, or a test's. */
export type DiagramIo = {
  stdin: { isTTY: boolean; read(): Promise<string> };
  stdout: { isTTY: boolean; columns?: number; write(data: string | Uint8Array): void };
  stderr: { write(text: string): void };
};

type Format = "text" | "svg" | "png";

type Request = {
  /** A file, or undefined for stdin. */
  input: string | undefined;
  format: Format;
  output: string | undefined;
  width: number | undefined;
  charset: DiagramCharset;
  theme: DiagramTheme;
  scale: number;
};

const FORMATS: readonly Format[] = ["text", "svg", "png"];
const CHARSETS: readonly DiagramCharset[] = ["unicode", "ascii"];

/** The dark theme's own background (mermaid's `dark` theme): its light text is unreadable on white. */
const DARK_BACKGROUND = "#13141f";

/** Draws the diagram the command line names; its exit code. A usage error is thrown. */
export async function diagramCommand(argv: readonly string[], io: DiagramIo): Promise<number> {
  const request = requestOf(argv);
  if (request.format === "png" && request.output === undefined && io.stdout.isTTY) {
    throw new Error("a PNG is binary: write it to a file with -o <file>, or pipe it");
  } else if (request.input === undefined && io.stdin.isTTY) {
    throw new Error("usage: harness diagram [file|-]: give a file, or pipe the diagram in");
  } else {
    const source = request.input === undefined ? await io.stdin.read() : readFileSync(request.input, "utf8");
    await prepare();
    const drawn = await drawing(source, request, io);
    if ("failure" in drawn) {
      io.stderr.write(`${drawn.frame ?? drawn.failure}\n`);
      return exitCodeOf(drawn);
    } else if (request.output !== undefined) {
      writeFileSync(request.output, drawn.data);
      return 0;
    } else {
      io.stdout.write(drawn.data);
      return 0;
    }
  }
}

/** A diagram not drawn as the command's exit code: 2 a format its type cannot draw, 1 any other. */
export function exitCodeOf(failure: DiagramFailure): 1 | 2 {
  switch (failure.reason) {
    case "format":
      return 2;
    case "syntax":
    case "type":
    case "limit":
    case "width":
    case "internal":
      return 1;
    default:
      throw new Error(`unknown reason of a failure: ${String(failure.reason satisfies never)}`);
  }
}

/** The process's own streams. */
export function processIo(): DiagramIo {
  return {
    stdin: {
      isTTY: process.stdin.isTTY === true,
      read: async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of process.stdin) {
          chunks.push(chunk as Buffer);
        }
        return Buffer.concat(chunks).toString("utf8");
      },
    },
    stdout: {
      isTTY: process.stdout.isTTY === true,
      ...(process.stdout.columns !== undefined ? { columns: process.stdout.columns } : {}),
      write: (data) => void process.stdout.write(data),
    },
    stderr: { write: (data) => void process.stderr.write(data) },
  };
}

/** The diagram in its format, or why it is not drawn. */
async function drawing(source: string, request: Request, io: DiagramIo): Promise<{ data: string | Uint8Array } | DiagramFailure> {
  switch (request.format) {
    case "text": {
      // a terminal's width when it is written to one; else as wide as the diagram is
      const terminal = request.output === undefined && io.stdout.isTTY ? (io.stdout.columns ?? Infinity) : Infinity;
      const drawn = text(source, { width: request.width ?? terminal, charset: request.charset, live: false });
      if ("failure" in drawn) {
        return drawn;
      } else {
        return { data: `${drawn.rows.map((row) => row.map((run) => run.text).join("")).join("\n")}\n` };
      }
    }
    case "svg": {
      const drawn = svg(source, request.theme, { live: false });
      return "failure" in drawn ? drawn : { data: drawn.svg };
    }
    case "png": {
      const drawn = svg(source, request.theme, { live: false });
      if ("failure" in drawn) {
        return drawn;
      } else {
        await initRaster();
        return { data: png(drawn.svg, { scale: request.scale, background: request.theme === "dark" ? DARK_BACKGROUND : "white" }) };
      }
    }
    default:
      throw new Error(`unknown format: ${String(request.format satisfies never)}`);
  }
}

/** The command line as a request; a usage error thrown. */
function requestOf(argv: readonly string[]): Request {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      format: { type: "string" },
      output: { type: "string", short: "o" },
      width: { type: "string" },
      charset: { type: "string" },
      theme: { type: "string" },
      scale: { type: "string" },
    },
  });
  const format = oneOf("--format", values.format ?? "text", FORMATS);
  if (positionals.length > 1) {
    throw new Error(`one diagram at a time: ${positionals.join(" ")}`);
  } else if (format === "text" && (values.theme !== undefined || values.scale !== undefined)) {
    throw new Error("--theme and --scale are for --format svg or png");
  } else if (format !== "text" && (values.width !== undefined || values.charset !== undefined)) {
    throw new Error("--width and --charset are for --format text");
  } else if (format === "svg" && values.scale !== undefined) {
    throw new Error("--scale is for --format png");
  } else {
    const input = positionals[0];
    return {
      input: input === undefined || input === "-" ? undefined : input,
      format,
      output: values.output,
      width: values.width !== undefined ? positive("--width", values.width, true) : undefined,
      charset: oneOf("--charset", values.charset ?? "unicode", CHARSETS),
      theme: oneOf("--theme", values.theme ?? "default", DIAGRAM_THEMES),
      scale: values.scale !== undefined ? positive("--scale", values.scale, false) : 2,
    };
  }
}

function oneOf<T extends string>(flag: string, value: string, values: readonly T[]): T {
  const found = values.find((each) => each === value);
  if (found === undefined) {
    throw new Error(`${flag} ${value}: one of ${values.join(", ")}`);
  } else {
    return found;
  }
}

function positive(flag: string, value: string, whole: boolean): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || (whole && !Number.isInteger(number))) {
    throw new Error(`${flag} ${value}: ${whole ? "a whole number" : "a number"} above 0`);
  } else {
    return number;
  }
}
