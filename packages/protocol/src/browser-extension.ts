// The machine's browser's extension (packages/browser-extension, docs/operations/browser.md) and its
// host (extension/browser/extension-link.ts): what they say to each other, and what decides the
// browser's way. Pure: the extension's bundle takes it as it is (no Node in it).
//
// The host calls the extension's worker: `harness.connected(state)` (its answer: the messages it
// kept while no hub was there, a JSON array), `harness.apply(state)`, `harness.ack(id)`,
// `harness.disconnected()`. The extension calls the host's binding `harnessHub(JSON)` with one
// message; every message but an answer is acknowledged.

/** The extension's id: its manifest's key decides it (the first 32 hex digits of the key's SHA-256, a–p for 0–f). */
export const EXTENSION_ID = "onhkamjmdfbmfakijcceenieebbijnbo";

/** What the hub decides of the browser's way. */
export type ExtensionState = {
  /** The providers' proxy: on, and how it is shown (without its credentials). */
  remote: { enabled: boolean; shown?: string };
  /** The machine's browser through it (the operator's switch). */
  browser: boolean;
  /** WebRTC through it too (else calls go straight, telling the machine's address). */
  webrtc: boolean;
  /** The ports of the browser's own proxy (hub/browser-proxy-main.ts). */
  ports: number[];
};

/** The operator's choice in the extension's window while no hub is there: it lasts until a hub comes. */
export type ExtensionChoice = { browser?: boolean; webrtc?: boolean };

/** How the extension found the browser's way, told at each change. */
export type ExtensionStatus = {
  /** Through the browser's own proxy (its PAC script in force). */
  viaProxy: boolean;
  /** WebRTC's direct connections off. */
  webrtcStrict: boolean;
  /** A choice of the operator's made without a hub is in force. */
  override: boolean;
  /** The proxy setting is not the extension's (another extension or a policy: its level of control). */
  controlledElsewhere?: string;
  /** Chrome refused a setting, or its proxy failed (until a request gets through it again): its words. */
  error?: string;
  /** When its proxy last failed (ms since the epoch), kept after its error went. */
  lastErrorAt?: number;
};

/** The time of the browser's proxy's last failure as the extension's window and the panel say it. */
export function lastFailure(at: number): string {
  const moment = new Date(at);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `last failure ${two(moment.getHours())}:${two(moment.getMinutes())}`;
}

/**
 * A message of the extension, numbered. `tabs`: the tab in front of the operator's last focused
 * window (none: no window), and the tabs Memory Saver discarded, by their targets; told at each
 * change of either.
 */
export type ExtensionMessage = { id: number } & (
  | { kind: "set"; browser?: boolean; webrtc?: boolean }
  | { kind: "status"; status: ExtensionStatus }
  | { kind: "ping" }
  | { kind: "tabs"; active: { targetId: string; tabId: number; windowId: number } | null; discarded: string[] }
  | { kind: "menu"; item: MenuItem; targetId: string; frameUrl?: string; pageUrl: string; selectionText?: string; linkUrl?: string; editable: boolean }
);

/** The items of the browser's menu under harness: what of the page goes to the session the operator works in. */
export const MENU_ITEMS = {
  selection: { title: "Send selection", contexts: ["selection"] },
  link: { title: "Send link", contexts: ["link"] },
  page: { title: "Send page address", contexts: ["page"] },
  visible: { title: "Send visible area", contexts: ["page"] },
  whole: { title: "Send whole page", contexts: ["page"] },
  secret: { title: "Send as a secret", contexts: ["selection", "editable"] },
} as const;

/** A secret's name as the window gives it: its page's host (`EXAMPLE_COM_SECRET`); the session makes it its own (`_2`…). */
export function secretName(pageUrl: string): string {
  let host: string;
  try {
    host = new URL(pageUrl).hostname;
  } catch {
    host = "";
  }
  const stem = host.toUpperCase().replace(/[^A-Z0-9]/g, "_").replace(/^(?=\d)/, "_");
  return stem !== "" ? `${stem}_SECRET` : "PAGE_SECRET";
}
export type MenuItem = keyof typeof MENU_ITEMS;

/**
 * What the host asks of the extension (`harness.command(json)`): a session's tabs in a group of its
 * own (`key` its caller: the same group as long as it stands), out of one, a tab loaded again in its
 * place (a discarded one: its history kept), words for the operator in its window (its badge `!`
 * until the window is opened).
 */
export type ExtensionCommand =
  | { op: "group"; key: string; targetIds: string[]; title: string; color: GroupColor }
  | { op: "ungroup"; targetIds: string[] }
  | { op: "reload"; targetId: string }
  | { op: "notice"; text: string };

/** Chrome's colors of a tab group but grey (the operator's own groups' default). */
export const GROUP_COLORS = ["blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/** A caller's group's color: the same for the same caller. */
export function groupColor(caller: string): GroupColor {
  let hash = 0;
  for (let index = 0; index < caller.length; index += 1) {
    hash = (hash * 31 + caller.charCodeAt(index)) | 0;
  }
  return GROUP_COLORS[Math.abs(hash) % GROUP_COLORS.length] as GroupColor;
}

/** A group's title: a session's name, as Chrome's tab strip has room for it. */
export function groupTitle(name: string): string {
  const line = name.replace(/\s+/g, " ").trim();
  return line.length > 30 ? `${line.slice(0, 27)}...` : line;
}

/** The way in force: the hub's, with the operator's choice made without it over it. */
export function effectiveWay(state: ExtensionState, choice: ExtensionChoice): { viaProxy: boolean; webrtcStrict: boolean } {
  const browser = choice.browser ?? state.browser;
  const webrtc = choice.webrtc ?? state.webrtc;
  const viaProxy = browser && state.remote.enabled && state.ports.length > 0;
  return { viaProxy, webrtcStrict: viaProxy && webrtc };
}

/** The port of the browser's proxy a host goes to: one host, one port (Chrome keeps few connections to one proxy). */
export function portFor(host: string, ports: readonly number[]): number {
  let hash = 0;
  for (let index = 0; index < host.length; index += 1) {
    hash = (hash * 31 + host.charCodeAt(index)) | 0;
  }
  return ports[Math.abs(hash) % ports.length] as number;
}

/** The PAC script of the way through the browser's proxy: every host to one of its ports, never DIRECT. */
export function pacScript(ports: readonly number[]): string {
  return [
    "function FindProxyForURL(url, host) {",
    `  var ports = ${JSON.stringify(ports)};`,
    "  var hash = 0;",
    "  for (var index = 0; index < host.length; index += 1) { hash = (hash * 31 + host.charCodeAt(index)) | 0; }",
    '  return "PROXY 127.0.0.1:" + ports[Math.abs(hash) % ports.length];',
    "}",
  ].join("\n");
}
