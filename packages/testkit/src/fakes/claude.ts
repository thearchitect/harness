// The `claude` of a test stand: the real Claude Code (HARNESS_TEST_CLAUDE, pinned in
// nix/claude-code.json) against the emulated Messages API (anthropic-api.ts), never Anthropic's.
// What harness starts reaches the real binary as it is (argv, stdin, stdout, signals: the process
// group is the same); this wrapper adds only what is outside the product — the API's address, a
// subscription's login (a token as `claude setup-token` makes, unless the stand logged Claude out),
// Claude's own configuration directory in the stand, no traffic but the API's. Every start is logged
// (argv, the environment harness gave, pid) to `${dir}/starts.jsonl`. The stand's `claude` script
// hands it the arguments in a file (NUL-separated, removed once read), never on its own command
// line: a `node` process with harness's prompt there looks like a Pi harness to process scanners
// (magic-context's migration guard), and a fresh database next to it would not migrate.
//
//   argv[2]:                 the file of the arguments
//
//   HARNESS_TEST_CLAUDE_DIR: the stand's Claude directory (turns.json, requests.jsonl, state.json, config/)
//   HARNESS_TEST_GATES:      the stand's gates' directory

import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { serveMessagesApi } from "./anthropic-api.ts";

const real = process.env.HARNESS_TEST_CLAUDE;
const dir = process.env.HARNESS_TEST_CLAUDE_DIR;
const gates = process.env.HARNESS_TEST_GATES;
const args = ((): string[] => {
  const file = process.argv[2] ?? "";
  const text = readFileSync(file, "utf8");
  rmSync(file);
  return text === "" ? [] : text.slice(0, -1).split("\0");
})();

/** How the stand's Claude presents itself: logged in (by default) or out. */
type ClaudeState = { auth?: "ok" | "out" };

function fail(message: string): never {
  process.stderr.write(`test claude: ${message}\n`);
  process.exit(1);
}

/** The environment of the real binary: harness's, with what the stand adds. */
function environment(base: string): Record<string, string | undefined> {
  const state = existsSync(join(base, "state.json")) ? (JSON.parse(readFileSync(join(base, "state.json"), "utf8")) as ClaudeState) : {};
  return {
    ...process.env,
    CLAUDE_CONFIG_DIR: join(base, "config"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    // as on Anthropic's API: no retry of a 400 without the earlier thinking (a gateway's only)
    CLAUDE_CODE_DISABLE_REPLAYED_THINKING_PROBE: "1",
    CLAUDE_CODE_OAUTH_TOKEN: state.auth === "out" ? undefined : "sk-ant-oat01-stand",
  };
}

/** Runs the real binary to its end, exiting as it exits. */
function run(env: Record<string, string | undefined>, close: () => void): void {
  const child = spawn(real ?? "", args, { stdio: "inherit", env });
  // the group's signal reaches the binary too: this one waits for it to end
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(signal, () => undefined);
  }
  child.on("exit", (code, signal) => {
    close();
    if (signal !== null) {
      // ended by a signal as the binary was
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    } else {
      process.exit(code ?? 1);
    }
  });
}

if (real === undefined || real === "") {
  fail("HARNESS_TEST_CLAUDE is not set (the development shell and nix/check.nix set it)");
} else if (dir === undefined || gates === undefined) {
  fail("HARNESS_TEST_CLAUDE_DIR and HARNESS_TEST_GATES are the stand's");
} else if (args[0] === "--version" || args[0] === "auth") {
  run(environment(dir), () => undefined);
} else {
  appendFileSync(join(dir, "starts.jsonl"), `${JSON.stringify({ argv: args, env: process.env, pid: process.pid })}\n`);
  const api = await serveMessagesApi({ turns: join(dir, "turns.json"), requests: join(dir, "requests.jsonl"), gates });
  run({ ...environment(dir), ANTHROPIC_BASE_URL: api.url }, api.close);
}
