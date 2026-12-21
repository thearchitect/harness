// `harness hub proxy` against a running hub: an address with credentials comes only from stdin and
// is kept whole; as an argument it is refused before anything reaches the hub; the status never
// prints a credential.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { hubAdmin } from "#cli/admin.ts";
import { createStand } from "#testkit/stand/stand.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

/** What a command prints, the hub's answer to it in it. */
async function printed(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
  } finally {
    process.stdout.write = write;
  }
  return lines.join("");
}

test("an address with credentials: from stdin only, kept whole, never printed", async () => {
  const stand = await createStand();
  closing.push(() => stand.down());
  // the command reaches the hub by its socket, as on a machine
  closing.push(await stand.connect("unix").then((connection) => () => connection.close()));

  await assert.rejects(hubAdmin(stand.dataDir, ["proxy", "on", "--url", "http://user:secret@proxy.example:3128"]), /goes through --stdin/);
  assert.equal((await (await stand.connect()).request("hub_status", {})).providerProxy.enabled, false, "nothing reached the hub");

  const shown = await printed(() => hubAdmin(stand.dataDir, ["proxy", "on", "--stdin"], async () => "themakers-proxy+https://the-token@proxy.example.workers.dev\n"));
  assert.match(shown, /providers through a proxy: on · credentials set — themakers-proxy\+https:\/\/proxy\.example\.workers\.dev/);
  assert.ok(!shown.includes("the-token"), shown);
  const kept = JSON.parse(readFileSync(stand.layout.hubSettings, "utf8")) as Record<string, unknown>;
  assert.deepEqual(kept["agents.proxy"], { enabled: true, url: "themakers-proxy+https://the-token@proxy.example.workers.dev" });

  // an address without credentials as an argument
  const plain = await printed(() => hubAdmin(stand.dataDir, ["proxy", "off", "--url", "socks5://127.0.0.1:1080"]));
  assert.match(plain, /providers through a proxy: off · straight — socks5:\/\/127\.0\.0\.1:1080/);
});
