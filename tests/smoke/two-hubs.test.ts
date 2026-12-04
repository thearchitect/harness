// A client opens several hubs, on the product (HARNESS_BUNDLE's bin/harness, skipped without it): the
// web app served by one hub adds another by its address and a one-time code from it (+ add in the
// strip), works on that hub's session, and after a reload has both again — the other hub's token
// kept in this client's store at the hub that served it, never in the browser.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { ProductTui } from "#testkit/drivers/product.ts";
import { WebDriver } from "#testkit/drivers/web.ts";
import { createStandHome, type StandHome } from "#testkit/stand/stand.ts";
import { decode } from "#protocol/documents/document.ts";
import { REMOTES } from "#protocol/documents/kinds.ts";

const bundle = process.env.HARNESS_BUNDLE;
const skip = bundle === undefined || bundle === "" ? "HARNESS_BUNDLE is not set (nix/check.nix sets it)" : (WebDriver.available() ?? false);

describe("two hubs in one client", { skip }, () => {
  const homes: StandHome[] = [];
  const tuis: ProductTui[] = [];
  const webs: WebDriver[] = [];
  after(async () => {
    for (const web of webs) {
      web.stop();
    }
    for (const tui of tuis) {
      await tui.stop();
    }
    for (const home of homes) {
      home.remove();
    }
  });

  test("the web app adds another hub by its code, works there, and has both after a reload", { timeout: 240_000 }, async () => {
    const root = bundle ?? "";
    const [first, second] = [createStandHome(), createStandHome()];
    homes.push(first, second);

    // two machines' hubs, each with a session of its own
    const one = await ProductTui.start({ bundle: root, home: first });
    const two = await ProductTui.start({ bundle: root, home: second });
    tuis.push(one, two);
    first.script([{ text: "the first hub answers" }]);
    await one.waitForText((text) => text.includes("scripted"));
    await one.type("on the first");
    await one.submit();
    await one.waitForText((text) => text.includes("the first hub answers"));
    second.script([{ text: "the second hub answers" }]);
    await two.waitForText((text) => text.includes("scripted"));
    await two.type("on the second");
    await two.submit();
    await two.waitForText((text) => text.includes("the second hub answers"));

    // the browser on the first hub's page adds the second: its address, then its one-time code
    const web = await one.web();
    webs.push(web);
    await web.waitForText((text) => text.includes("the first hub answers"));
    const other = await two.pairingLink("from-the-first");
    await web.page.getByRole("list", { name: "hubs" }).getByText("+ add").click();
    await web.page.getByRole("textbox", { name: /^Filter Add a hub/ }).fill(other.url);
    await web.page.getByRole("textbox", { name: /^Filter Add a hub/ }).press("Enter");
    await web.page.getByRole("textbox", { name: /^Filter Pairing code/ }).fill(other.code);
    await web.page.getByRole("textbox", { name: /^Filter Pairing code/ }).press("Enter");
    const otherHub = new URL(other.url).host;
    // the strip lists it; chosen, its sessions show
    await web.page.getByRole("list", { name: "hubs" }).getByText(otherHub, { exact: true }).click({ timeout: 30_000 });
    await web.waitForScreen((screen) => screen.tabs.some((tab) => tab.node === otherHub), 30_000);

    // its session answers in the browser
    await web.page.getByRole("tablist", { name: "sessions" }).getByRole("button").filter({ hasText: "project" }).last().click();
    second.script([{ text: "asked from the first hub's page" }]);
    await web.page.getByRole("textbox", { name: "Message" }).click();
    await web.keys("from the browser");
    await web.key("ctrl+enter");
    await two.waitForText((text) => text.includes("asked from the first hub's page"), 30_000);

    // the token is this client's, at the hub that served it
    const clients = layoutOf(first.dataDir).clients;
    const stores = existsSync(clients) ? readdirSync(clients) : [];
    // the `remotes` document, read through its format
    const remotes = stores.flatMap((client) => {
      const file = join(clients, client, "remotes.json");
      const decoded = existsSync(file) ? decode(REMOTES, JSON.parse(readFileSync(file, "utf8"))) : undefined;
      return decoded?.ok === true ? decoded.value.remotes : [];
    });
    assert.deepEqual(
      remotes.map((remote) => remote.name),
      [otherHub],
    );

    // a reload: both hubs again
    await web.page.reload();
    await web.page.getByRole("list", { name: "hubs" }).getByText(otherHub, { exact: true }).click({ timeout: 30_000 });
    await web.waitForScreen((screen) => screen.tabs.some((tab) => tab.node === otherHub), 30_000);
  });
});
