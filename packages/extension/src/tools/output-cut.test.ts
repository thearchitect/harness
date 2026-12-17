// Commands that would lose part of their output are found by the bundle's shell parser (shfmt):
// cutters after a pipe, output into files or /dev/null, tee, $? — and nothing else: a file read
// in part, a value computed in $(…), what other programs run, a comparison in [[ ]].

import assert from "node:assert/strict";
import { test } from "node:test";
import { readManifest } from "../deps.ts";
import { checkedShell, cutRefusal, findCuts, outputCutRefusal, type CutKind } from "./output-cut.ts";

function shfmt(): string {
  const bundle = readManifest();
  if (!("manifest" in bundle)) {
    throw new Error(`the tests run on the bundle's manifest: ${bundle.problem}`);
  } else {
    return bundle.manifest.bin.shfmt;
  }
}

async function kinds(command: string): Promise<CutKind[] | undefined> {
  return (await findCuts(shfmt(), command))?.map((cut) => cut.kind);
}

const REFUSED: [string, CutKind[]][] = [
  [
    "cd ~/.tools/harness && git add -A && nix/check.sh tests/scenarios/clock-tick.test.ts > /tmp/tick.log 2>&1; echo exit=$?; grep -E '^ℹ (pass|fail)' /tmp/tick.log; grep -E 'Error|actual' /tmp/tick.log | head -8",
    ["file", "status", "pipe"],
  ],
  ["ls | head", ["pipe"]],
  ["tsc -p . 2>&1 | head -5", ["pipe"]],
  ["rg x src | cut -c1-200", ["pipe"]],
  ["git log | tail -n 3", ["pipe"]],
  ["cat f | sed -n 1,5p", ["pipe"]],
  ["cat f | sed -En '/x/p'", ["pipe"]],
  ["ps | awk 'NR<3'", ["pipe"]],
  ["make |& tail", ["pipe"]],
  ["cmd 2>/dev/null", ["null"]],
  ["cmd >/dev/null", ["null"]],
  ["cmd &>/dev/null", ["null"]],
  ["x > out.json", ["file"]],
  ["x >> out.log", ["file"]],
  ["x >| out.log", ["file"]],
  ["x >& out.log", ["file"]],
  ["make | tee build.log", ["tee"]],
  ["make; echo $?", ["status"]],
  ['echo "exit=$?"', ["status"]],
  ['echo "$(make > l)"', ["file"]],
  ["V=$(git rev-parse HEAD 2>/dev/null)", ["null"]],
  ["if true; then ls | head -1; fi", ["pipe"]],
];

const ALLOWED: string[] = [
  "cmd 2>&1 | rg error",
  "cmd >&2",
  "sed -n 1,5p file",
  "head -8 file",
  "tail -n 20 file",
  "awk 'NR<3' file",
  "B=$(nix build --print-out-paths | tail -1)",
  "for f in $(ls | head -3); do echo $f; done",
  "diff <(ls a | head) <(ls b | head)",
  "[[ $a > $b ]]",
  "(( a > 1 ))",
  "echo '$?'",
  "echo 'a | head'",
  "ssh w 'make | tail -1'",
  "bash -c 'x > y'",
  "ssh w bash -s <<'EOF'\nmake > /tmp/l 2>&1\ntail -1 /tmp/l\nEOF",
  "jq '.[0]' f",
  "sed -E 's/a/b/' f | rg x",
  "rg -n 'head|tail' src",
  "case $x in a) echo a;; esac",
  "git log -1 < /dev/null",
  "cat <<< 'x' | wc -l",
];

test("commands that would lose part of their output are found, each cut by its kind", async () => {
  for (const [command, expected] of REFUSED) {
    assert.deepEqual(await kinds(command), expected, command);
  }
});

test("commands that keep their output are not refused", async () => {
  for (const command of ALLOWED) {
    assert.deepEqual(await kinds(command), [], command);
  }
});

test("a command shfmt cannot parse is not refused: the shell tells its error", async () => {
  assert.equal(await kinds("if then | head"), undefined);
  assert.equal(await outputCutRefusal(shfmt(), { shellPath: undefined, commandPrefix: "" }, "if then | head"), undefined);
});

test("only bash and sh are checked: another shell's grammar is not shfmt's", async () => {
  assert.equal(checkedShell({ shellPath: undefined, commandPrefix: "" }), true);
  assert.equal(checkedShell({ shellPath: "/bin/bash", commandPrefix: "" }), true);
  assert.equal(checkedShell({ shellPath: "/usr/bin/sh", commandPrefix: "" }), true);
  assert.equal(checkedShell({ shellPath: "/usr/bin/fish", commandPrefix: "" }), false);
  assert.equal(await outputCutRefusal(shfmt(), { shellPath: "/usr/bin/fish", commandPrefix: "" }, "ls | head"), undefined);
});

test("the refusal says nothing ran, shows each part found with what it does and what to do instead", async () => {
  const cuts = await findCuts(shfmt(), "make > /tmp/l 2>/dev/null; echo $?; rg x /tmp/l | head -8 | tee out");
  assert.equal(
    cutRefusal(cuts ?? []),
    [
      "blocked (output cut): nothing ran. Every command keeps its whole output in its logs (stdout.log, stderr.log, combined.log); the answer brings the status and, when it is short, the output.",
      "- `> /tmp/l` sends the output into a file: drop it: the output is kept in the logs already.",
      "- `2>/dev/null` throws the output away: drop it: errors are evidence, and stderr is kept apart in stderr.log.",
      "- `$?` asks for the exit status: drop it: the answer brings the status; branch with `if cmd; then … else … fi`.",
      "- `| head -8` cuts the output: run the command whole, then read the part you need from its logs (rg, read with offset/limit, jq, task_output).",
      "- `tee out` copies the output into a file: drop it: the output is kept in the logs already.",
      "Run the command again without these parts.",
    ].join("\n"),
  );
});
