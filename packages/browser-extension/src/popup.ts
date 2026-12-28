// The extension's window: how the browser goes out, and the operator's two switches. With a hub,
// a switch is the hub's setting (the hub applies it, as from its panel); without one, it takes
// effect at once and lasts until a hub comes (background.ts).

import { lastFailure, type ExtensionStatus } from "#protocol/browser-extension.ts";

type View = {
  hub: "connected" | "absent";
  remote: { enabled: boolean; shown?: string };
  browser: boolean;
  webrtc: boolean;
  status: ExtensionStatus;
  restored: boolean;
  notice?: string;
};

const CONTROL: Record<string, string> = {
  not_controllable: "a policy of this machine sets the browser's proxy: harness cannot",
  controlled_by_other_extensions: "another extension sets the browser's proxy: turn it off for harness's way",
  controllable_by_this_extension: "the browser's proxy is not set yet",
};

function element(id: string): HTMLElement {
  const found = document.getElementById(id);
  if (found === null) {
    throw new Error(`popup.html has no #${id}`);
  } else {
    return found;
  }
}

function draw(view: View): void {
  element("hub").textContent = view.hub === "connected" ? "harness hub: connected" : "harness hub: not running — choices last until it starts";
  element("proxy").textContent = `proxy: ${view.remote.shown ?? "none"} · ${view.remote.enabled ? "on" : "off"}`;
  const browser = element("browser") as HTMLButtonElement;
  const webrtc = element("webrtc") as HTMLButtonElement;
  (browser.lastElementChild as HTMLElement).textContent = view.browser ? "on" : "off";
  (webrtc.lastElementChild as HTMLElement).textContent = view.webrtc ? "on" : "off";
  browser.disabled = !view.remote.enabled;
  browser.title = view.remote.enabled ? "" : "the providers' proxy is off in the hub";
  webrtc.disabled = !view.status.viaProxy;
  webrtc.title = view.status.viaProxy ? "" : "the browser does not go through the proxy";
  element("managed").textContent = [
    ...(view.hub === "connected" ? ["managed by the harness hub"] : []),
    ...(view.restored ? ["harness restored the hub's settings"] : []),
    ...(view.status.viaProxy && !view.status.webrtcStrict ? ["calls show your address"] : []),
    // the proxy failed, and works again: when (its error while it stands is a problem)
    ...(view.status.error === undefined && view.status.lastErrorAt !== undefined ? [lastFailure(view.status.lastErrorAt)] : []),
  ].join(" · ");
  element("problems").textContent = [
    ...(view.notice !== undefined ? [view.notice] : []),
    ...(view.status.controlledElsewhere !== undefined ? [CONTROL[view.status.controlledElsewhere] ?? view.status.controlledElsewhere] : []),
    ...(view.status.error !== undefined ? [view.status.error] : []),
  ].join(" · ");
}

async function ask(message: { op: "view" } | { op: "toggle"; what: "browser" | "webrtc" }): Promise<void> {
  draw((await chrome.runtime.sendMessage(message)) as View);
}

element("browser").addEventListener("click", () => void ask({ op: "toggle", what: "browser" }));
element("webrtc").addEventListener("click", () => void ask({ op: "toggle", what: "webrtc" }));
void ask({ op: "view" });
