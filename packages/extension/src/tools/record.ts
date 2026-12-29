// A command is run as written, and recorded whole whatever it does with its output and statuses.
// Its text is parsed by a real shell parser (shfmt's, mvdan/sh: its syntax tree as JSON), changed,
// and printed back (shfmt --from-json) for bash to run:
//
// - every pipeline is wrapped: `{ P; __h_rec <id> $? ["${PIPESTATUS[@]}"]; }` writes the statuses of
//   its commands to the records' channel and gives back the same `$?`, so the command's own logic
//   is untouched: in a condition, after `&&` or `||`, in a loop, a function, `$(…)`, `<(…)`, and in
//   the literal of `bash -c '…'` (`sh -c`), wherever it stands among a command's words;
// - what flows into a pipe's next command is copied whole to the full log first (GNU tee into the
//   tap's channel); the pipeline's last command, when it prints to the command's own output, prints
//   into the view's channel: the model's filters shape what it is shown, never what is kept;
// - output sent to /dev/null goes to the full log instead (the tap's channels), out of the view;
// - a redirect into a file stays as written, so the file gets its bytes, errors and statuses as
//   always; the statement around it names the file on the records' channel first (`__h_fo`) and
//   waits for harness's answer on the acks' channel, so harness follows the file before bash opens
//   it, and after it (`__h_fe`) waits until harness has read the file to its end (tools/file-taps.ts).
//
// The verdict is decided from the records, outside the shell: the command failed when any command
// in it failed, whatever came after (`; echo`, `|| true`, `exit 0`, `set +o pipefail`). A status
// that is an answer is no failure: a test, `command -v`, a search that found nothing, a difference
// found (status 1), a filter's after a pipe, SIGPIPE ahead of a filter that stopped reading.
//
// Only what this command's own text runs is recorded: a script file, another machine (`ssh h '…'`)
// and another shell run as they are, their status their own. Files are followed only through the
// redirects of bash's own text: not in an `sh -c` literal (sh may be dash, without the helpers'
// builtins), nor in a `bash -c` literal given to `xargs` (its `-I` takes an argument of at most 255
// bytes on macOS, which the helpers would overflow); a program's own log file is its own.

import { spawn } from "node:child_process";
import { basename } from "node:path";

/** The channels' descriptors in the shell: high, out of the command's way (they come as 3…7 and are moved). */
export const CHANNEL_FDS = { tapOut: 90, tapErr: 91, view: 92, records: 93, acks: 94 } as const;

/** How the channels given as fds 3…7 reach their numbers: the tap through a pipe, which tee can open by its path (a socket cannot be, on Linux). */
const MOVE_CHANNELS = `exec ${CHANNEL_FDS.tapOut}> >(exec cat >&3) ${CHANNEL_FDS.tapErr}>&4 ${CHANNEL_FDS.view}>&5 ${CHANNEL_FDS.records}>&6 ${CHANNEL_FDS.acks}<&7 3>&- 4>&- 5>&- 6>&- 7<&-`;

/** The recorder: its arguments to the records' channel, its second (the pipeline's `$?`) given back. */
const RECORDER = `__h_rec() { local __h_s=$2; printf '%s\\n' "$*" >&${CHANNEL_FDS.records}; return "$__h_s"; }`;

/**
 * The files' helpers (`wrapFiles`), bash 3.2's builtins only. `__h_fo <rid> <fds> <t|a> <$?> <target…>`:
 * a target of one word, made absolute, is named on the records' channel (`f+ <rid> <fds> <mode>
 * <path>`, kept in `__h_q<rid>`) and harness's answer awaited. `__h_fm <rid> <$?> <path> [x]`: the
 * redirect was made (`f= <rid> <path>`, from inside what it redirects; `x`: after an `exec`, when
 * its `$?` is 0) — a file's times cannot tell it (Linux's are of a coarse clock), and a redirect
 * that failed (`noclobber`) made none. `__h_fe <rid> <$?> <path>`: the end (`f- <rid> <path>`),
 * harness's answer awaited. Each gives back the `$?` it was given; their own I/O is silent (a
 * `sudo` closes the channels: the command goes on unrecorded).
 */
const FILE_HELPERS = [
  `__h_fo() { local __h_r=$1 __h_d=$2 __h_m=$3 __h_t=$4 __h_f __h_a; shift 4; printf -v "__h_q$__h_r" '%s' ''; if [ $# -eq 1 ]; then __h_f=$1; case $__h_f in /*) ;; *) __h_f=$PWD/$__h_f ;; esac; case $__h_f in *$'\\n'*) ;; *) printf -v "__h_q$__h_r" '%s' "$__h_f"; printf 'f+ %s %s %s %s\\n' "$__h_r" "$__h_d" "$__h_m" "$__h_f" >&${CHANNEL_FDS.records} 2>/dev/null && read -r -u ${CHANNEL_FDS.acks} __h_a 2>/dev/null ;; esac; fi; return "$__h_t"; }`,
  `__h_fm() { local __h_a; if [ -n "$3" ] && { [ "$4" != x ] || [ "$2" = 0 ]; }; then printf 'f= %s %s\\n' "$1" "$3" >&${CHANNEL_FDS.records} 2>/dev/null && read -r -u ${CHANNEL_FDS.acks} __h_a 2>/dev/null; fi; return "$2"; }`,
  `__h_fe() { local __h_a; if [ -n "$3" ]; then printf 'f- %s %s\\n' "$1" "$3" >&${CHANNEL_FDS.records} 2>/dev/null && read -r -u ${CHANNEL_FDS.acks} __h_a 2>/dev/null; fi; return "$2"; }`,
].join("\n");

/** What every recorded command runs first, after the shell's own prefix. */
export const RECORD_PRELUDE = `${MOVE_CHANNELS}\n${RECORDER}\n${FILE_HELPERS}`;

/** A record of a file (`__h_fo`, `__h_fm`, `__h_fe`): followed from now, its redirect made, or to its end. */
export type FileRecord = { kind: "open"; rid: number; fds: "1" | "2" | "12"; mode: "t" | "a"; path: string } | { kind: "made" | "end"; rid: number; path: string };

const FILE_OPEN = /^f\+ (\d+) (1|2|12) ([ta]) (\/.*)$/;
const FILE_MADE = /^f= (\d+) (\/.*)$/;
const FILE_END = /^f- (\d+) (\/.*)$/;

/** A line of the records' channel when it is a file's record (else a status's, or the command's own). */
export function fileRecord(line: string): FileRecord | undefined {
  const open = FILE_OPEN.exec(line);
  const made = FILE_MADE.exec(line);
  const end = FILE_END.exec(line);
  if (open !== null) {
    return { kind: "open", rid: Number(open[1]), fds: open[2] as "1" | "2" | "12", mode: open[3] as "t" | "a", path: open[4]! };
  } else if (made !== null) {
    return { kind: "made", rid: Number(made[1]), path: made[2]! };
  } else if (end !== null) {
    return { kind: "end", rid: Number(end[1]), path: end[2]! };
  } else {
    return undefined;
  }
}

/** What a command's status means. */
export type Role = "work" | "view" | "answer" | "answer-one" | "compound";

/** A recorded pipeline: its commands' texts and roles, where each one's status is among the record's, the records from inside it. */
export type Unit = { texts: string[]; roles: Role[]; statusIndex: number[]; inner: [number, number] };

/** A command made ready to be recorded: the text bash runs, its pipelines, whether it filters or hides output anywhere (a view). */
export type Recording = { script: string; units: Unit[]; filters: boolean };

/** How a command runs: recorded, or as it is (why: another shell, or a text the parser does not take). */
export type Prepared = { command: string; recording: Recording } | { command: string; plain: string };

/** The tools a recording needs: the shell parser and GNU tee (the bundle's). */
export type RecordTools = { shfmt: string; tee: string };

/** Commands after a pipe whose status is a view's: they filter, count or reshape what they are given. */
const VIEWS = new Set(["head", "tail", "cut", "sed", "awk", "gawk", "mawk", "rg", "grep", "egrep", "fgrep", "ag", "ack", "wc", "uniq", "sort", "jq", "yq", "column", "tr", "less", "more", "cat", "nl", "fold", "fmt", "tac", "rev"]);
/** Commands whose status is an answer, never a failure. */
const ANSWERS = new Set(["[", "test", "true", "false", ":", "type", "hash", "which", "read"]);
/** Commands whose status 1 is an answer (nothing found, a difference), 2 and above an error. */
const ANSWER_ONE = new Set(["rg", "grep", "egrep", "fgrep", "ag", "ack", "diff", "cmp"]);
const GIT_ANSWERS = new Set(["--quiet", "-q", "--exit-code", "--is-ancestor"]);

const COMMAND_TEXT_MAX = 120;

type Pos = { Offset: number };
type Node = { [key: string]: unknown; Type?: string; Pos?: Pos; End?: Pos };
type Word = { Parts?: Node[] };
type Stmt = { Cmd?: Node; Redirs?: Node[]; Negated?: boolean; Background?: boolean; Pos?: Pos; End?: Pos };

function runParser(shfmt: string, args: string[], input: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(shfmt, args, { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") }));
    child.stdin.end(input);
  });
}

async function parse(shfmt: string, command: string): Promise<Node | undefined> {
  const parsed = await runParser(shfmt, ["--to-json", "-ln", "bash"], command);
  return parsed.code === 0 ? (JSON.parse(parsed.out) as Node) : undefined; // a syntax error: the shell tells it
}

async function print(shfmt: string, tree: Node): Promise<string> {
  const printed = await runParser(shfmt, ["--from-json", "-ln", "bash"], JSON.stringify(tree));
  if (printed.code === 0) {
    return printed.out;
  } else {
    throw new Error(`shfmt could not print a recorded command: ${printed.err.trim()}`);
  }
}

const lit = (value: string): Word => ({ Parts: [{ Type: "Lit", Value: value }] });

/** A word's text when it is literal (plain, single- or double-quoted without expansions), else undefined. */
export function literal(word: unknown): string | undefined {
  const parts = (word as Word | undefined)?.Parts;
  if (parts === undefined) {
    return undefined;
  } else {
    let text = "";
    for (const part of parts) {
      if (part.Type === "Lit") {
        text += String(part.Value).replace(/\\(.)/gs, "$1"); // an unquoted backslash escapes the next character
      } else if (part.Type === "SglQuoted" && part.Dollar !== true) {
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

/** The name and arguments of a simple command, when literal. */
function callOf(stmt: Stmt): { name: string | undefined; args: (string | undefined)[] } | undefined {
  const cmd = stmt.Cmd;
  const words = (cmd?.Args as unknown[] | undefined) ?? [];
  if (cmd?.Type === "CallExpr" && words.length > 0) {
    const [name, ...args] = words.map(literal);
    return { name: name === undefined ? undefined : basename(name), args };
  } else {
    return undefined;
  }
}

function roleOf(stmt: Stmt, index: number, count: number): Role {
  const cmd = stmt.Cmd;
  const call = callOf(stmt);
  if (cmd?.Type === "TestClause" || cmd?.Type === "ArithmCmd" || cmd?.Type === "LetClause") {
    return "answer";
  } else if (call === undefined && count === 1 && cmd?.Type !== "CallExpr") {
    return "compound"; // its status is its last inner command's, judged already
  } else if (cmd?.Type === "CallExpr" && call === undefined && count === 1 && ((cmd.Assigns as unknown[] | undefined) ?? []).length > 0) {
    // assignments only: the status is their last substitution's, recorded and judged inside; without substitutions it is 0
    return "compound";
  } else if (call === undefined || call.name === undefined) {
    return "work";
  } else if (index > 0 && VIEWS.has(call.name)) {
    return "view";
  } else if (ANSWERS.has(call.name) || (call.name === "command" && call.args.some((arg) => arg === "-v" || arg === "-V"))) {
    return "answer";
  } else if (ANSWER_ONE.has(call.name) || (call.name === "git" && call.args.some((arg) => arg !== undefined && GIT_ANSWERS.has(arg)))) {
    return "answer-one";
  } else {
    return "work";
  }
}

function flattenPipe(stmt: Stmt): { stages: Stmt[]; ops: string[] } {
  const cmd = stmt.Cmd;
  if (cmd?.Type === "BinaryCmd" && (cmd.Op === "|" || cmd.Op === "|&") && (stmt.Redirs ?? []).length === 0 && stmt.Negated !== true && stmt.Background !== true) {
    const left = flattenPipe(cmd.X as Stmt);
    return { stages: [...left.stages, cmd.Y as Stmt], ops: [...left.ops, cmd.Op as string] };
  } else {
    return { stages: [stmt], ops: [] };
  }
}

function buildPipe(stages: Stmt[], ops: string[]): Stmt {
  let acc = stages[0]!;
  for (let i = 1; i < stages.length; i += 1) {
    acc = { Cmd: { Type: "BinaryCmd", Op: ops[i - 1], X: acc, Y: stages[i] } };
  }
  return acc;
}

const TO_NULL = new Set([">", ">>", ">|"]);
const BOTH_TO_NULL = new Set(["&>", "&>>"]);

/** Output sent to /dev/null goes to the full log instead (the tap's channel of its stream). */
function redirectNull(redirs: Node[] | undefined): { redirs: Node[]; changed: boolean } {
  const out: Node[] = [];
  let changed = false;
  for (const redir of redirs ?? []) {
    const target = literal(redir.Word);
    const fd = (redir.N as { Value?: string } | undefined)?.Value;
    if (target === "/dev/null" && TO_NULL.has(redir.Op as string) && (fd === undefined || fd === "1" || fd === "2")) {
      out.push({ Op: ">&", N: redir.N, Word: lit(String(fd === "2" ? CHANNEL_FDS.tapErr : CHANNEL_FDS.tapOut)) });
      changed = true;
    } else if (target === "/dev/null" && BOTH_TO_NULL.has(redir.Op as string)) {
      out.push({ Op: ">&", Word: lit(String(CHANNEL_FDS.tapOut)) }, { Op: ">&", N: { Value: "2" }, Word: lit(String(CHANNEL_FDS.tapErr)) });
      changed = true;
    } else {
      out.push(redir);
    }
  }
  return { redirs: out, changed };
}

function stdoutRedirected(redirs: Node[] | undefined): boolean {
  return (redirs ?? []).some((redir) => {
    const fd = (redir.N as { Value?: string } | undefined)?.Value;
    return (fd === undefined || fd === "1") && [">", ">>", ">|", "&>", "&>>", ">&"].includes(redir.Op as string);
  });
}

const FILE_OPS = new Set([">", ">>", ">|", "&>", "&>>"]);

/** A redirect of stdout or stderr into a file: which fds, truncating or appending. */
function fileRedirect(redir: Node): { fds: "1" | "2" | "12"; mode: "t" | "a" } | undefined {
  const op = redir.Op as string;
  const fd = (redir.N as { Value?: string } | undefined)?.Value;
  if (op === ">&") {
    // `>& word` with no number is bash's `&>`; a number or `-` is a duplication, no file
    const target = literal(redir.Word);
    return fd === undefined && target !== undefined && !/^([0-9]+-?|-)$/.test(target) ? { fds: "12", mode: "t" } : undefined;
  } else if (!FILE_OPS.has(op)) {
    return undefined; // an input, a here-document, another operator
  } else if (op.startsWith("&")) {
    return fd === undefined ? { fds: "12", mode: op === "&>>" ? "a" : "t" } : undefined;
  } else if (fd === undefined || fd === "1" || fd === "2") {
    return { fds: fd === "2" ? "2" : "1", mode: op === ">>" ? "a" : "t" };
  } else {
    return undefined; // another descriptor: the command's own
  }
}

/** Parameters whose value changes between two expansions. */
const VOLATILE = new Set(["RANDOM", "SRANDOM", "SECONDS", "BASHPID", "LINENO", "EPOCHREALTIME", "EPOCHSECONDS", "_"]);
/** The fields of a plain parameter's expansion (`$x`, `${x}`): no operator, index or length. */
const PLAIN_PARAM = new Set(["Type", "Dollar", "Rbrace", "Short", "Param", "Pos", "End"]);

/** Whether a word expands to the same twice, with no effects: literals, quotes, plain parameters. */
function pureWord(word: Word | undefined): boolean {
  const pure = (part: Node): boolean => {
    if (part.Type === "Lit" || part.Type === "SglQuoted") {
      return true;
    } else if (part.Type === "DblQuoted") {
      return ((part.Parts as Node[] | undefined) ?? []).every(pure);
    } else if (part.Type === "ParamExp") {
      return Object.keys(part).every((key) => PLAIN_PARAM.has(key)) && !VOLATILE.has(String((part.Param as { Value?: string } | undefined)?.Value));
    } else {
      return false; // a substitution, arithmetic, an expansion with an operator
    }
  };
  return (word?.Parts ?? []).every(pure);
}

const param = (name: string, short = false): Node => ({ Type: "ParamExp", ...(short ? { Short: true } : {}), Param: { Value: name } });
const quoted = (...parts: Node[]): Word => ({ Parts: [{ Type: "DblQuoted", Parts: parts }] });
const call = (...args: Word[]): Stmt => ({ Cmd: { Type: "CallExpr", Args: args } });
const assign = (name: string, value: Word): Stmt => ({ Cmd: { Type: "CallExpr", Assigns: [{ Name: { Value: name }, Value: value }] } });
/** `X && :` (`X || :`): X's status stays `$?`, and neither `set -e` nor an ERR trap takes it. */
const quietly = (stmt: Stmt, op: "&&" | "||"): Stmt => ({ Cmd: { Type: "BinaryCmd", Op: op, X: stmt, Y: call(lit(":")) } });

/** `exec` with redirects only: they stay for the rest of the shell, the file followed to the command's end. */
function bareExec(stmt: Stmt): boolean {
  const args = (stmt.Cmd?.Args as unknown[] | undefined) ?? [];
  return stmt.Cmd?.Type === "CallExpr" && args.length === 1 && literal(args[0]) === "exec";
}

const BASH_C = /^-[a-zA-Z]*c[a-zA-Z]*$/;

function ansiQuote(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
}

/** The text of a node as written, one line, at most COMMAND_TEXT_MAX characters. */
function sourceText(source: Buffer, node: Stmt): string {
  if (node.Pos === undefined || node.End === undefined) {
    return "";
  } else {
    // a statement's end takes its `;` or `&`: the command as written goes without it
    const text = source.subarray(node.Pos.Offset, node.End.Offset).toString("utf8").replace(/\s*\n\s*/g, " ").trim().replace(/\s*[;&]$/, "");
    return text.length > COMMAND_TEXT_MAX ? `${text.slice(0, COMMAND_TEXT_MAX - 1)}…` : text;
  }
}

/** What an instrumented text may use: the files' helpers (bash's own text), the files' ids (one counter for the command and its inner shells). */
type Scope = { files: boolean; rids: { next: number } };

/**
 * Instruments a parsed command (and the commands inside its `bash -c` literals), its units appended
 * to `units`; whether it follows files (its text then needs the files' helpers).
 */
async function instrument(tools: RecordTools, tree: Node, source: string, units: Unit[], scope: Scope): Promise<{ tree: Node; filters: boolean; files: boolean }> {
  const text = Buffer.from(source, "utf8");
  let filters = false;
  let files = false;
  const inners: Promise<void>[] = [];

  const walkStmts = (stmts: unknown, terminal: boolean): Stmt[] => ((stmts as Stmt[] | undefined) ?? []).map((stmt) => walkStmt(stmt, terminal));

  // substitutions inside words: their pipelines print into a value, never to the command's output
  const walkWords = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) {
        walkWords(item);
      }
    } else if (node !== null && typeof node === "object") {
      const value = node as Node;
      if (value.Type === "CmdSubst" || value.Type === "ProcSubst") {
        value.Stmts = walkStmts(value.Stmts, false);
      } else {
        for (const [key, child] of Object.entries(value)) {
          if (key !== "Pos" && key !== "End") {
            walkWords(child);
          } else {
            // positions are no nodes
          }
        }
      }
    } else {
      // a leaf
    }
  };

  // `bash -c '<literal>'` anywhere among a command's words: its text is recorded too, the recorder
  // (and, bash's following files, the files' helpers) defined inside (the channels are inherited)
  const walkInnerShell = (args: Node[]): void => {
    const underXargs = basename(literal(args[0]) ?? "") === "xargs";
    for (let i = 0; i + 2 < args.length; i += 1) {
      const name = literal(args[i]);
      const flag = literal(args[i + 1]);
      const body = literal(args[i + 2]);
      if (name !== undefined && ["bash", "sh"].includes(basename(name)) && flag !== undefined && BASH_C.test(flag) && body !== undefined) {
        const at = i + 2;
        const innerScope: Scope = { files: basename(name) === "bash" && !(underXargs && i > 0), rids: scope.rids };
        inners.push(
          parse(tools.shfmt, body).then(async (inner) => {
            if (inner === undefined) {
              // the inner shell tells its own syntax error
            } else {
              const recorded = await instrument(tools, inner, body, units, innerScope);
              filters ||= recorded.filters;
              const helpers = recorded.files ? `${RECORDER}\n${FILE_HELPERS}` : RECORDER;
              const printed = `${helpers}\n${await print(tools.shfmt, recorded.tree)}`;
              args[at] = { Parts: [{ Type: "SglQuoted", Dollar: true, Value: ansiQuote(printed) }] };
            }
          }),
        );
      } else {
        // no inner shell here
      }
    }
  };

  // a command's nested statements, its words and its redirections
  const walkInner = (stmt: Stmt, terminal: boolean): void => {
    const cmd = stmt.Cmd;
    const inner = terminal && !stdoutRedirected(stmt.Redirs);
    const nulls = redirectNull(stmt.Redirs);
    stmt.Redirs = nulls.redirs;
    filters ||= nulls.changed;
    walkWords(stmt.Redirs);
    switch (cmd?.Type) {
      case "Block":
      case "Subshell":
        cmd.Stmts = walkStmts(cmd.Stmts, inner);
        break;
      case "IfClause": {
        let clause: Node | undefined = cmd;
        while (clause !== undefined) {
          clause.Cond = walkStmts(clause.Cond, inner);
          clause.Then = walkStmts(clause.Then, inner);
          clause = clause.Else as Node | undefined;
        }
        break;
      }
      case "WhileClause":
        cmd.Cond = walkStmts(cmd.Cond, inner);
        cmd.Do = walkStmts(cmd.Do, inner);
        break;
      case "ForClause":
        walkWords(cmd.Loop);
        cmd.Do = walkStmts(cmd.Do, inner);
        break;
      case "CaseClause":
        walkWords(cmd.Word);
        for (const item of (cmd.Items as Node[] | undefined) ?? []) {
          item.Stmts = walkStmts(item.Stmts, inner);
        }
        break;
      case "TimeClause":
        cmd.Stmt = walkStmt(cmd.Stmt as Stmt, inner);
        break;
      case "FuncDecl":
        cmd.Body = walkStmt(cmd.Body as Stmt, true);
        break;
      case "CallExpr":
        walkWords(cmd.Assigns);
        walkWords(cmd.Args);
        walkInnerShell((cmd.Args as Node[] | undefined) ?? []);
        break;
      default:
        walkWords(cmd);
    }
    wrapFiles(stmt);
  };

  // redirects into files: the statement, its redirects as written, between `__h_fo` for each file
  // and `__h_fe` for each (FILE_HELPERS); a target that is not pure is expanded once, before. The
  // statement goes into a group the redirects apply to, `__h_fm` first inside it: it runs only when
  // bash made them (an `exec`'s, after it, by its status)
  const wrapFiles = (stmt: Stmt): void => {
    const redirects = (stmt.Redirs ?? []).flatMap((redir) => {
      const file = fileRedirect(redir);
      return file === undefined ? [] : [{ redir, ...file }];
    });
    if (!scope.files || redirects.length === 0) {
      return; // no file, or a shell without the helpers
    } else {
      filters = true;
      files = true;
      const before: Stmt[] = [];
      const after: Stmt[] = [];
      const made: Word[][] = [];
      for (const { redir, fds, mode } of redirects) {
        const rid = String(scope.rids.next);
        scope.rids.next += 1;
        let status = quoted(param("?", true));
        let target: Word;
        if (pureWord(redir.Word as Word | undefined)) {
          target = structuredClone(redir.Word as Word);
        } else {
          // the status before, then the target's one expansion (its substitution's failure the redirect's own)
          before.push(assign("__h_s", status), quietly(assign(`__h_p${rid}`, redir.Word as Word), "||"));
          status = quoted(param("__h_s"));
          redir.Word = quoted(param(`__h_p${rid}`));
          target = quoted(param(`__h_p${rid}`));
        }
        before.push(quietly(call(lit("__h_fo"), lit(rid), lit(fds), lit(mode), status, target), "&&"));
        const named = (): Word => ({ Parts: [{ Type: "DblQuoted", Parts: [{ Type: "ParamExp", Param: { Value: `__h_q${rid}` }, Exp: { Op: "-", Word: { Parts: [] } } }] }] });
        made.push([lit("__h_fm"), lit(rid), quoted(param("?", true)), named()]);
        after.unshift(quietly(call(lit("__h_fe"), lit(rid), quoted(param("?", true)), named()), "&&"));
      }
      const statement: Stmt = { Cmd: stmt.Cmd, Redirs: stmt.Redirs };
      if (bareExec(statement)) {
        // its redirects stay the shell's: made when its status is 0; followed to the command's end
        stmt.Cmd = { Type: "Block", Stmts: [...before, statement, ...made.map((args) => quietly(call(...args, lit("x")), "&&"))] };
      } else {
        const redirected: Stmt = { Cmd: { Type: "Block", Stmts: [...made.map((args) => quietly(call(...args), "&&")), { Cmd: stmt.Cmd }] }, Redirs: stmt.Redirs };
        stmt.Cmd = { Type: "Block", Stmts: [...before, redirected, ...after] };
      }
      stmt.Redirs = [];
    }
  };

  const walkStmt = (stmt: Stmt, terminal: boolean): Stmt => {
    const cmd = stmt.Cmd;
    if (cmd?.Type === "BinaryCmd" && (cmd.Op === "&&" || cmd.Op === "||")) {
      cmd.X = walkStmt(cmd.X as Stmt, terminal);
      cmd.Y = walkStmt(cmd.Y as Stmt, terminal);
      return stmt;
    } else if (cmd?.Type === "FuncDecl") {
      walkInner(stmt, terminal);
      return stmt;
    } else {
      const { stages, ops } = flattenPipe(stmt);
      const roles = stages.map((stage, index) => roleOf(stage, index, stages.length));
      const texts = stages.map((stage) => sourceText(text, stage));
      const firstInner = units.length;
      stages.forEach((stage, index) => walkInner(stage, terminal && index === stages.length - 1));

      // a tap before every command after the first: what flows into it, copied whole to the full log
      const tapped: Stmt[] = [stages[0]!];
      const tappedOps: string[] = [];
      const statusIndex = [0];
      for (let i = 1; i < stages.length; i += 1) {
        tapped.push({ Cmd: { Type: "CallExpr", Args: [lit(tools.tee), lit(`/dev/fd/${CHANNEL_FDS.tapOut}`)] } });
        tappedOps.push(ops[i - 1]!, "|");
        tapped.push(stages[i]!);
        statusIndex.push(tapped.length - 1);
      }
      const last = tapped[tapped.length - 1]!;
      if (stages.length > 1) {
        filters = true;
        if (terminal && !stdoutRedirected(last.Redirs)) {
          last.Redirs = [...(last.Redirs ?? []), { Op: ">&", Word: lit(String(CHANNEL_FDS.view)) }];
        } else {
          // it prints into a value, a pipe or a file: no view
        }
      } else {
        // one command: its output is the full log and the view alike
      }

      const id = units.length;
      units.push({ texts, roles, statusIndex, inner: [firstInner, id] });
      // `!` and `&` go to the wrapper: the record is of the pipeline's own status, in its own time
      // (one command: the pipeline is the statement itself, and loses them here)
      const negated = stmt.Negated === true;
      const background = stmt.Background === true;
      const pipeline = buildPipe(tapped, tappedOps);
      pipeline.Negated = false;
      pipeline.Background = false;
      // one command: its status is $? (PIPESTATUS after a compound command is not its own)
      const status: Word = { Parts: [{ Type: "ParamExp", Short: true, Param: { Value: "?" } }] };
      const pipestatus: Word = { Parts: [{ Type: "DblQuoted", Parts: [{ Type: "ParamExp", Param: { Value: "PIPESTATUS" }, Index: { Type: "Word", Parts: [{ Type: "Lit", Value: "@" }] } }] }] };
      const record: Stmt = { Cmd: { Type: "CallExpr", Args: [lit("__h_rec"), lit(String(id)), status, ...(stages.length > 1 ? [pipestatus] : [])] } };
      return { Cmd: { Type: "Block", Stmts: [pipeline, record] }, Negated: negated, Background: background, Redirs: [] };
    }
  };

  tree.Stmts = walkStmts(tree.Stmts, true);
  await Promise.all(inners);
  return { tree, filters, files };
}

/** Whether the session's shell is bash: only bash's commands are recorded. */
export function isBash(shellPath: string): boolean {
  return basename(shellPath) === "bash";
}

/**
 * How a command runs: recorded, when the shell is bash (`shellPath`: the one the session's commands
 * run in) and the parser takes its text; else as it is, with why.
 */
export async function prepareCommand(tools: RecordTools | undefined, shellPath: string, command: string): Promise<Prepared> {
  if (tools === undefined) {
    return { command, plain: "the bundle's shell parser is not here" };
  } else if (!isBash(shellPath)) {
    return { command, plain: `the shell is ${basename(shellPath)}, not bash` };
  } else {
    const tree = await parse(tools.shfmt, command);
    if (tree === undefined) {
      return { command, plain: "the parser did not take its text: the shell tells why" };
    } else {
      const units: Unit[] = [];
      const recorded = await instrument(tools, tree, command, units, { files: true, rids: { next: 0 } });
      return { command, recording: { script: await print(tools.shfmt, recorded.tree), units, filters: recorded.filters } };
    }
  }
}

/** A command's verdict: failed (the first command that failed, its status), or not; the status it is told by. */
export type Verdict = { failed?: { command: string; status: number }; exitCode: number | undefined };

/** A failure the records do not tell: the shell's own (`exit 3`, `set -e`). */
const SHELL_ITSELF = "(the shell)";

/**
 * The verdict from the records (each `<id> <$?> [<PIPESTATUS…>]`, in the order they came) and the
 * shell's exit: the first command that failed, else the shell's exit when no record explains it.
 */
export function verdict(units: Unit[], records: string[], shellExit: number | undefined): Verdict {
  const seen: { id: number; status: number }[] = [];
  let first: { command: string; status: number } | undefined;
  for (const line of records) {
    const [id, status, ...pipe] = line.trim().split(" ").map(Number);
    const unit = id === undefined ? undefined : units[id];
    if (unit === undefined || status === undefined || Number.isNaN(status)) {
      continue; // not a record of this command's (a line the command wrote there itself)
    } else {
      // the latest record from inside this unit: what explains a compound command's status
      const innerLast = [...seen].reverse().find((record) => record.id >= unit.inner[0] && record.id < unit.inner[1]);
      seen.push({ id: id!, status });
      unit.roles.forEach((role, stage) => {
        const s = unit.roles.length > 1 ? pipe[unit.statusIndex[stage]!] ?? status : status;
        const viewBelow = unit.roles.slice(stage + 1).includes("view");
        const failed = failure(role, s, viewBelow, innerLast);
        if (failed && first === undefined) {
          first = { command: unit.texts[stage] ?? "", status: s };
        } else {
          // an answer, a success, or a later failure
        }
      });
    }
  }
  const last = seen.at(-1);
  if (first !== undefined) {
    return { failed: first, exitCode: first.status };
  } else if (shellExit !== undefined && shellExit !== 0 && (last === undefined || last.status !== shellExit)) {
    return { failed: { command: SHELL_ITSELF, status: shellExit }, exitCode: shellExit };
  } else {
    return { exitCode: shellExit };
  }
}

function failure(role: Role, status: number, viewBelow: boolean, innerLast: { status: number } | undefined): boolean {
  if (status === 0) {
    return false;
  } else {
    switch (role) {
      case "view":
      case "answer":
        return false;
      case "answer-one":
        return status >= 2;
      case "compound":
        return innerLast === undefined || innerLast.status !== status;
      case "work":
        return !(status === 141 && viewBelow); // SIGPIPE: a filter below stopped reading
      default:
        throw new Error(`unknown role: ${String(role satisfies never)}`);
    }
  }
}
