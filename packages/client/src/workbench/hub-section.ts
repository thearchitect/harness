// A hub's settings as the panel's HUB tab shows them: the providers' proxy, the network access, the
// paired devices, its machine's macOS permissions. Pure: what the hub's status says, drawn as rows; Workbench acts on them. An address
// with a password or a token is never typed on a screen: `harness hub proxy on --stdin` takes it.

import { lastFailure } from "#protocol/browser-extension.ts";
import type { HubStatus, PermissionState } from "#protocol/hub.ts";
import { permissionLabel, permissionRowId } from "#protocol/permissions.ts";
import type { PanelItem, PanelNote } from "./panel.ts";
import { PANEL_ROW_COLUMNS } from "./panel-size.ts";

/** How an address with credentials is given: never typed on a screen nor an argument. */
export const PROXY_WITH_CREDENTIALS = "harness hub proxy on --stdin (the whole address from stdin)";

/** What a proxy's failure codes mean to the operator (proxy/dial.ts, themakers' PROTOCOL.md). */
const PROXY_PROBLEMS: Record<string, string> = {
  client_not_allowed: "the proxy refused the token",
  auth_failed: "the proxy refused the user and password",
  proxy_unreachable: "the proxy does not answer",
  proxy_refused: "the proxy refused the connection",
  proxy_invalid: "not a proxy harness knows",
  tunnel_unavailable: "the proxy does not answer",
  proxy_client_failed: "harness's own proxy client failed (the hub's log says why)",
  egress_unavailable: "the proxy's way out is down",
  connect_failed: "the proxy could not reach the provider",
};

/** Why the proxy in use fails now, in words; undefined while none is used, or it works. */
export function proxyProblem(proxy: HubStatus["providerProxy"]): string | undefined {
  const used = (proxy.enabled && proxy.url !== undefined) || proxy.system !== undefined;
  return used && proxy.problem !== undefined ? (PROXY_PROBLEMS[proxy.problem.code] ?? proxy.problem.code) : undefined;
}

/**
 * What the providers' proxy's on or off does not say: which way the connections go while it is off
 * (through the system's proxy, or straight), that it is on with no proxy given (so as when off),
 * why the proxy in use fails when it does, whether it has a token.
 */
export function providerProxyState(proxy: HubStatus["providerProxy"]): string {
  return [...proxyWay(proxy), ...proxyFailure(proxy), ...(proxy.credentials ? ["credentials set"] : [])].join(" · ");
}

function proxyWay(proxy: HubStatus["providerProxy"]): string[] {
  const asSystem = proxy.system !== undefined ? `through the system proxy ${proxy.system}` : "straight";
  return proxy.enabled && proxy.url === undefined ? [`no proxy given: ${asSystem}`] : !proxy.enabled ? [asSystem] : [];
}

function proxyFailure(proxy: HubStatus["providerProxy"]): string[] {
  const problem = proxyProblem(proxy);
  return problem !== undefined ? [`failing: ${problem}`] : [];
}

/** Who holds the browser's proxy setting instead of harness's extension, by Chrome's level of control. */
const CONTROLLED: Record<string, string> = {
  controlled_by_other_extensions: "another extension holds it",
  not_controllable: "a policy holds it",
};

/**
 * What the machine's browser tells while it runs: its own proxy without the hub's way, or failing;
 * its proxy setting held by another; Chrome's refusal or its proxy's failure, else when its proxy
 * last failed (dim); the operator's choice in the browser made without a hub.
 */
function browserUnder(proxy: HubStatus["providerProxy"]): PanelNote[] {
  const state = proxy.browserState;
  if (state === undefined) {
    return []; // not running
  } else {
    return [
      ...(!state.configured ? [{ text: "no way given: refused", tone: "error" as const }] : []),
      ...(state.failure !== undefined ? [{ text: `failing: ${PROXY_PROBLEMS[state.failure.code] ?? state.failure.code}`, tone: "error" as const }] : []),
      ...(state.controlledElsewhere !== undefined ? [{ text: CONTROLLED[state.controlledElsewhere] ?? state.controlledElsewhere, tone: "error" as const }] : []),
      ...(state.error !== undefined ? [{ text: state.error, tone: "error" as const }] : state.lastErrorAt !== undefined ? [{ text: lastFailure(state.lastErrorAt) }] : []),
      ...(state.override === true ? [{ text: "chosen in the browser" }] : []),
    ];
  }
}

/** WebRTC's switch: its own only while the browser goes through the proxy. */
function webrtcRow(proxy: HubStatus["providerProxy"]): PanelItem {
  const through = proxy.enabled && proxy.browser === true;
  const why = !proxy.enabled ? "the proxy is off" : "the browser does not go through the proxy";
  return {
    kind: "toggle",
    id: "proxy.webrtc",
    label: "webrtc",
    tone: "success",
    on: through && proxy.webrtc,
    ...(through ? (proxy.webrtc ? {} : { under: [{ text: "calls show your address" }] }) : { disabled: true, why }),
  };
}

/** A hub that has not told its status: its rows wait. */
const UNKNOWN = { disabled: true, note: "unknown", why: "the hub has not told its settings yet" } as const;

/** PROVIDERS PROXY: its address may be the system's; on and off are the operator's either way. */
export function proxyRows(status: Readonly<HubStatus> | undefined): PanelItem[] {
  if (status === undefined) {
    return [
      { kind: "toggle", id: "proxy", label: "proxy", tone: "success", on: false, ...UNKNOWN },
      { kind: "field", id: "proxy.address", label: "address", value: "", placeholder: "none", below: true, ...UNKNOWN },
      { kind: "toggle", id: "proxy.browser", label: "browser", tone: "success", on: false, ...UNKNOWN },
      { kind: "toggle", id: "proxy.webrtc", label: "webrtc", tone: "success", on: false, ...UNKNOWN },
    ];
  } else {
    const proxy = status.providerProxy;
    const system = proxy.source === "service" ? { disabled: true, note: "system", why: "the system's configuration sets the providers' proxy's address: change it there" } : {};
    const under: PanelNote[] = [...proxyWay(proxy).map((text) => ({ text })), ...proxyFailure(proxy).map((text) => ({ text, tone: "error" as const }))];
    return [
      { kind: "toggle", id: "proxy", label: "proxy", tone: "success", on: proxy.enabled, ...(under.length > 0 ? { under } : {}) },
      { kind: "field", id: "proxy.address", label: "address", value: proxy.url ?? "", placeholder: "none", below: true, ...system, ...(proxy.credentials ? { under: [{ text: "credentials set" }] } : {}) },
      {
        kind: "toggle",
        id: "proxy.browser",
        label: "browser",
        tone: "success",
        on: proxy.browser === true,
        ...(browserUnder(proxy).length > 0 ? { under: browserUnder(proxy) } : {}),
      },
      webrtcRow(proxy),
      // what goes past it: each host a field (emptied, it is removed), and one for the next
      ...(proxy.directBySystem ?? []).map((host): PanelItem => ({ kind: "field", id: `direct:system:${host}`, label: "direct", value: host, placeholder: "", below: true, disabled: true, note: "system", why: "the system's configuration sets it: change it there" })),
      ...(proxy.direct ?? []).map((host): PanelItem => ({ kind: "field", id: `direct:${host}`, label: "direct", value: host, placeholder: "empty: removed", below: true })),
      { kind: "field", id: "proxy.direct", label: "+ direct", value: "", placeholder: "host or network", below: true, under: [{ text: "private networks go direct" }] },
    ];
  }
}

/** NETWORK: read-only where the hub's service sets it. */
export function networkRows(status: Readonly<HubStatus> | undefined): PanelItem[] {
  const network = status?.network;
  const locked =
    network === undefined ? UNKNOWN : network.source === "service" ? { disabled: true, note: "system", why: "the service's configuration sets the network access: change it there" } : {};
  const waiting: PanelNote[] =
    network?.enabled === true && !network.running ? [network.problem !== undefined ? { text: `off: ${network.problem}`, tone: "error" } : { text: "starting" }] : [];
  return [
    { kind: "toggle", id: "network", label: "access", tone: "success", on: network?.enabled ?? false, ...locked, ...(waiting.length > 0 ? { under: waiting } : {}) },
    { kind: "field", id: "network.listen", label: "listen", value: network?.listen ?? "", placeholder: "none", ...locked },
    { kind: "toggle", id: "network.tls", label: "tls proxy", tone: "success", on: network?.proxy ?? false, ...locked },
    { kind: "field", id: "network.url", label: "link address", value: network?.url ?? "", placeholder: "none", below: true, ...locked },
  ];
}

function since(now: number, at: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h ago` : `${Math.floor(minutes / 1440)} days ago`;
}

/**
 * ADVANCED's `secrets`: the hub's store of secrets, which no row changes (the hub's configuration
 * and the user's keys do) — its root when this machine's key opens it, else `no key` or `failed`
 * with the reason under it in the warning tone; `unknown` from a hub that does not tell it.
 */
export function secretsRow(status: Readonly<HubStatus> | undefined): PanelItem {
  const secrets = status?.secrets;
  const row = { kind: "value" as const, id: "secrets" as const, label: "secrets", disabled: true, why: "the store of secrets is set by the hub's configuration (secrets.root) and your keys" };
  if (secrets === undefined) {
    return { ...row, value: "unknown" };
  } else if (secrets.state === "ready") {
    return { ...row, value: secrets.root };
  } else {
    return { ...row, value: secrets.state === "no-key" ? "no key" : "failed", under: [{ text: secrets.reason ?? "", tone: "warning" }] };
  }
}

/** A permission's state as its row shows it: a mark and words, in its tone. */
const PERMISSION_STATES: Record<PermissionState["state"], { value: string; tone: "success" | "error" | "warning" | "muted" }> = {
  granted: { value: "✓ granted", tone: "success" },
  denied: { value: "✗ denied", tone: "error" },
  "not-granted": { value: "✗ not granted", tone: "warning" },
  "not-asked": { value: "· not asked", tone: "muted" },
  unknown: { value: "? unknown", tone: "muted" },
};

/**
 * PERMISSIONS: a row per macOS permission of the hub's machine, in the hub's order, its state on the
 * right and why under it; Enter asks for it there (Workbench).
 */
export function permissionRows(permissions: readonly PermissionState[]): PanelItem[] {
  return permissions.map((permission): PanelItem => {
    const { value, tone } = PERMISSION_STATES[permission.state];
    const room = PANEL_ROW_COLUMNS - 1 - value.length;
    // too long for its row: an app's name kept before its "automation: ", any other cut at its end
    const whole = permissionLabel(permission);
    const label = whole.length <= room || permission.service !== "Automation" ? whole : `… ${whole.slice("automation: ".length)}`;
    return {
      kind: "state",
      id: permissionRowId(permission),
      label: label.length <= room ? label : `${label.slice(0, room - 1)}…`,
      value,
      tone,
      ...(permission.reason !== undefined ? { under: [{ text: permission.reason }] } : {}),
    };
  });
}

/** DEVICES: each opens its own screen (its new name, revoking it); adding one opens the code's. */
export function deviceRows(status: Readonly<HubStatus> | undefined, now: number): PanelItem[] {
  return [
    ...(status?.devices ?? []).map((device): PanelItem => {
      const hint = device.connected ? "connected" : device.lastSeen !== undefined ? since(now, device.lastSeen) : "never came";
      const room = PANEL_ROW_COLUMNS - 1 - hint.length;
      return { kind: "action", id: `device:${device.name}`, label: device.name.length <= room ? device.name : `${device.name.slice(0, room - 1)}…`, hint };
    }),
    { kind: "action", id: "devices.add", label: "+ add device", hint: "link, QR code", ...(status === undefined ? { disabled: true, why: UNKNOWN.why } : {}) },
  ];
}
