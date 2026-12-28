// The servers of this machine its windows may lend (machine-servers.ts): the bundle's, then the
// user's mcp.json's in the place of a bundled one of the same name; whether each can be lent, as its
// configuration says; how one runs here, its values read as pi reads them.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { launchOf, listing, machineServers } from "./machine-servers.ts";

const dir = mkdtempSync(join(tmpdir(), "machine-servers-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("the bundle's servers, then the user's; an entry of mcp.json takes a bundled one's place; each with whether it can be lent", () => {
  writeFileSync(
    join(dir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        browser: { command: "my-browser", description: "Mine" },
        mail: { command: "mail-mcp", lend: false },
        docs: { url: "https://example.com/mcp" },
        quiet: { command: "quiet-mcp", enabled: false },
        override: { enabled: false },
      },
    }),
  );
  const servers = machineServers({ lightpanda: { command: "lightpanda", lend: false, description: "Pages" }, browser: { command: "browser", description: "The machine's browser" } }, dir);
  assert.deepEqual(listing(servers), [
    { name: "lightpanda", description: "Pages", lend: "never" },
    { name: "browser", description: "Mine", lend: "yes" },
    { name: "mail", description: "mail", lend: "never" },
    { name: "docs", description: "docs", lend: "address" },
    { name: "quiet", description: "quiet", lend: "off" },
  ]);
});

test("no mcp.json: the bundle's alone", () => {
  assert.deepEqual(listing(machineServers({}, join(dir, "none"))), []);
});

test("a server runs from the home, `~/` its home, its environment's values as pi resolves them", () => {
  const launch = launchOf("x", { command: "~/bin/x", args: ["~/data", "plain"], env: { A: "${HARNESS_CALLER}", B: "$$literal", C: "!echo told" } }, { HARNESS_CALLER: "remote/a1" });
  assert.deepEqual(launch, { command: join(homedir(), "bin/x"), args: [join(homedir(), "data"), "plain"], cwd: homedir(), env: { A: "remote/a1", B: "$literal", C: "told" } });
  assert.throws(() => launchOf("x", { command: "x", env: { A: "${MISSING}" } }, {}), /MISSING/);
  assert.equal(launchOf("docs", { url: "https://example.com/mcp" }, {}), undefined);
});
