// The browser's way as the extension decides it (protocol/browser-extension.ts): through the proxy only
// with the operator's switch and the proxy on; WebRTC strict only then; the PAC script spreads hosts
// over the proxy's ports and never goes DIRECT; the extension's id is its key's.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { appPath } from "./app-root.ts";
import { effectiveWay, EXTENSION_ID, lastFailure, pacScript, portFor, type ExtensionState } from "./browser-extension.ts";

const STATE: ExtensionState = { remote: { enabled: true, shown: "socks5://127.0.0.1:1080" }, browser: true, webrtc: true, ports: [1001, 1002, 1003] };

test("the way: through the proxy with the switch and the proxy on; WebRTC strict only then; the operator's choice without a hub over the hub's", () => {
  assert.deepEqual(effectiveWay(STATE, {}), { viaProxy: true, webrtcStrict: true });
  assert.deepEqual(effectiveWay({ ...STATE, webrtc: false }, {}), { viaProxy: true, webrtcStrict: false });
  assert.deepEqual(effectiveWay({ ...STATE, browser: false }, {}), { viaProxy: false, webrtcStrict: false });
  assert.deepEqual(effectiveWay({ ...STATE, remote: { enabled: false } }, {}), { viaProxy: false, webrtcStrict: false });
  assert.deepEqual(effectiveWay({ ...STATE, ports: [] }, {}), { viaProxy: false, webrtcStrict: false });
  assert.deepEqual(effectiveWay({ ...STATE, browser: false }, { browser: true }), { viaProxy: true, webrtcStrict: true });
  assert.deepEqual(effectiveWay(STATE, { webrtc: false }), { viaProxy: true, webrtcStrict: false });
});

test("the PAC script: each host to one of the ports, as portFor says, never DIRECT", () => {
  const script = pacScript(STATE.ports);
  assert.doesNotMatch(script, /DIRECT/);
  const find = (host: string): string => runInNewContext(`${script}\nFindProxyForURL("https://" + host + "/", host)`, { host }) as string;
  const hosts = ["example.com", "a.example.com", "api.anthropic.com", "x", "127.0.0.1", ""];
  for (const host of hosts) {
    assert.equal(find(host), `PROXY 127.0.0.1:${portFor(host, STATE.ports)}`);
  }
  assert.ok(new Set(Array.from({ length: 50 }, (_, index) => portFor(`host-${index}.test`, STATE.ports))).size === STATE.ports.length, "every port used");
});

test("the proxy's last failure: its local time, in hours and minutes", () => {
  assert.equal(lastFailure(new Date(2026, 11, 28, 8, 5, 59).getTime()), "last failure 08:05");
  assert.equal(lastFailure(new Date(2026, 11, 28, 23, 55).getTime()), "last failure 23:55");
});

test("the extension's id is its manifest's key's", () => {
  const manifest = JSON.parse(readFileSync(join(appPath("packages", "browser-extension", "src"), "manifest.json"), "utf8")) as { key: string };
  const digest = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  assert.equal([...digest].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join(""), EXTENSION_ID);
});
