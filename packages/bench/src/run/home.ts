// The benchmark's own harness home (~/.harness/bench/home): a hub of its own, so runs never touch the
// operator's sessions, workspace, settings or MCP servers. What it shares is the operator's credentials:
// its auth.json is a link to the operator's, so a sign-in refreshed by either is the other's too (pi
// locks the file through the link: proper-lockfile resolves it to the real path). Laid out again before
// every run, so a change of the bench's choices applies at once.

import { copyFileSync, existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { layoutOf } from "#protocol/layout.ts";

/** Where the benchmark keeps everything: its home, the cases' checkouts, the runs. */
export function benchRoot(): string {
  return process.env.HARNESS_BENCH_ROOT ?? join(homedir(), ".harness", "bench");
}

/** The operator's harness home: the credentials the bench's hub signs in with. */
function operatorHome(): string {
  return process.env.HARNESS_HOME ?? join(homedir(), ".harness");
}

export type HomeChoices = {
  /** Lightpanda (web search and pages) for the model: off unless a run asks for the web. */
  web: boolean;
};

/**
 * The bench's home, laid out: the operator's credentials linked, the bundled MCP servers the run does
 * not offer turned off by name (mcp.json's entry wins over a registered one), the bench's extension.
 */
export function prepareHome(choices: HomeChoices): string {
  const home = join(benchRoot(), "home");
  const agent = layoutOf(home).agent;
  mkdirSync(agent, { recursive: true, mode: 0o700 });

  {
    const auth = join(agent, "auth.json");
    const source = join(layoutOf(operatorHome()).agent, "auth.json");
    if (!existsSync(source)) {
      throw new Error(`${source}: no credentials to run models with (sign in in harness first)`);
    } else if (existsSync(auth) && lstatSync(auth).isSymbolicLink() && readlinkSync(auth) === source) {
      // linked already
    } else {
      rmSync(auth, { force: true });
      symlinkSync(source, auth);
    }
  }

  {
    // the machine's browser and desktop are never the bench's: a run must not drive the operator's windows
    const off = { command: "true", enabled: false };
    const servers = { browser: off, desktop: off, ...(choices.web ? {} : { lightpanda: off }) };
    writeFileSync(join(agent, "mcp.json"), `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`);
  }

  {
    const extensions = join(agent, "extensions");
    mkdirSync(extensions, { recursive: true });
    copyFileSync(join(import.meta.dirname, "bench-tools.ts"), join(extensions, "bench-tools.ts"));
  }

  return home;
}
