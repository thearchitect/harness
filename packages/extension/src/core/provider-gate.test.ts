// The agent's way to its providers: the gateway's address leaves the environment; a provider's
// connection goes through it, loopback straight; claude's environment gets it.

import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { PROVIDER_GATE_ENV } from "#protocol/provider-gate.ts";
import { watched } from "#testkit/watchdog.ts";
import { installProviderGate, LOOPBACK, providerGateEnv } from "./provider-gate.ts";

/** A gateway standing in: records what it was asked for and refuses it (502, as the hub's does for a proxy's failure). */
const asked: { authority: string; authorization: string | undefined }[] = [];
const gateway = createHttpServer((_request, response) => response.writeHead(405).end());
gateway.on("connect", (request, socket) => {
  asked.push({ authority: request.url ?? "", authorization: request.headers["proxy-authorization"] });
  socket.end("HTTP/1.1 502 Bad Gateway\r\nX-Harness-Proxy-Error: proxy_unreachable\r\nContent-Length: 0\r\n\r\n");
});
/** A local model standing in (loopback). */
const local = createHttpServer((_request, response) => response.writeHead(200).end("local"));
after(async () => {
  await new Promise((resolve) => gateway.close(resolve));
  await new Promise((resolve) => local.close(resolve));
});

test("the gateway's address leaves the environment; a provider goes through it with the hub's credentials, loopback straight", async () => {
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  await new Promise<void>((resolve) => local.listen(0, "127.0.0.1", resolve));
  const address = `http://harness:secret@127.0.0.1:${(gateway.address() as AddressInfo).port}`;
  const env: NodeJS.ProcessEnv = { [PROVIDER_GATE_ENV]: address, OTHER: "kept" };
  assert.deepEqual(providerGateEnv(), {}, "none before");
  assert.equal(installProviderGate(env), address);
  assert.deepEqual(env, { OTHER: "kept" }, "the address is the agent's alone: its children never see it");

  // a provider: through the gateway (which refuses here), never straight
  await assert.rejects(watched(fetch("https://provider.test/v1/models"), "a provider's request"));
  assert.deepEqual(asked, [{ authority: "provider.test:443", authorization: `Basic ${Buffer.from("harness:secret").toString("base64")}` }]);

  // loopback: straight
  const answer = await watched(fetch(`http://127.0.0.1:${(local.address() as AddressInfo).port}/`), "a local model's request");
  assert.equal(await answer.text(), "local");
  assert.equal(asked.length, 1, "nothing of loopback's at the gateway");

  // claude: the gateway as its proxy, loopback (its bridge) straight
  assert.deepEqual(providerGateEnv(), { HTTPS_PROXY: address, HTTP_PROXY: address, https_proxy: address, http_proxy: address, NO_PROXY: LOOPBACK, no_proxy: LOOPBACK });
});

test("no gateway (an agent started by hand): nothing changes", () => {
  const env: NodeJS.ProcessEnv = { OTHER: "kept" };
  assert.equal(installProviderGate(env), undefined);
  assert.deepEqual(env, { OTHER: "kept" });
});
