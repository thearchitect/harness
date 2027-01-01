// The browser host as a process with a real browser, held by its holder: the browser outlives its host
// however the host ends — its hub's channel closed, the hub's whole group told to stop (as a service's
// manager does), the host killed — with its tabs and their pages as they were, the models' tabs
// gone, and the next host works in it. The browser itself ending ends its holder; the next host
// opens it again with the operator's tabs. And a close never waits for what is attached.
// Skipped without a bundle's browser (nix/check.sh and nix/check.nix give one).

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { after, describe, test } from "node:test";
import { entry } from "#protocol/app-root.ts";
import type { HostRecord, HostRequest } from "#protocol/browsers.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { LogRecord } from "#protocol/log.ts";
import { readLogs } from "#hub/log-files.ts";
import { bundledBin } from "#testkit/capture/rasterize.ts";
import YAML from "yaml";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { Chrome, closeBrowser } from "./chrome.ts";
import { connectHolder } from "./holder.ts";
import { holderPlace, readPid } from "./holder-place.ts";
import { EXTENSION_ID } from "#protocol/browser-extension.ts";

const manifest = process.env.HARNESS_MANIFEST;
const skip = manifest === undefined || manifest === "" || bundledBin("browserHolder") === undefined ? "HARNESS_MANIFEST is not set (no bundle's browser and holder)" : false;

const homes: string[] = [];
after(() => {
  for (const home of homes) {
    const holder = readPid(holderPlace(home).holderPid);
    if (holder !== undefined && alive(holder)) {
      process.kill(holder, "SIGKILL"); // its Chrome ends with its pipe
    } else {
      // ended with its browser
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
});

type Host = { process: ChildProcess; log: LogRecord[]; request: (request: HostRequest) => Promise<unknown>; end: () => void; ended: Promise<void> };

/** A host in a group of its own, as a hub's service has one; its hub's end of the channel here. */
function startHost(home: string): Host {
  mkdirSync(layoutOf(home).run, { recursive: true }); // the hub's, there before its host
  const env = { ...process.env, HARNESS_HOME: home, HARNESS_BROWSER_HEADLESS: "1", HARNESS_BROWSER_SCOPE: "session", HARNESS_BROWSER_HOLDER: bundledBin("browserHolder") };
  const child = spawn(process.execPath, [entry("browser-host")], { env, stdio: ["ignore", "ignore", "inherit", "pipe"], detached: true });
  const channel = child.stdio[3] as Duplex;
  channel.on("error", () => undefined); // a killed host's
  const log: LogRecord[] = [];
  const answers = new Map<number, (record: HostRecord) => void>();
  const decoder = new LineDecoder();
  channel.on("data", (chunk: Buffer) => {
    for (const line of decoder.push(chunk)) {
      const decoded = decodeRecord(line);
      const record = decoded.ok ? (decoded.record as HostRecord) : undefined;
      if (record !== undefined && "log" in record) {
        log.push(record.log);
      } else if (record !== undefined && "id" in record) {
        answers.get(record.id)?.(record);
      } else {
        // the browser's state, or no record
      }
    }
  });
  let counter = 0;
  return {
    process: child,
    log,
    request: (request) => {
      counter += 1;
      const id = counter;
      channel.write(encodeRecord({ id, request, proxies: { session: "http://127.0.0.1:9", way: { remote: { enabled: true, shown: "socks5://127.0.0.1:9" }, browser: false, webrtc: true } } }));
      return watched(
        new Promise((resolve, reject) => {
          answers.set(id, (record) => ("ok" in record && record.ok ? resolve(record.data) : reject(new Error(JSON.stringify(record)))));
          child.once("close", (code) => reject(new Error(`the host ended (${String(code)}) before its answer`)));
        }),
        `the host's answer to ${request.op}`,
      );
    },
    end: () => channel.end(),
    ended: new Promise((resolve) => child.once("close", () => resolve())),
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const page = (title: string): string => `data:text/html,<title>${title}</title>`;
const tabsOf = async (host: Host): Promise<string> => JSON.stringify(await host.request({ op: "call", args: { caller: "test/a1", op: "tabs" } }));
/** The tabs as the answer lists them (its YAML). */
const tabRows = async (host: Host): Promise<{ id: string; owner: string; title: string }[]> => {
  const answer = ((await host.request({ op: "call", args: { caller: "test/a1", op: "tabs" } })) as { content: { text?: string }[] }).content;
  const parsed = YAML.parse(answer.map((block) => block.text ?? "").join("\n")) as { tabs?: { id: string; owner: string; title: string }[] } | string;
  return typeof parsed === "object" && parsed !== null ? (parsed.tabs ?? []) : [];
};
/** The operator's tab of that title, once its page has told its title. */
const operatorTab = async (host: Host, title: string): Promise<string> => {
  let found: string | undefined;
  await until(async () => {
    found = (await tabRows(host)).find((tab) => tab.owner === "operator" && tab.title === title)?.id;
    return found !== undefined;
  }, `the operator's tab ${title}`);
  return found as string;
};

const ENDS: Record<string, (host: Host) => void> = {
  "its hub's channel closes": (host) => host.end(),
  "the hub's whole group is told to stop, twice": (host) => {
    process.kill(-(host.process.pid as number), "SIGTERM");
    process.kill(-(host.process.pid as number), "SIGTERM");
  },
  "the host is killed": (host) => host.process.kill("SIGKILL"),
};

describe("the browser outlives its host", { skip }, () => {
  for (const [how, end] of Object.entries(ENDS)) {
    test(`after ${how}: the same browser, its page as it was, the models' tabs gone; the next host works in it`, async () => {
      const home = mkdtempSync(join(tmpdir(), "hb-"));
      homes.push(home);
      const place = holderPlace(home);
      const first = startHost(home);
      await first.request({ op: "open", url: page("one") });
      await until(async () => /one/.test(await tabsOf(first)), "the operator's tab is open");
      const one = await operatorTab(first, "one");
      // a page's own state, which a reload would lose
      await first.request({ op: "call", args: { caller: "test/a1", op: "run", tab: one, script: "await page.evaluate(\"window.kept = 'still here'\"); return '';" } });
      // a model's tab of its own
      await first.request({ op: "call", args: { caller: "test/a1", op: "run", url: page("the model's"), script: "return '';" } });
      await until(() => readFileSync(place.modelTabs, "utf8").trim() !== "", "the model's tab is noted");
      const chrome = readPid(place.chromePid) as number;

      end(first);
      await watched(first.ended, "the host ends");
      assert.ok(alive(chrome), "the browser runs on");

      const again = startHost(home);
      await again.request({ op: "adopt" });
      assert.equal(readPid(place.chromePid), chrome, "the same browser");
      await until(async () => !/the model's/.test(await tabsOf(again)), "the model's tab is gone");
      const kept = JSON.stringify(await again.request({ op: "call", args: { caller: "test/a2", op: "run", tab: await operatorTab(again, "one"), script: "return await page.evaluate('String(window.kept)');" } }));
      assert.match(kept, /still here/, "not reloaded");
      again.end();
      await watched(again.ended, "the host opened again ends");
      assert.ok(alive(chrome), "the browser runs on again");
      assert.ok(!existsSync(place.hubSession), "the host let go in order");
    });
  }

  test("the browser ended: its holder ends with it and its run directory goes; a model opens it again, in the operator's window with the tabs it restores", async () => {
    const home = mkdtempSync(join(tmpdir(), "hb-"));
    homes.push(home);
    const place = holderPlace(home);
    const first = startHost(home);
    await first.request({ op: "open", url: page("one") });
    const sessions = join(layoutOf(home).browserProfile, "Default", "Sessions");
    await until(() => existsSync(sessions) && readdirSync(sessions).some((file) => file.startsWith("Session_") && readFileSync(join(sessions, file)).includes(page("one"))), "the session is written");
    const holder = readPid(place.holderPid) as number;
    process.kill(readPid(place.chromePid) as number, "SIGKILL");
    await until(() => !alive(holder), "the holder ends with its browser");
    assert.ok(!existsSync(place.dir), "its run directory is gone");
    const logged = readLogs(layoutOf(home).log, { sources: ["browser-holder"] }).map((record) => record.event);
    assert.deepEqual(logged.filter((event) => ["holder_start", "chrome_start", "chrome_exit", "holder_end"].includes(event)), ["holder_start", "chrome_start", "chrome_exit", "holder_end"]);
    first.end();
    await watched(first.ended, "the host ends");

    // its session restored after its start: a tab made at once would come before the operator's window
    const again = startHost(home);
    const windowOf = 'const session = await context.newCDPSession(page); const { windowId } = await session.send("Browser.getWindowForTarget"); await session.detach(); return String(windowId);';
    const run = (tab?: string): Promise<unknown> => again.request({ op: "call", args: { caller: "test/a1", op: "run", script: windowOf, ...(tab !== undefined ? { tab } : {}) } });
    const own = await run();
    await until(async () => /one/.test(await tabsOf(again)), "the tab is back");
    assert.deepEqual(await run(await operatorTab(again, "one")), own, "one window");
    again.end();
    await watched(again.ended, "the host opened again ends");
  });

  test("a host of another harness: the browser's proxy of the one before gives way to its own, on the same ports; the browser stays", async () => {
    const home = mkdtempSync(join(tmpdir(), "hb-"));
    homes.push(home);
    const place = holderPlace(home);
    const first = startHost(home);
    await first.request({ op: "open", url: page("one") });
    const proxies = (): number[] => readLogs(layoutOf(home).log, { sources: ["browser-holder"] }).filter((record) => record.event === "proxy_start").map((record) => record.proxy as number);
    await until(() => proxies().length === 1, "its proxy runs");
    first.end();
    await watched(first.ended, "the host ends");
    // what an earlier harness wrote: another command (the same program here, told so twice)
    const own = readFileSync(place.proxyCommand, "utf8");
    writeFileSync(place.proxyCommand, `${own}--dir\0${place.dir}\0`);
    const ports = readFileSync(place.ports, "utf8");
    const chrome = readPid(place.chromePid);

    const again = startHost(home);
    await again.request({ op: "adopt" });
    await until(() => proxies().length === 2, "a new proxy runs");
    assert.equal(readFileSync(place.proxyCommand, "utf8"), own, "this harness's command");
    assert.equal(readFileSync(place.ports, "utf8"), ports, "the same ports");
    assert.equal(readPid(place.chromePid), chrome, "the same browser");
    assert.ok(again.log.some((record) => record.event === "browser_proxy_replaced"));
    again.end();
    await watched(again.ended, "the host ends again");
  });

  test("a host killed in the middle of a model's call on the operator's tab: the next host takes its session away and works in that tab", async () => {
    const home = mkdtempSync(join(tmpdir(), "hb-"));
    homes.push(home);
    const first = startHost(home);
    await first.request({ op: "open", url: page("busy") });
    await until(async () => /busy/.test(await tabsOf(first)), "the operator's tab is open");
    const busy = await operatorTab(first, "busy");
    const call = first.request({ op: "call", args: { caller: "test/a1", op: "run", tab: busy, script: "await new Promise(() => undefined);" } });
    call.catch(() => undefined); // its host is killed below
    await until(() => first.log.some((record) => record.event === "tab_attached"), "the model is attached to the tab");
    first.process.kill("SIGKILL");
    await watched(first.ended, "the host ends");

    const again = startHost(home);
    await again.request({ op: "adopt" });
    assert.ok(again.log.some((record) => record.event === "browser_session_left"), "the session left behind is taken away");
    const answer = JSON.stringify(await again.request({ op: "call", args: { caller: "test/a2", op: "run", tab: await operatorTab(again, "busy"), script: "return await page.title();" } }));
    assert.match(answer, /busy/);
    again.end();
    await watched(again.ended, "the host opened again ends");
  });
});

describe("the extension's window without a hub", { skip }, () => {
  test("its switch takes effect at once, and lasts until a hub comes: the hub's way back, and the window says so", async () => {
    const home = mkdtempSync(join(tmpdir(), "hb-"));
    homes.push(home);
    const first = startHost(home);
    await first.request({ op: "open", url: page("one") });
    await until(() => first.log.some((record) => record.event === "browser_extension_status"), "the extension told its way");
    first.end();
    await watched(first.ended, "the host ends");

    // the operator in the extension's window, no hub: through the holder's socket, as a page of the browser
    const popup = async (act: string): Promise<Record<string, string>> => {
      const socket = await connectHolder(holderPlace(home));
      assert.ok(socket !== undefined, "the browser runs");
      const chrome = Chrome.attach(socket, undefined);
      try {
        const { targetId } = (await chrome.send("Target.createTarget", { url: `chrome-extension://${EXTENSION_ID}/popup.html` })) as { targetId: string };
        const { sessionId } = (await chrome.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
        const read = async (): Promise<Record<string, string>> => {
          const answer = (await chrome.send("Runtime.evaluate", { expression: "JSON.stringify(Object.fromEntries([...document.querySelectorAll('[id]')].map((node) => [node.id, node.textContent])))", returnByValue: true }, sessionId)) as { result: { value: string } };
          return JSON.parse(answer.result.value) as Record<string, string>;
        };
        await until(async () => ((await read()).hub ?? "") !== "", "the window drew");
        const before = await read();
        if (act !== "") {
          await chrome.send("Runtime.evaluate", { expression: act }, sessionId);
          await until(async () => (await read()).browser !== before.browser, "the window drew the change");
        } else {
          // only read
        }
        const after = await read();
        await chrome.send("Target.closeTarget", { targetId });
        return after;
      } finally {
        await chrome.release();
      }
    };
    const alone = await popup("document.getElementById('browser').click()");
    assert.match(alone.hub ?? "", /not running/);
    assert.match(alone.browser ?? "", /on$/, "chosen at once");

    const again = startHost(home);
    await again.request({ op: "adopt" });
    await until(() => again.log.some((record) => record.event === "browser_extension_connected"), "the extension is linked again");
    await until(() => again.log.some((record) => record.event === "browser_extension_status" && record.override === false && record.viaProxy === false), "the hub's way back");
    again.end();
    await watched(again.ended, "the host ends again");
    const back = await popup("");
    assert.match(back.browser ?? "", /off$/);
    assert.match(back.managed ?? "", /restored the hub's settings/);
  });
});

test("a close tells Chrome first: an attachment that never lets go does not keep it open", async () => {
  const steps: unknown[] = [];
  let ended = false;
  const chrome = {
    close: async () => {
      ended = true;
    },
  };
  let letGo = (): void => undefined;
  const link = { close: () => new Promise<void>((resolve) => (letGo = resolve)) };
  const closing = closeBrowser("the profile", chrome, link, { log: (_level, _event, fields) => steps.push(fields.step) });
  await until(() => steps.includes("ended"), "the browser ends");
  assert.deepEqual([ended, steps], [true, ["asked", "ended"]]);
  letGo();
  await watched(closing, "the close");
  assert.deepEqual(steps, ["asked", "ended", "detached"]);
});
