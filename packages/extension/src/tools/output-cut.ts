// Commands that would lose part of their output are refused before they run (prompt.yaml
// `output_capture` says why). The command is parsed by a real shell parser — shfmt's (mvdan/sh),
// whose syntax tree comes as JSON — so quoting, substitutions, heredocs and `[[ ]]` are the
// grammar's, never guessed. Refused:
//
// - a cutter after a pipe: head, tail, cut, sed -n, awk reading NR — outside `$(…)`/`<(…)`, where
//   cutting computes a value instead of losing output; reading part of a file is no cut;
// - output sent into a file or /dev/null (`>`, `>>`, `>|`, `&>`, `&>>`, `>&` to a file), and tee;
// - `$?`: the status comes with the answer.
//
// What other programs run (`ssh h '…'`, `bash -c '…'`, a heredoc's text) is theirs: strings here.
// A command shfmt cannot parse is not refused: the shell itself tells its syntax error.

import { spawn } from "node:child_process";
import { basename } from "node:path";
import type { ShellLaunch } from "./shell.ts";

export type CutKind = "pipe" | "file" | "null" | "tee" | "status";

/** A cut: its text as written, and what it does. */
export type Cut = { text: string; kind: CutKind };

type Pos = { Offset: number; Line: number; Col: number };
type Node = { [key: string]: unknown; Type?: string; Pos?: Pos; End?: Pos };

/** The redirections that send output into a file (shfmt's JSON names operators by their text). */
const TO_FILE = new Set([">", ">>", ">|", "&>", "&>>"]);

/** Output joined to a descriptor (`2>&1`), or into a file when its word is not one (`>& out.log`). */
const DUP_OUT = ">&";

const PIPES = new Set(["|", "|&"]);

const PARSE_TIMEOUT_MS = 5000;

/** What each kind does to the output, and what to do instead, as the refusal says it. */
export function cutWhy(kind: CutKind): { does: string; instead: string } {
  switch (kind) {
    case "pipe":
      return { does: "cuts the output", instead: "run the command whole, then read the part you need from its logs (rg, read with offset/limit, jq, task_output)" };
    case "file":
      return { does: "sends the output into a file", instead: "drop it: the output is kept in the logs already" };
    case "null":
      return { does: "throws the output away", instead: "drop it: errors are evidence, and stderr is kept apart in stderr.log" };
    case "tee":
      return { does: "copies the output into a file", instead: "drop it: the output is kept in the logs already" };
    case "status":
      return { does: "asks for the exit status", instead: "drop it: the answer brings the status; branch with `if cmd; then … else … fi`" };
    default:
      throw new Error(`unknown cut: ${String(kind satisfies never)}`);
  }
}

/** Whether commands of this shell are checked: shfmt parses bash and POSIX sh. */
export function checkedShell(shell: ShellLaunch): boolean {
  return shell.shellPath === undefined || ["bash", "sh"].includes(basename(shell.shellPath));
}

/** The command's syntax tree, or undefined when shfmt cannot parse it. */
function parse(shfmt: string, command: string): Promise<Node | undefined> {
  return new Promise((resolve, reject) => {
    const child = spawn(shfmt, ["--to-json", "-ln", "bash"], { stdio: ["pipe", "pipe", "pipe"], timeout: PARSE_TIMEOUT_MS });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(JSON.parse(Buffer.concat(out).toString("utf8")) as Node);
      } else {
        resolve(undefined); // a syntax error: the shell tells it
      }
    });
    child.stdin.end(command);
  });
}

/** A word's text when it is literal (plain, single- or double-quoted without expansions), else undefined. */
function literal(word: unknown): string | undefined {
  const parts = (word as { Parts?: Node[] } | undefined)?.Parts;
  if (parts === undefined) {
    return undefined;
  } else {
    let text = "";
    for (const part of parts) {
      if (part.Type === "Lit" || part.Type === "SglQuoted") {
        text += String(part.Value);
      } else if (part.Type === "DblQuoted" && ((part.Parts as Node[] | undefined) ?? []).every((inner) => inner.Type === "Lit")) {
        text += ((part.Parts as Node[] | undefined) ?? []).map((inner) => String(inner.Value)).join("");
      } else {
        return undefined;
      }
    }
    return text;
  }
}

/** Whether a call cuts what flows into it: head, tail, cut, sed -n, awk reading NR. */
function cutter(call: Node): boolean {
  const args = ((call.Args as unknown[] | undefined) ?? []).map(literal);
  const [name, ...rest] = args;
  switch (name) {
    case "head":
    case "tail":
    case "cut":
      return true;
    case "sed":
      return rest.some((arg) => arg !== undefined && (/^-[a-zA-Z]*n[a-zA-Z]*$/.test(arg) || arg === "--quiet" || arg === "--silent"));
    case "awk":
    case "gawk":
      return rest.some((arg) => arg !== undefined && /\bNR\b/.test(arg));
    default:
      return false;
  }
}

/** The cuts of a command, in the order they appear; undefined when shfmt cannot parse it. */
export async function findCuts(shfmt: string, command: string): Promise<Cut[] | undefined> {
  const tree = await parse(shfmt, command);
  if (tree === undefined) {
    return undefined;
  } else {
    const source = Buffer.from(command, "utf8");
    const cuts: (Cut & { offset: number })[] = [];
    const add = (node: Node, kind: CutKind, prefix = ""): void => {
      if (node.Pos !== undefined && node.End !== undefined) {
        const text = source.subarray(node.Pos.Offset, node.End.Offset).toString("utf8").split("\n")[0] ?? "";
        cuts.push({ text: `${prefix}${text}`, kind, offset: node.Pos.Offset });
      } else {
        throw new Error(`shfmt gave a ${node.Type ?? "node"} without its position`);
      }
    };
    const walk = (value: unknown, inSubstitution: boolean): void => {
      if (Array.isArray(value)) {
        for (const item of value) {
          walk(item, inSubstitution);
        }
      } else if (value !== null && typeof value === "object") {
        const node = value as Node;
        const substitution = inSubstitution || node.Type === "CmdSubst" || node.Type === "ProcSubst";
        visit(node, substitution);
        for (const [key, child] of Object.entries(node)) {
          if (key !== "Pos" && key !== "End") {
            walk(child, substitution);
          } else {
            // positions are no nodes
          }
        }
      } else {
        // a leaf value
      }
    };
    const visit = (node: Node, inSubstitution: boolean): void => {
      if (node.Type === "BinaryCmd" && PIPES.has(node.Op as string)) {
        const downstream = (node.Y as Node | undefined)?.Cmd as Node | undefined;
        if (!inSubstitution && downstream?.Type === "CallExpr" && cutter(downstream)) {
          add(downstream, "pipe", "| ");
        } else {
          // what flows on is kept, or it computes a value
        }
      } else if (node.Type === "CallExpr" && literal(((node.Args as unknown[] | undefined) ?? [])[0]) === "tee") {
        add(node, "tee");
      } else if (node.Type === "ParamExp" && (node.Param as Node | undefined)?.Value === "?") {
        add(node, "status");
      } else if (node.Op !== undefined && node.Word !== undefined && node.Type === undefined) {
        // a redirection (syntax.Redirect carries no Type in shfmt's JSON)
        const target = literal(node.Word);
        const toFile = TO_FILE.has(node.Op as string) || (node.Op === DUP_OUT && (target === undefined || !/^(\d+|-)$/.test(target)));
        if (toFile) {
          add(node, target === "/dev/null" ? "null" : "file");
        } else {
          // input, or one descriptor joined to another (2>&1)
        }
      } else {
        // nothing that loses output
      }
    };
    walk(tree, false);
    return cuts.sort((a, b) => a.offset - b.offset).map(({ offset: _offset, ...cut }) => cut);
  }
}

/** The refusal of a command that would lose part of its output, or undefined when it may run. */
export async function outputCutRefusal(shfmt: string, shell: ShellLaunch, command: string): Promise<string | undefined> {
  if (!checkedShell(shell)) {
    return undefined; // another shell's grammar: not checked
  } else {
    const cuts = await findCuts(shfmt, command);
    return cuts !== undefined && cuts.length > 0 ? cutRefusal(cuts) : undefined;
  }
}

/** The refusal the model reads: each part found, what it does, and what to do instead. */
export function cutRefusal(cuts: Cut[]): string {
  return [
    "blocked (output cut): nothing ran. Every command keeps its whole output in its logs (stdout.log, stderr.log, combined.log); the answer brings the status and, when it is short, the output.",
    ...cuts.map((cut) => {
      const why = cutWhy(cut.kind);
      return `- \`${cut.text}\` ${why.does}: ${why.instead}.`;
    }),
    "Run the command again without these parts.",
  ].join("\n");
}
