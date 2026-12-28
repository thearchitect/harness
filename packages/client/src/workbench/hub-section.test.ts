// The hub's settings as the panel shows them: the providers' proxy with the way it goes and why it
// fails, the network access, the devices; read-only where the system sets them; every row in the
// panel's narrowest row.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HubStatus } from "#protocol/hub.ts";
import { deviceRows, networkRows, permissionRows, providerProxyState, proxyRows, secretsRow } from "./hub-section.ts";
import type { PanelItem } from "./panel.ts";
import { PANEL_ROW_COLUMNS } from "./panel-size.ts";

const NOW = Date.UTC(2026, 10, 27, 12, 0);

function status(given: { proxy?: Partial<HubStatus["providerProxy"]>; network?: Partial<HubStatus["network"]>; devices?: HubStatus["devices"] } = {}): HubStatus {
  return {
    network: { enabled: false, listen: "127.0.0.1:8790", proxy: false, source: "settings", running: false, ...given.network },
    devices: given.devices ?? [],
    pairings: [],
    providerProxy: { enabled: false, credentials: false, source: "settings", webrtc: true, ...given.proxy },
  };
}

/** A row in words: its label and what stands on its right, its notes. */
function shown(item: PanelItem | undefined): string {
  const right = item === undefined ? "" : item.kind === "toggle" || item.kind === "radio" ? (item.on ? "on" : "off") : item.kind === "action" ? item.hint : item.value;
  return [`${item?.label}: ${right}${item?.note !== undefined ? ` (${item.note})` : ""}`, ...(item?.under ?? []).map((note) => `${note.tone === "error" ? "✗" : "·"} ${note.text}`)].join(" ");
}

/** The proxy's switch and address (its direct list has a test of its own). */
const proxy = (given: Partial<HubStatus["providerProxy"]>): string[] => proxyRows(status({ proxy: given })).slice(0, 2).map(shown);

test("ADVANCED's secrets: read-only; the root when this machine's key opens it, else why not in the warning tone", () => {
  const row = (secrets: HubStatus["secrets"]): PanelItem => secretsRow({ ...status(), ...(secrets !== undefined ? { secrets } : {}) });
  assert.equal(shown(row({ root: "~/dotfiles/secrets", state: "ready" })), "secrets: ~/dotfiles/secrets");
  const none = row({ root: "~/.harness", state: "no-key", reason: "no id_* key in ~/.ssh" });
  assert.equal(shown(none), "secrets: no key · no id_* key in ~/.ssh");
  assert.equal(none.under?.[0]?.tone, "warning");
  assert.equal(shown(row({ root: "~/.harness", state: "failed", reason: "cage: not found" })), "secrets: failed · cage: not found");
  assert.equal(shown(row(undefined)), "secrets: unknown");
  assert.equal(none.disabled, true);
  assert.match(none.why ?? "", /secrets\.root/);
});

test("the browser's switch says when the running browser's own proxy has no way, or fails", () => {
  const browser = (given: Partial<HubStatus["providerProxy"]>): string => shown(proxyRows(status({ proxy: given }))[2]);
  assert.deepEqual(
    [{}, { browser: true }, { browser: true, browserState: { configured: true } }, { browser: true, browserState: { configured: false } }, { browser: true, browserState: { configured: true, failure: { code: "proxy_unreachable", at: 1 } } }].map(browser),
    ["browser: off", "browser: on", "browser: on", "browser: on ✗ no way given: refused", "browser: on ✗ failing: the proxy does not answer"],
  );
});

test("the browser's state from its extension: its proxy setting held elsewhere, Chrome's refusal, a choice made in it without a hub", () => {
  const browser = (state: NonNullable<HubStatus["providerProxy"]["browserState"]>): string => shown(proxyRows(status({ proxy: { enabled: true, browser: true, browserState: state } }))[2]);
  assert.deepEqual(
    [
      { configured: true, viaProxy: false, controlledElsewhere: "controlled_by_other_extensions" },
      { configured: true, viaProxy: false, controlledElsewhere: "not_controllable" },
      { configured: true, viaProxy: false, error: "refused" },
      { configured: true, viaProxy: true, override: true },
    ].map(browser),
    ["browser: on ✗ another extension holds it", "browser: on ✗ a policy holds it", "browser: on ✗ refused", "browser: on · chosen in the browser"],
  );
});

test("the browser's proxy's failure: its error while it stands, then when it was, dim", () => {
  const browser = (state: NonNullable<HubStatus["providerProxy"]["browserState"]>): string => shown(proxyRows(status({ proxy: { enabled: true, browser: true, browserState: state } }))[2]);
  // the local time of the window's machine, whatever its zone
  const at = new Date(2026, 11, 28, 8, 55).getTime();
  assert.deepEqual(
    [
      { configured: true, viaProxy: true, error: "net::ERR_TUNNEL_CONNECTION_FAILED", lastErrorAt: at },
      { configured: true, viaProxy: true, lastErrorAt: at },
    ].map(browser),
    ["browser: on ✗ net::ERR_TUNNEL_CONNECTION_FAILED", "browser: on · last failure 08:55"],
  );
});

test("webrtc: its own only while the browser goes through the proxy; off, calls show the address", () => {
  const webrtc = (given: Partial<HubStatus["providerProxy"]>): [string, boolean] => {
    const row = proxyRows(status({ proxy: given }))[3];
    return [shown(row), row?.disabled === true];
  };
  assert.deepEqual(
    [{}, { enabled: true }, { enabled: true, browser: true }, { enabled: true, browser: true, webrtc: false }, { browser: true, webrtc: false }].map(webrtc),
    [
      ["webrtc: off", true],
      ["webrtc: off", true],
      ["webrtc: on", false],
      ["webrtc: off · calls show your address", false],
      ["webrtc: off", true],
    ],
  );
});

test("the direct list: the system's hosts read-only, the operator's as fields, one for the next", () => {
  const rows = proxyRows(status({ proxy: { direct: ["db.example.com"], directBySystem: ["*.infra.example.com"] } })).slice(4);
  assert.deepEqual(rows.map((row) => [row.id, shown(row), row.disabled === true]), [
    ["direct:system:*.infra.example.com", "direct: *.infra.example.com (system)", true],
    ["direct:db.example.com", "direct: db.example.com", false],
    ["proxy.direct", "+ direct:  · private networks go direct", false],
  ]);
});

test("the providers' proxy: the way it goes while off, none given, working, failing", () => {
  assert.deepEqual(proxy({}), ["proxy: off · straight", "address: "]);
  assert.deepEqual(proxy({ system: "http://proxy.corp:3128", problem: { code: "proxy_unreachable", at: 1 } }), ["proxy: off · through the system proxy http://proxy.corp:3128 ✗ failing: the proxy does not answer", "address: "]);
  assert.deepEqual(proxy({ enabled: true }), ["proxy: on · no proxy given: straight", "address: "]);
  assert.deepEqual(proxy({ enabled: true, url: "socks5://127.0.0.1:1080" }), ["proxy: on", "address: socks5://127.0.0.1:1080"]);
  assert.deepEqual(proxy({ enabled: true, url: "themakers-proxy+https://proxy.example", credentials: true, problem: { code: "client_not_allowed", at: 1 } }), [
    "proxy: on ✗ failing: the proxy refused the token",
    "address: themakers-proxy+https://proxy.example · credentials set",
  ]);
});

test("`harness hub proxy` says the same in one line", () => {
  assert.equal(providerProxyState(status({ proxy: { credentials: true, url: "socks5://h:1" } }).providerProxy), "straight · credentials set");
  assert.equal(providerProxyState(status({ proxy: { enabled: true, url: "socks5://h:1", problem: { code: "proxy_client_failed", at: 1 } } }).providerProxy), "failing: harness's own proxy client failed (the hub's log says why)");
});

test("set by the system: the proxy's address and the whole network are read-only and say where to change them; the proxy's switch stays", () => {
  const [toggle, address] = proxyRows(status({ proxy: { url: "socks5://h:1", source: "service" } }));
  assert.equal(toggle?.disabled, undefined);
  assert.deepEqual([address?.disabled, address?.note], [true, "system"]);
  assert.match(address?.why ?? "", /change it there/);
  const network = networkRows(status({ network: { source: "service" } }));
  assert.ok(network.every((row) => row.disabled === true && row.note === "system" && /change it there/.test(row.why ?? "")));
});

test("the network on but not running: starting, or why it is off", () => {
  assert.equal(shown(networkRows(status({ network: { enabled: true } }))[0]), "access: on · starting");
  assert.equal(shown(networkRows(status({ network: { enabled: true, problem: "address in use" } }))[0]), "access: on ✗ off: address in use");
  assert.equal(shown(networkRows(status({ network: { enabled: true, running: true } }))[0]), "access: on");
});

test("devices: connected, seen when, never; adding one is last", () => {
  const device = { created: NOW, connected: false };
  const rows = deviceRows(status({ devices: [{ ...device, name: "phone", connected: true }, { ...device, name: "tablet", lastSeen: NOW - 120_000 }, { ...device, name: "old" }] }), NOW);
  assert.deepEqual(rows.map(shown), ["phone: connected", "tablet: 2 min ago", "old: never came", "+ add device: link, QR code"]);
  assert.deepEqual(rows.map((row) => row.id), ["device:phone", "device:tablet", "device:old", "devices.add"]);
});

test("PERMISSIONS: a row per permission in the hub's order, its state whole in its tone, why under it; a label longer than the row's room cut", () => {
  const rows = permissionRows([
    { service: "FullDiskAccess", state: "not-granted" },
    { service: "AppManagement", state: "unknown", reason: "needs full disk access" },
    { service: "ScreenCapture", state: "granted" },
    { service: "Camera", state: "denied", reason: "restricted by a configuration profile" },
    { service: "Microphone", state: "not-asked" },
    { service: "Automation", target: "com.apple.systemevents", name: "System Events", state: "granted" },
    { service: "Automation", target: "org.example.long", name: "An Application With A Very Long Name", state: "denied" },
    { service: "Automation", state: "unknown", reason: "needs full disk access" },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.id, shown(row), row.kind === "state" ? row.tone : ""]),
    [
      ["permissions.FullDiskAccess", "full disk acc…: ✗ not granted", "warning"],
      ["permissions.AppManagement", "app management: ? unknown · needs full disk access", "muted"],
      ["permissions.ScreenCapture", "screen recording: ✓ granted", "success"],
      ["permissions.Camera", "camera: ✗ denied · restricted by a configuration profile", "error"],
      ["permissions.Microphone", "microphone: · not asked", "muted"],
      ["permissions.automation.com.apple.systemevents", "… System Events: ✓ granted", "success"],
      ["permissions.automation.org.example.long", "… An Application W…: ✗ denied", "error"],
      ["permissions.automation", "… other apps: ? unknown · needs full disk access", "muted"],
    ],
  );
  for (const row of rows) {
    const width = [...`${row.label} ${row.kind === "state" ? row.value : ""}`].length;
    assert.ok(width <= PANEL_ROW_COLUMNS, `"${row.label}" takes ${width} columns`);
  }
});

test("every row fits the panel's narrowest row, a hub that told nothing yet and long names included", () => {
  const long = { name: "the living room's second tablet", created: NOW, connected: false, lastSeen: NOW - 300 * 86_400_000 };
  for (const given of [undefined, status({ devices: [long] }), status({ network: { source: "service" }, proxy: { source: "service", url: "socks5://a-long-host.example.com:1080" } })]) {
    for (const row of [...proxyRows(given), ...networkRows(given), ...deviceRows(given, NOW)]) {
      const right = [
        row.kind === "toggle" ? "━━○ off" : row.kind === "action" ? row.hint : row.kind === "field" && row.below !== true ? row.value : "",
        row.note ?? "",
      ].filter((part) => part !== "").join(" ");
      const width = [...`${row.label} ${right}`].length;
      assert.ok(width <= PANEL_ROW_COLUMNS, `"${row.label} ${right}" takes ${width} columns`);
    }
  }
});
