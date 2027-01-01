// The way to the providers on the product (HARNESS_BUNDLE's bin/harness, skipped without it): the
// bundle's own build of the proxy clients, which the sources' tests cannot see. A session answers
// through a themakers proxy; a CommonJS package the bundle loads with `import()` has its names; what
// works beside the session goes through the proxy too, never past one that fails: magic-context's own
// pi process, Lightpanda's pages; the agent's commands know nothing of it.

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { ProductTui } from "#testkit/drivers/product.ts";
import { startSocks5Proxy, startThemakersProxy } from "#testkit/fakes/proxies.ts";
import { createStand, createStandHome, nextRecord } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

const closing: (() => Promise<void> | void)[] = [];
// every part ends, the last made first, whatever one of them throws: a failed step never leaves a
// window or a stand running past the file (its agents with it); the failures are told together
after(async () => {
  const failures: unknown[] = [];
  for (const close of closing.reverse()) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, `the teardown: ${failures.map((failure) => (failure instanceof Error ? (failure.stack ?? failure.message) : String(failure))).join("\n")}`);
  } else {
    // everything ended
  }
});

/** The models.json of one provider at `provider.test`, a name only a proxy resolves. */
function proxied(port: number): string {
  return JSON.stringify({
    providers: {
      proxied: {
        baseUrl: `http://provider.test:${port}/v1`,
        api: "openai-completions",
        apiKey: "none",
        models: [{ id: "m", name: "Proxied", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 100 }],
      },
    },
  });
}

/** A provider of OpenAI's completions that answers every request with this text. */
async function provider(text: string): Promise<number> {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

describe("the bundle's way to the providers", { skip }, () => {
  test("a CommonJS package loaded with import() gives its names, as in Node", async () => {
    const dist = join(bundle ?? "", "share/harness/src/dist");
    const files = readdirSync(dist).filter((name) => name.endsWith(".js"));
    assert.deepEqual(
      files.filter((name) => /^export default require_\w+\(\);$/m.test(readFileSync(join(dist, name), "utf8"))),
      [],
      "chunks with a default export alone",
    );
    const undici = files.find((name) => /^undici-/.test(name));
    assert.ok(undici !== undefined, `undici's chunk among ${files.join(" ")}`);
    const built = (await import(pathToFileURL(join(dist, undici)).href)) as Record<string, unknown>;
    assert.deepEqual(["ProxyAgent", "Agent", "fetch"].map((name) => typeof built[name]), ["function", "function", "function"]);
  });

  test("a session answers through a themakers proxy", async () => {
    const port = await provider("answered through themakers");
    const proxy = await startThemakersProxy({ resolve: { "provider.test": port }, token: "the-token" });
    closing.push(() => proxy.close());
    const home = createStandHome();
    closing.push(() => home.remove());
    writeFileSync(join(home.layout.agent, "models.json"), proxied(port));
    writeFileSync(join(home.layout.agent, "settings.json"), JSON.stringify({ defaultProvider: "proxied", defaultModel: "m" }));
    const tui = await ProductTui.start({ bundle: bundle ?? "", home });
    closing.push(() => tui.stop());
    const hub = await tui.hub();
    closing.push(() => hub.close());
    await hub.request("hub_provider_proxy_set", { enabled: true, url: proxy.url.replace("//", "//the-token@") });

    await tui.type("hello");
    await tui.submit();
    await tui.waitForText((text) => text.includes("answered through themakers"));
    assert.ok(proxy.asked.includes(`provider.test:${port}`), proxy.asked.join(" "));
  });

  test("beside the session: magic-context's historian and Lightpanda go through the proxy; a command sees none of it; the proxy failing, nothing gets out", async () => {
    const port = await provider("<output></output>");
    let visits = 0;
    const site = createServer((_request, response) => {
      visits += 1;
      response.writeHead(200, { "content-type": "text/html" }).end("<title>t</title><h1>read through the proxy</h1>");
    });
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
    closing.push(() => {
      site.closeAllConnections();
      site.close();
    });
    const proxy = await startSocks5Proxy({ resolve: { "provider.test": port, "site.test": (site.address() as AddressInfo).port } });
    const stand = await createStand({ bundle: bundle ?? "", providerProxy: { url: proxy.url, enabled: true } });
    closing.push(() => stand.down());
    writeFileSync(join(stand.layout.agent, "models.json"), proxied(port));
    const userFile = join(stand.layout.magicContext, "magic-context.jsonc");
    mkdirSync(join(userFile, ".."), { recursive: true });
    writeFileSync(userFile, JSON.stringify({ historian: { pi: { model: "proxied/m" } } }));
    const client = await stand.connect();
    const { agent } = await client.request("agent_start", { cwd: stand.project });
    await client.request("agent_attach", { agent: agent.id, level: "full" });
    const prompt = async (text: string): Promise<string> => {
      const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
      await client.call(agent.id, { type: "harness_prompt", text, mode: "plan" });
      return JSON.stringify(await end);
    };
    const read = { name: "codemode", args: { code: 'const page = await tools.mcp__lightpanda__markdown({ url: "http://site.test/" }); return page.content.map((block) => block.text).join("");' } };

    stand.script([{ toolCalls: [read, { name: "bash", args: { command: "env | grep -i -E 'proxy|harness_provider' ; echo looked", timeout_seconds: 20 } }] }, { text: "done" }]);
    const seen = await prompt("read the page");
    assert.match(seen, /read through the proxy/);
    assert.ok(proxy.asked.some((target) => target.startsWith("site.test:")), proxy.asked.join(" "));
    assert.match(seen, /looked/);
    assert.doesNotMatch(seen, /harness:[0-9a-f]{20}/, "no command sees the gateway");

    await client.call(agent.id, { type: "harness_prompt", text: "/ctx-recomp", mode: "plan" });
    await client.call(agent.id, { type: "harness_prompt", text: "/ctx-recomp", mode: "plan" });
    await until(() => proxy.asked.includes(`provider.test:${port}`), `the historian's request goes through the proxy; it was asked for ${proxy.asked.join(" ")}`);

    // the proxy gone: the page is not reached any other way
    await proxy.close();
    const before = visits;
    stand.script([{ toolCalls: [read] }, { text: "done" }]);
    await prompt("again");
    assert.equal(visits, before);
  });
});
