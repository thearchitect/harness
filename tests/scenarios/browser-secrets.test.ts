// The session's secrets in the machine's browser (docs/operations/browser.md): a script names the
// ones it fills in, its hub asks the agent for their values and the script types one with
// `secrets.fill`; `secrets.take` keeps a field's value as a new secret of the session. The model
// reads masks and `$NAME taken`, never a value; no log and no session file has one. A secret the
// session has not is refused. (The model's own call through codemode: the bundle's smoke test.)

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { readLogs } from "#hub/log-files.ts";
import { createStand } from "#testkit/stand/stand.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

const PASSWORD = "hunter2-very-secret";
const CODE = "code-4242-taken-xyz";

/** Every session file of the hub, as one text. */
function sessionFiles(sessions: string): string {
  if (!existsSync(sessions)) {
    return ""; // no session written yet
  }
  return readdirSync(sessions, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".jsonl"))
    .map((file) => readFileSync(join(sessions, file), "utf8"))
    .join("\n");
}

test("a script fills a secret in and takes one, the model never reading a value; one the session has not is refused", async () => {
  const site = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(`<title>login</title><input id="password"><input id="code" value="${CODE}">`);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    site.closeAllConnections();
    site.close();
  });
  const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/login`;
  const stand = await createStand({ name: "default" });
  closing.push(() => stand.down());
  const client = await stand.connect();
  closing.push(() => client.close());

  const script = 'await secrets.fill("#password", "SITE_PASSWORD"); const kept = await secrets.take("#code", "PAGE_CODE"); return JSON.stringify({ typed: await page.inputValue("#password"), kept });';
  const { agent } = await client.request("agent_start", { cwd: stand.project });
  // the operator's secret, as a window gives it
  assert.deepEqual(await client.call(agent.id, { type: "harness_secret_give", name: "SITE_PASSWORD", value: PASSWORD }), { name: "SITE_PASSWORD" });
  // the agent's browser server's call (cli/browser-mcp.ts passes the names on as they are)
  const run = async (secrets: string[]): Promise<string> =>
    JSON.stringify(
      await client.request("browser_call", { caller: `default/${agent.id}`, op: "run", url, secrets, script }).catch((error: unknown) => ({ refused: String(error) })),
    );

  const result = await run(["SITE_PASSWORD"]);
  assert.match(result, /\\"typed\\":\\"\*{16}\\"/, `the typed value masked: ${result}`);
  assert.match(result, /\$PAGE_CODE taken/);
  // kept by the agent under that name: the same value given again keeps its name, another would not
  assert.deepEqual(await client.call(agent.id, { type: "harness_secret_give", name: "PAGE_CODE", value: CODE }), { name: "PAGE_CODE" });
  assert.deepEqual(await client.call(agent.id, { type: "harness_secret_give", name: "PAGE_CODE", value: "another" }), { name: "PAGE_CODE_2" });

  assert.match(await run(["NO_SUCH"]), /no secret \$NO_SUCH in this session/);

  const everything = [JSON.stringify(readLogs(stand.layout.log, {})), sessionFiles(stand.layout.sessions)].join("\n");
  assert.ok(!everything.includes(PASSWORD), "the value given is in no log or session file");
  assert.ok(!everything.includes(CODE), "the value taken is in no log or session file");
});
