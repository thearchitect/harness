// The agents reach their model providers through the proxy the hub is set to (docs/operations/
// proxy.md). A provider stands in under a name only the proxy resolves (`provider.test`), an
// OpenAI-compatible one: an answer that comes is an answer through the proxy. The proxy set in the
// /hub dialog's way (hub_provider_proxy_set) takes effect for the running agent at once; without
// it the same request finds no provider — no way around the hub's gateway; a proxy that fails is
// an error in the session, never a direct connection; the commands of the agent see nothing of the
// gateway or a proxy's token.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { HubConnection } from "#client/connection.ts";
import { inProcessTransport } from "#hub/endpoints/transports.ts";
import { readLogs } from "#hub/log-files.ts";
import { startHttpProxy, startSocks5Proxy } from "#testkit/fakes/proxies.ts";
import { TuiDriver } from "#testkit/drivers/tui.ts";
import { createStand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

/** An OpenAI-compatible provider standing in: streams `text` as one answer, counts its requests. */
async function provider(text: string): Promise<{ port: number; requests: () => number }> {
  let requests = 0;
  const server: Server = createServer((request, response) => {
    requests += 1;
    request.resume();
    request.on("end", () => {
      const chunk = (delta: object, finish: string | null): string => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(chunk({ role: "assistant", content: text }, null));
      response.write(chunk({}, "stop"));
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port, requests: () => requests };
}

test("a session's provider is reached through the hub's proxy alone, set and changed while the agent runs", async () => {
  const model = await provider("answered through the proxy");
  const proxy = await startSocks5Proxy({ resolve: { "provider.test": model.port } });
  closing.push(() => proxy.close());
  const stand = await createStand();
  closing.push(() => stand.down());
  // the session's model: the provider standing in, by the name only the proxy knows
  writeFileSync(
    join(stand.layout.agent, "models.json"),
    JSON.stringify({
      providers: {
        proxied: {
          baseUrl: `http://provider.test:${model.port}/v1`,
          api: "openai-completions",
          apiKey: "none",
          models: [{ id: "m", name: "Proxied", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10000, maxTokens: 100 }],
        },
      },
    }),
  );
  writeFileSync(join(stand.layout.agent, "settings.json"), JSON.stringify({ defaultProvider: "proxied", defaultModel: "m" }));
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui"), { cwd: stand.project });
  closing.push(() => tui.stop());
  const hub = await stand.connect();
  closing.push(() => hub.close());

  // off: the gateway dials provider.test straight, and finds none
  await tui.type("first");
  await tui.submit();
  await tui.waitForText((screen) => /provider_proxy|ENOTFOUND|getaddrinfo|Connection error|502/i.test(screen));
  assert.equal(model.requests(), 0, "no way to the provider but through the proxy");

  // the proxy set: the running agent's next request goes through it
  const status = await hub.request("hub_provider_proxy_set", { enabled: true, url: proxy.url });
  assert.deepEqual(status.providerProxy, { enabled: true, url: proxy.url, credentials: false, source: "settings" });
  await tui.type("second");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("answered through the proxy"));
  assert.ok(proxy.asked.includes(`provider.test:${model.port}`));
  await until(() => readLogs(stand.layout.log, { sources: ["hub"] }).some((record) => record.event === "provider_connect" && record.via === "socks5"), "the gateway logs the connection through the proxy");

  // the proxy gone: an error in the session and its code in the hub's status, never a direct connection
  await proxy.close();
  const served = model.requests();
  await tui.type("third");
  await tui.submit();
  await until(async () => (await hub.request("hub_status", {})).providerProxy.problem?.code === "proxy_unreachable", "the hub tells the proxy's failure");
  assert.equal(model.requests(), served);
});

test("a proxy the system declares, switched by the operator in /hub: the running agent's requests go through it at once, and stop going when it is off", async () => {
  const model = await provider("answered through the declared proxy");
  const proxy = await startSocks5Proxy({ resolve: { "provider.test": model.port } });
  closing.push(() => proxy.close());
  const stand = await createStand({ providerProxy: { url: proxy.url, enabled: false } });
  closing.push(() => stand.down());
  writeFileSync(
    join(stand.layout.agent, "models.json"),
    JSON.stringify({
      providers: {
        proxied: {
          baseUrl: `http://provider.test:${model.port}/v1`,
          api: "openai-completions",
          apiKey: "none",
          models: [{ id: "m", name: "Proxied", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10000, maxTokens: 100 }],
        },
      },
    }),
  );
  writeFileSync(join(stand.layout.agent, "settings.json"), JSON.stringify({ defaultProvider: "proxied", defaultModel: "m" }));
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui"), { cwd: stand.project });
  closing.push(() => tui.stop());
  // the dialog's switch: Enter, and the row says what is so now, with nothing else happening on the hub
  const switchTo = async (on: boolean): Promise<void> => {
    await tui.type("/hub");
    await tui.submit();
    await tui.waitForText((screen) => screen.includes("providers through a proxy"));
    for (const _ of ["listen", "behind a TLS proxy", "address for links", "providers through a proxy"]) {
      await tui.press("\x1b[B");
    }
    await tui.press("\r");
    await tui.waitForText((screen) => new RegExp(`providers through a proxy[^\\n]*: ${on ? "on" : "off"}`).test(screen));
    await tui.press("\x1b");
  };

  await switchTo(true);
  await tui.type("first");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("answered through the declared proxy"));
  const asked = proxy.asked.length;
  assert.ok(asked > 0);

  await switchTo(false);
  await tui.type("second");
  await tui.submit();
  await tui.waitForText((screen) => /provider_proxy|ENOTFOUND|getaddrinfo|Connection error|502/i.test(screen));
  assert.equal(proxy.asked.length, asked, "nothing goes through the proxy switched off");
});

test("with the providers' proxy off, the system's proxy of the hub's environment carries the session and the transcription", async () => {
  const model = await provider("answered through the system's proxy");
  // the transcription's provider standing in
  const spoken: string[] = [];
  const speech = createServer((request, response) => {
    spoken.push(request.headers.authorization ?? "");
    request.resume();
    request.on("end", () => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "spoken words" })));
  });
  await new Promise<void>((resolve) => speech.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise<void>((resolve) => speech.close(() => resolve())));
  const speechPort = (speech.address() as AddressInfo).port;
  const system = await startHttpProxy({ resolve: { "provider.test": model.port, "speech.test": speechPort } });
  closing.push(() => system.close());

  const stand = await createStand({ systemProxy: { HTTPS_PROXY: system.url } });
  closing.push(() => stand.down());
  writeFileSync(
    join(stand.layout.agent, "models.json"),
    JSON.stringify({
      providers: {
        proxied: {
          baseUrl: `http://provider.test:${model.port}/v1`,
          api: "openai-completions",
          apiKey: "none",
          models: [{ id: "m", name: "Proxied", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10000, maxTokens: 100 }],
        },
      },
    }),
  );
  writeFileSync(join(stand.layout.agent, "settings.json"), JSON.stringify({ defaultProvider: "proxied", defaultModel: "m" }));
  writeFileSync(join(stand.layout.agent, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "sk-voice" } }));
  const tui = await TuiDriver.start(() => HubConnection.open(inProcessTransport(stand.hub), "tui"), { cwd: stand.project });
  closing.push(() => tui.stop());
  const hub = await stand.connect();
  closing.push(() => hub.close());

  // the status tells the way
  const status = await hub.request("hub_status", {});
  assert.deepEqual(status.providerProxy, { enabled: false, credentials: false, system: system.url, source: "settings" });

  // the session's provider, by a name only the system's proxy resolves
  await tui.type("hello");
  await tui.submit();
  await tui.waitForText((screen) => screen.includes("answered through the system's proxy"));
  assert.ok(system.asked.includes(`provider.test:${model.port}`));
  await until(() => readLogs(stand.layout.log, { sources: ["hub"] }).some((record) => record.event === "provider_connect" && record.via === "system-http"), "the gateway logs the way through the system's proxy");

  // the transcription: through the hub's gateway, so through the system's proxy too
  process.env.HARNESS_TRANSCRIBE_URL = `http://speech.test:${speechPort}/v1/audio/transcriptions`;
  try {
    const { text } = await hub.request("transcribe", { base64: Buffer.from("audio").toString("base64"), mime: "audio/webm" });
    assert.equal(text, "spoken words");
    assert.deepEqual(spoken, ["Bearer sk-voice"]);
    assert.ok(system.asked.includes(`speech.test:${speechPort}`));
  } finally {
    delete process.env.HARNESS_TRANSCRIBE_URL;
  }
});
