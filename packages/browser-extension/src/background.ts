// harness's extension of the machine's browser (docs/operations/browser.md): it sets the browser's
// way out as the hub decides — through the browser's own proxy (a PAC script of its ports, never
// DIRECT) or Chrome's own way — and WebRTC with it, and tells the hub what came of it. The hub
// reaches it through the browser's host (extension/browser/extension-link.ts), which attaches to
// this worker: protocol/browser-extension.ts. Without a hub the last way it gave stays in force; the
// operator may choose another in the extension's window, until a hub comes again.
//
// The order of a change: towards the proxy, WebRTC is made strict first, then the way; away from
// it, the way first, then WebRTC — nothing ever goes past the proxy while one is chosen.

import { effectiveWay, pacScript, type ExtensionChoice, type ExtensionMessage, type ExtensionState, type ExtensionStatus } from "#protocol/browser-extension.ts";

/** Messages kept while no hub is there: the newest, at most. */
const QUEUE_LIMIT = 200;
/** How long the hub has to acknowledge a message before it is taken for gone (a product's wait: the window says so). */
const ACK_LIMIT_MS = 1000;

type Outgoing = ExtensionMessage extends infer M ? (M extends { id: number } ? Omit<M, "id"> : never) : never;
type View = {
  hub: "connected" | "absent";
  remote: ExtensionState["remote"];
  browser: boolean;
  webrtc: boolean;
  status: ExtensionStatus;
  restored: boolean;
};

const queue: ExtensionMessage[] = [];
let dropped = 0;
let counter = 0;
/** A hub's host is attached and said so (`connected`), until it says otherwise or does not answer. */
let linked = false;
const waiting = new Map<number, (acked: boolean) => void>();
let status: ExtensionStatus = { viaProxy: false, webrtcStrict: false, override: false };
/** The changes of the way, one after another. */
let applying: Promise<void> = Promise.resolve();

function send(message: Outgoing): number {
  counter += 1;
  const record = { id: counter, ...message } as ExtensionMessage;
  const binding = (globalThis as { harnessHub?: (payload: string) => void }).harnessHub;
  if (linked && binding !== undefined) {
    binding(JSON.stringify(record));
  } else if (message.kind === "ping") {
    // nobody to ask: its answer is no
  } else {
    queue.push(record);
    while (queue.length > QUEUE_LIMIT) {
      queue.shift();
      dropped += 1;
    }
  }
  return counter;
}

/** A message the hub must acknowledge: false when it does not, in its time. */
function ask(message: Outgoing): Promise<boolean> {
  if (!linked) {
    return Promise.resolve(false);
  } else {
    const id = send(message);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        linked = false; // its host went without a word
        resolve(false);
      }, ACK_LIMIT_MS);
      waiting.set(id, (acked) => {
        clearTimeout(timer);
        resolve(acked);
      });
    });
  }
}

async function hubState(): Promise<ExtensionState | undefined> {
  return (await chrome.storage.local.get("state")).state as ExtensionState | undefined;
}

async function choice(): Promise<ExtensionChoice> {
  // kept in the extension's own storage: a hub reloads the extension as it links (extension-link.ts)
  return ((await chrome.storage.local.get("choice")).choice as ExtensionChoice | undefined) ?? {};
}

/** The way as the hub's state and the operator's choice say, set in its order; the hub told what came of it. */
function apply(): Promise<void> {
  applying = applying.then(async () => {
    const state = await hubState();
    if (state === undefined) {
      return; // no hub ever: the launch's own way (the browser's proxy) stays
    } else {
      const chosen = await choice();
      const way = effectiveWay(state, chosen);
      let error: string | undefined;
      try {
        if (way.viaProxy) {
          await setWebrtc(way.webrtcStrict);
          await chrome.proxy.settings.set({ value: { mode: "pac_script", pacScript: { data: pacScript(state.ports), mandatory: true } }, scope: "regular" });
        } else {
          await chrome.proxy.settings.set({ value: { mode: "system" }, scope: "regular" });
          await setWebrtc(false);
        }
      } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure);
      }
      const control = (await chrome.proxy.settings.get({})).levelOfControl;
      status = {
        viaProxy: way.viaProxy && control === "controlled_by_this_extension",
        webrtcStrict: way.webrtcStrict,
        override: chosen.browser !== undefined || chosen.webrtc !== undefined,
        // Chrome's own way is no matter of control; the proxy's is
        ...(way.viaProxy && control !== "controlled_by_this_extension" ? { controlledElsewhere: control } : {}),
        ...(error !== undefined ? { error } : {}),
      };
      await badge();
      send({ kind: "status", status });
    }
  });
  return applying;
}

async function setWebrtc(strict: boolean): Promise<void> {
  await chrome.privacy.network.webRTCIPHandlingPolicy.set({ value: strict ? "disable_non_proxied_udp" : "default", scope: "regular" });
}

/** Empty: Chrome's own way; `on`: through the proxy; `!`: a problem (its words in the window). */
async function badge(): Promise<void> {
  const problem = status.controlledElsewhere !== undefined || status.error !== undefined;
  await chrome.action.setBadgeText({ text: problem ? "!" : status.viaProxy ? "on" : "" });
  await chrome.action.setBadgeBackgroundColor({ color: problem ? "#d33" : "#2a7" });
}

async function view(): Promise<View> {
  const hub = (await ask({ kind: "ping" })) ? "connected" : "absent";
  const state = await hubState();
  const chosen = await choice();
  const restored = (await chrome.storage.local.get("restored")).restored === true;
  await chrome.storage.local.remove("restored");
  return {
    hub,
    remote: state?.remote ?? { enabled: false },
    browser: chosen.browser ?? state?.browser ?? false,
    webrtc: chosen.webrtc ?? state?.webrtc ?? true,
    status,
    restored,
  };
}

/** The operator's switch in the window: with a hub, the hub's setting (it applies it); without one, at once, until a hub comes. */
async function toggle(what: "browser" | "webrtc"): Promise<View> {
  const now = await view();
  const value = !now[what];
  if (now.hub === "connected") {
    await ask({ kind: "set", [what]: value });
  } else {
    await chrome.storage.local.set({ choice: { ...(await choice()), [what]: value } });
    await apply();
  }
  return view();
}

/** What the host calls (protocol/browser-extension.ts). */
const harness = {
  /** A hub's host attached: its state taken, the operator's choice without it dropped; what was kept for it. */
  async connected(state: string): Promise<string> {
    linked = true;
    const chosen = await choice();
    if (chosen.browser !== undefined || chosen.webrtc !== undefined) {
      await chrome.storage.local.set({ restored: true });
    } else {
      // nothing chosen meanwhile
    }
    await chrome.storage.local.remove("choice");
    await chrome.storage.local.set({ state: JSON.parse(state) as ExtensionState });
    const kept = queue.splice(0);
    const lost = dropped;
    dropped = 0;
    await apply();
    return JSON.stringify({ kept, dropped: lost });
  },
  async apply(state: string): Promise<void> {
    await chrome.storage.local.set({ state: JSON.parse(state) as ExtensionState });
    await apply();
  },
  ack(id: number): void {
    waiting.get(id)?.(true);
    waiting.delete(id);
  },
  disconnected(): void {
    linked = false;
  },
};
(globalThis as { harness?: typeof harness }).harness = harness;

chrome.runtime.onMessage.addListener((message, _sender, respond) => {
  const asked = message as { op: "view" } | { op: "toggle"; what: "browser" | "webrtc" };
  void (asked.op === "view" ? view() : toggle(asked.what)).then(respond);
  return true; // answered later
});

// another extension or a policy took the proxy setting, or gave it back
chrome.proxy.settings.onChange.addListener(() => void apply());
chrome.proxy.onProxyError.addListener((details) => {
  if (details.fatal) {
    status = { ...status, error: details.error };
    void badge();
    send({ kind: "status", status });
  } else {
    // a page's own failure
  }
});

// a worker started again (Chrome stops an idle one): the way as it was
void apply();
