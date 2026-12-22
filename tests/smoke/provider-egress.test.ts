// The way to the providers on the product (HARNESS_BUNDLE's bin/harness, skipped without it): the
// bundle's own build of the proxy clients, which the sources' tests cannot see. A session answers
// through a themakers proxy; a CommonJS package the bundle loads with `import()` has its names.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { ProductTui } from "#testkit/drivers/product.ts";
import { startThemakersProxy } from "#testkit/fakes/proxies.ts";
import { createStandHome } from "#testkit/stand/stand.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : false;

const closing: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const close of closing.reverse()) {
    await close();
  }
});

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
    writeFileSync(
      join(home.layout.agent, "models.json"),
      JSON.stringify({
        providers: {
          proxied: {
            baseUrl: `http://provider.test:${port}/v1`,
            api: "openai-completions",
            apiKey: "none",
            models: [{ id: "m", name: "Proxied", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 100 }],
          },
        },
      }),
    );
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
});
