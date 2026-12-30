// A command is made ready to be recorded (record.ts): its pipelines found with the roles of their
// commands, whether it filters or hides output, its `bash -c` literals recorded too; a text the
// parser does not take, or another shell, runs as it is. The verdict is decided from the records:
// every command that ran counts, an answer is no failure, nothing after a failure undoes it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readManifest } from "#protocol/manifest.ts";
import { prepareCommand, verdict, type Recording, type Role, type Unit } from "./record.ts";

function tools(): { shfmt: string; tee: string } {
  const bundle = readManifest();
  if (!("manifest" in bundle)) {
    throw new Error(`the tests run on the bundle's manifest: ${bundle.problem}`);
  } else {
    return { shfmt: bundle.manifest.bin.shfmt, tee: bundle.manifest.bin.tee };
  }
}

async function recording(command: string): Promise<Recording> {
  const prepared = await prepareCommand(tools(), "/bin/bash", command);
  if (!("recording" in prepared)) {
    throw new Error(`not recorded: ${prepared.plain}`);
  } else {
    return prepared.recording;
  }
}

const ROLES: [string, Role[][], boolean][] = [
  ["make", [["work"]], false],
  ["make | rg FAIL | head -3", [["work", "view", "view"]], true],
  ["curl -s x | xargs echo", [["work", "work"]], true],
  ["rg x src", [["answer-one"]], false],
  ["[ -f x ] && echo yes", [["answer"], ["work"]], false],
  ["[[ -n $a ]] || (( b > 1 ))", [["answer"], ["answer"]], false],
  ["command -v jq || echo none", [["answer"], ["work"]], false],
  ["git diff --quiet; diff a b", [["answer-one"], ["answer-one"]], false],
  ["( make; true )", [["work"], ["answer"], ["compound"]], false],
  ["make 2>/dev/null", [["work"]], true],
  ["make > out.log", [["work"]], true],
  ["x=$(git log | wc -l)", [["work", "view"], ["compound"]], true],
  ["f=$(rg x | head)", [["answer-one", "view"], ["compound"]], true],
  ["x=1 make", [["work"]], false],
  ["x=1 | cat", [["work", "view"]], true],
  ["for f in a b; do test -f $f; done", [["answer"], ["compound"]], false],
  ["f() { make; }; f", [["work"], ["compound"], ["work"]], false],
];

test("a command's pipelines are found with their commands' roles; filters and hidden output are noticed", async () => {
  for (const [command, roles, filters] of ROLES) {
    const recorded = await recording(command);
    assert.deepEqual(
      recorded.units.map((unit) => unit.roles),
      roles,
      command,
    );
    assert.equal(recorded.filters, filters, `${command}: filters`);
  }
});

test("a pipeline's commands are named as written; a bash -c literal is recorded too, its pipelines among the command's", async () => {
  const recorded = await recording("make  test | rg 'FAIL'");
  assert.deepEqual(recorded.units[0]?.texts, ["make  test", "rg 'FAIL'"]);
  const inner = await recording("nix develop --command bash -c 'make | tail -1; true'");
  assert.deepEqual(
    inner.units.map((unit) => unit.texts).sort(),
    [["make", "tail -1"], ["nix develop --command bash -c 'make | tail -1; true'"], ["true"]],
  );
  assert.equal(inner.filters, true);
});

/** Each file redirect's `__h_fo` in a recorded text: its fds and mode, as named. */
const opens = (script: string): string[] => [...script.matchAll(/__h_fo \d+ (1|2|12) ([ta]) /g)].map((found) => `${found[1]} ${found[2]}`);

test("a redirect into a file stays as written, between the file's naming and its end; only stdout and stderr, never a duplication", async () => {
  const FORMS: [string, string[]][] = [
    ["make > f", ["1 t"]],
    ["make >> f", ["1 a"]],
    ["make >| f", ["1 t"]],
    ["make 1> f", ["1 t"]],
    ["make 2> f", ["2 t"]],
    ["make 2>> f", ["2 a"]],
    ["make &> f", ["12 t"]],
    ["make &>> f", ["12 a"]],
    ["make >& f", ["12 t"]],
    ["make > f 2>&1", ["1 t"]],
    ["make > o 2> e", ["1 t", "2 t"]],
    ["make 3> f", []],
    ["make 2>&1", []],
    ["make >&2", []],
    ["make < f", []],
    ["make > /dev/null", []],
    ["time make > f", ["1 t"]],
    ["if true; then make; fi > f", ["1 t"]],
    ["g() { make; } > f; g", ["1 t"]],
    ["exec > f", ["1 t"]],
    ["exec 2> f", ["2 t"]],
  ];
  for (const [command, named] of FORMS) {
    const recorded = await recording(command);
    assert.deepEqual(opens(recorded.script), named, command);
    assert.equal(recorded.script.includes("__h_fe"), named.length > 0 && !command.startsWith("exec"), `${command}: its end (exec's file is followed to the command's end)`);
  }
  // the redirect as written, on a group whose first command tells it was made
  assert.match(
    (await recording("make > out.log")).script,
    /__h_fo 0 1 t "\$\?" out\.log && :\n\s*\{\n\s*__h_fm 0 "\$\?" "\$\{__h_q0-\}" && :\n\s*make\n\s*\} >out\.log\n\s*__h_fe 0 "\$\?" "\$\{__h_q0-\}" && :/,
  );
  // exec's redirect stays the shell's: made by its status, after it
  assert.match((await recording("exec > f")).script, /__h_fo 0 1 t "\$\?" f && :\n\s*exec >f\n\s*__h_fm 0 "\$\?" "\$\{__h_q0-\}" x && :/);
});

test("a target that is not plain is expanded once, before; a plain one is passed as written", async () => {
  const impure = (await recording('make > "$(mktemp)"')).script;
  // the substitution recorded inside, as any
  assert.match(impure, /__h_s="\$\?"\n\s*__h_p0="\$\(\{\n\s*mktemp\n\s*__h_rec 0 \$\?\n\s*\}\)" \|\| :\n\s*__h_fo 0 1 t "\$\{__h_s\}" "\$\{__h_p0\}" && :\n\s*\{\n\s*__h_fm 0 [^\n]*\n\s*make\n\s*\} >"\$\{__h_p0\}"/);
  assert.equal((impure.match(/mktemp/g) ?? []).length, 1);
  const plain = (await recording('make > "$D/out log"')).script;
  assert.match(plain, /__h_fo 0 1 t "\$\?" "\$D\/out log" && :\n\s*\{\n\s*__h_fm 0 [^\n]*\n\s*make\n\s*\} >"\$D\/out log"/);
  assert.match((await recording("make > $RANDOM")).script, /__h_p0=/, "$RANDOM changes between two expansions: expanded once");
});

test("a bash -c literal follows its files with the helpers defined inside; sh -c, and bash -c given to xargs, do not", async () => {
  const bash = (await recording("bash -c 'make > f'")).script;
  assert.match(bash, /__h_fo\(\)/);
  assert.match(bash, /__h_fo 0 1 t/);
  const sh = (await recording("sh -c 'make > f'")).script;
  assert.ok(!sh.includes("__h_fo"), sh);
  const xargs = (await recording("xargs -I{} bash -c 'echo {} > x{}'")).script;
  assert.ok(!xargs.includes("__h_fo"), xargs);
  assert.match(xargs, /__h_rec\(\)/);
  const timeout = (await recording("timeout 5 bash -c 'make > f'")).script;
  assert.match(timeout, /__h_fo 0 1 t/);
  const plain = (await recording("bash -c 'make'")).script;
  assert.ok(!plain.includes("__h_fo"), "no file: no helpers");
});

test("another shell, or a text the parser does not take, runs as it is, saying why", async () => {
  assert.deepEqual(await prepareCommand(tools(), "/usr/bin/zsh", "ls"), { command: "ls", plain: "the shell is zsh, not bash" });
  const broken = await prepareCommand(tools(), "/bin/bash", "if then | head");
  assert.ok("plain" in broken && /parser/.test(broken.plain));
  assert.deepEqual(await prepareCommand(undefined, "/bin/bash", "ls"), { command: "ls", plain: "the bundle's shell parser is not here" });
});

const unit = (texts: string[], roles: Role[], inner: [number, number] = [0, 0]): Unit => ({ texts, roles, statusIndex: roles.length > 1 ? roles.map((_, index) => index * 2) : [0], inner });

test("the verdict: the first command that failed, whatever came after; answers and filters are no failure", () => {
  const make = unit(["make"], ["work"]);
  const echo = unit(["echo done"], ["work"]);
  // `make; echo done`: make failed, echo succeeded after it
  assert.deepEqual(verdict([make, echo], ["0 2", "1 0"], 0), { failed: { command: "make", status: 2 }, exitCode: 2 });
  // `rg x f`: nothing found is an answer; the shell's exit 1 is explained by it
  assert.deepEqual(verdict([unit(["rg x f"], ["answer-one"])], ["0 1"], 1), { exitCode: 1 });
  assert.deepEqual(verdict([unit(["rg x f"], ["answer-one"])], ["0 2"], 2), { failed: { command: "rg x f", status: 2 }, exitCode: 2 });
  // `make | rg FAIL`: the filter found nothing; make's status decides (PIPESTATUS: make, tee, rg)
  const piped = unit(["make", "rg FAIL"], ["work", "view"]);
  assert.deepEqual(verdict([piped], ["0 1 0 0 1"], 1), { exitCode: 1 });
  assert.deepEqual(verdict([piped], ["0 1 2 0 1"], 1), { failed: { command: "make", status: 2 }, exitCode: 2 });
  // `seq 1 9 | head -1`: SIGPIPE ahead of a filter that stopped reading
  assert.deepEqual(verdict([unit(["seq 1 9", "head -1"], ["work", "view"])], ["0 141 141 141 0"], 141), { exitCode: 141 });
  // `[ -f x ]`: an answer
  assert.deepEqual(verdict([unit(["[ -f x ]"], ["answer"])], ["0 1"], 1), { exitCode: 1 });
});

test("a compound command decides only what nothing inside it explains; the shell's own exit, when no record does", () => {
  const inner = unit(["[ -f x ]"], ["answer"]);
  const subshell = unit(["( [ -f x ] )"], ["compound"], [0, 1]);
  assert.deepEqual(verdict([inner, subshell], ["0 1", "1 1"], 1), { exitCode: 1 }, "its status is its answer's");
  const exiting = unit(["( exit 3 )"], ["compound"], [0, 0]);
  assert.deepEqual(verdict([exiting], ["0 3"], 0), { failed: { command: "( exit 3 )", status: 3 }, exitCode: 3 }, "nothing inside explains it");
  assert.deepEqual(verdict([unit(["make"], ["work"])], ["0 0"], 3), { failed: { command: "(the shell)", status: 3 }, exitCode: 3 }, "`exit 3`: no record tells it");
  assert.deepEqual(verdict([], [], 0), { exitCode: 0 });
});
