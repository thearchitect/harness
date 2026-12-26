// A command is made ready to be recorded (record.ts): its pipelines found with the roles of their
// commands, whether it filters or hides output, its `bash -c` literals recorded too; a text the
// parser does not take, or another shell, runs as it is. The verdict is decided from the records:
// every command that ran counts, an answer is no failure, nothing after a failure undoes it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { readManifest } from "../deps.ts";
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
  ["make > out.log", [["work"]], false],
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
