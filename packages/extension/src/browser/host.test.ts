// The browser host as a process with a real browser: the operator's tabs come back however the
// browser ended last — closed by its host, the hub's whole group told to stop (as a service's
// manager does), the host killed, the browser killed. And a close never waits for what is attached.
// Skipped without a bundle's browser (nix/check.sh and nix/check.nix give one).

import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { after, describe, test } from "node:test";
import { entry } from "#protocol/app-root.ts";
import type { HostRecord, HostRequest } from "#protocol/browsers.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { LogRecord } from "#protocol/log.ts";
import { until } from "#testkit/wait.ts";
import { watched } from "#testkit/watchdog.ts";
import { closeBrowser } from "./chrome.ts";

const manifest = process.env.HARNESS_MANIFEST;
const skip = manifest === undefined || manifest === "" ? "HARNESS_MANIFEST is not set (no bundle's browser)" : false;

const homes: string[] = [];
after(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true, maxRetries: 5 })));

type Host = { process: ChildProcess; log: LogRecord[]; request: (request: HostRequest) => Promise<unknown>; end: () => void; ended: Promise<void> };

/** A host in a group of its own, as a hub's service has one; its hub's end of the channel here. */
function startHost(home: string): Host {
  mkdirSync(layoutOf(home).run, { recursive: true }); // the hub's, there before its host
  const child = spawn(process.execPath, [entry("browser-host")], { env: { ...process.env, HARNESS_HOME: home, HARNESS_BROWSER_HEADLESS: "1" }, stdio: ["ignore", "ignore", "inherit", "pipe"], detached: true });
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
      channel.write(encodeRecord({ id, request }));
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

const launched = (host: Host): number => host.log.find((record) => record.event === "browser_launch")?.pid as number;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const page = (title: string): string => `data:text/html,<title>${title}</title>`;
const operatorTabs = async (host: Host): Promise<string> => JSON.stringify(await host.request({ op: "call", args: { caller: "test/a1", op: "tabs" } }));

const ENDS: Record<string, { end: (host: Host) => void; clean: boolean }> = {
  "its host closes it": { end: (host) => host.end(), clean: true },
  "the hub's whole group is told to stop, twice": {
    end: (host) => {
      process.kill(-(host.process.pid as number), "SIGTERM");
      process.kill(-(host.process.pid as number), "SIGTERM");
    },
    clean: true,
  },
  "the host is killed": { end: (host) => host.process.kill("SIGKILL"), clean: false },
  "the browser is killed": {
    end: (host) => {
      // on macOS its parent, the spawner, tells its end
      process.kill(launched(host), "SIGKILL");
      host.end();
    },
    clean: false,
  },
};

describe("the browser host", { skip }, () => {
  for (const [how, { end, clean }] of Object.entries(ENDS)) {
    test(`the operator's tabs come back after ${how}`, async () => {
      const home = mkdtempSync(join(tmpdir(), "hb-"));
      homes.push(home);
      const profile = layoutOf(home).browserProfile;
      const first = startHost(home);
      await first.request({ op: "open", url: page("one") });
      await first.request({ op: "open", url: page("two") });
      await until(async () => /one.*two|two.*one/.test(await operatorTabs(first)), "both tabs are open");
      // Chrome writes its session a moment after a change
      const sessions = join(profile, "Default", "Sessions");
      await until(() => readdirSync(sessions).some((file) => file.startsWith("Session_") && ["one", "two"].every((title) => readFileSync(join(sessions, file)).includes(page(title)))), "the session is written");
      const pid = launched(first);

      end(first);
      await watched(first.ended, "the host ends");
      await until(() => !alive(pid), "the browser ends with its host");
      if (clean) {
        const preferences = JSON.parse(readFileSync(join(profile, "Default", "Preferences"), "utf8")) as { profile?: { exit_type?: string } };
        assert.equal(preferences.profile?.exit_type, "Normal", "closed as Chrome closes");
      } else {
        // killed: what it left behind is enough below
      }

      const again = startHost(home);
      await again.request({ op: "open" });
      await until(async () => /one.*two|two.*one/.test(await operatorTabs(again)), "both tabs are back");
      again.end();
      await watched(again.ended, "the host opened again ends");
      assert.deepEqual(
        again.log.filter((record) => record.event === "browser_close").map((record) => record.step),
        ["asked", "ended", "detached"],
      );
    });
  }
});

test("a model that opens the browser works in the operator's window, the restored tabs in it: no window more", { skip }, async () => {
  const home = mkdtempSync(join(tmpdir(), "hb-"));
  homes.push(home);
  const first = startHost(home);
  await first.request({ op: "open", url: page("operator") });
  await until(async () => /operator/.test(await operatorTabs(first)), "the operator's tab is open");
  const sessions = join(layoutOf(home).browserProfile, "Default", "Sessions");
  await until(() => readdirSync(sessions).some((file) => file.startsWith("Session_") && readFileSync(join(sessions, file)).includes(page("operator"))), "the session is written");
  first.end();
  await watched(first.ended, "the host ends");

  // its session restored after its start: a tab made at once would come before the operator's window
  const again = startHost(home);
  const windowOf = 'const session = await context.newCDPSession(page); const { windowId } = await session.send("Browser.getWindowForTarget"); await session.detach(); return String(windowId);';
  const run = (tab?: string): Promise<unknown> => again.request({ op: "call", args: { caller: "test/a1", op: "run", script: windowOf, ...(tab !== undefined ? { tab } : {}) } });
  const own = await run();
  const theirs = JSON.stringify(await again.request({ op: "call", args: { caller: "test/a1", op: "tabs" } }));
  const operator = /(t\d+) {2}operator {2}operator/.exec(theirs)?.[1];
  assert.ok(operator !== undefined, theirs);
  assert.deepEqual(await run(operator), own, "one window");
  again.end();
  await watched(again.ended, "the host opened again ends");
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
