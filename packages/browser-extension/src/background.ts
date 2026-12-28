// harness's extension of the machine's browser (docs/operations/browser.md): it sets the browser's
// way out as the hub decides — through the browser's own proxy (a PAC script of its ports, never
// DIRECT) or Chrome's own way — and WebRTC with it, and tells the hub what came of it. The hub
// reaches it through the browser's host (extension/browser/extension-link.ts), which attaches to
// this worker: protocol/browser-extension.ts. Without a hub the last way it gave stays in force; the
// operator may choose another in the extension's window, until a hub comes again.
//
// The order of a change: towards the proxy, WebRTC is made strict first, then the way; away from
// it, the way first, then WebRTC — nothing ever goes past the proxy while one is chosen.

import { effectiveWay, MENU_ITEMS, pacScript, type MenuItem, type ExtensionChoice, type ExtensionCommand, type ExtensionMessage, type ExtensionState, type ExtensionStatus } from "#protocol/browser-extension.ts";

/** Chrome's targets of its tabs, without attaching to any (`debugger` is no name a declaration may have). */
const targets = (): Promise<{ id: string; type: string; tabId?: number }[]> =>
  (chrome as unknown as { debugger: { getTargets(): Promise<{ id: string; type: string; tabId?: number }[]> } }).debugger.getTargets();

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
  /** A word for the operator since the window was last opened (nothing was sent, and why). */
  notice?: string;
};

const queue: ExtensionMessage[] = [];
let dropped = 0;
let counter = 0;
/** A hub's host is attached and said so (`connected`), until it says otherwise or does not answer. */
let linked = false;
const waiting = new Map<number, (acked: boolean) => void>();
let status: ExtensionStatus = { viaProxy: false, webrtcStrict: false, override: false };
/** The proxy's failure the status tells, until a request gets through it again (a refusal of Chrome's is apply's own). */
let proxyError: string | undefined;
/** A request that completes is watched for while a failure of the proxy stands, never else (each would wake the worker). */
let watching = false;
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
        ...(status.lastErrorAt !== undefined ? { lastErrorAt: status.lastErrorAt } : {}),
      };
      proxyError = undefined; // the way set again: its own error, if any, is Chrome's
      await badge();
      send({ kind: "status", status });
    }
  });
  return applying;
}

async function setWebrtc(strict: boolean): Promise<void> {
  await chrome.privacy.network.webRTCIPHandlingPolicy.set({ value: strict ? "disable_non_proxied_udp" : "default", scope: "regular" });
}

/** Empty: Chrome's own way; `on`: through the proxy; `!`: a problem, or a word for the operator (in the window). */
async function badge(): Promise<void> {
  const notice = (await chrome.storage.local.get("notice")).notice as string | undefined;
  const problem = status.controlledElsewhere !== undefined || status.error !== undefined || notice !== undefined;
  await chrome.action.setBadgeText({ text: problem ? "!" : status.viaProxy ? "on" : "" });
  await chrome.action.setBadgeBackgroundColor({ color: problem ? "#d33" : "#2a7" });
}

async function view(): Promise<View> {
  const hub = (await ask({ kind: "ping" })) ? "connected" : "absent";
  const state = await hubState();
  const chosen = await choice();
  const restored = (await chrome.storage.local.get("restored")).restored === true;
  const notice = (await chrome.storage.local.get("notice")).notice as string | undefined;
  // said once: the window shows it now
  await chrome.storage.local.remove(["restored", "notice"]);
  await badge();
  return {
    hub,
    remote: state?.remote ?? { enabled: false },
    browser: chosen.browser ?? state?.browser ?? false,
    webrtc: chosen.webrtc ?? state?.webrtc ?? true,
    status,
    restored,
    ...(notice !== undefined ? { notice } : {}),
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

/** The tab in front of the operator's last focused window, and the discarded ones, by their targets: told to the hub. */
let telling: Promise<void> = Promise.resolve();
function tellTabs(): void {
  telling = telling.then(async () => {
    const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined);
    const [front] = window?.id !== undefined ? await chrome.tabs.query({ active: true, windowId: window.id }) : [];
    const known = await targets();
    const targetOf = (tabId: number | undefined): string | undefined => known.find((target) => target.type === "page" && target.tabId === tabId)?.id;
    const activeTarget = front !== undefined ? targetOf(front.id) : undefined;
    const discarded = (await chrome.tabs.query({ discarded: true })).flatMap((tab) => {
      const targetId = targetOf(tab.id);
      return targetId !== undefined ? [targetId] : [];
    });
    send({
      kind: "tabs",
      active: front?.id !== undefined && activeTarget !== undefined ? { targetId: activeTarget, tabId: front.id, windowId: front.windowId } : null,
      discarded,
    });
  });
}

/** The tab of a target, or none (closed meanwhile). */
async function tabOf(targetId: string): Promise<number | undefined> {
  return (await targets()).find((target) => target.id === targetId)?.tabId;
}

/** A command of the host's (protocol/browser-extension.ts ExtensionCommand): what came of it. */
async function command(asked: ExtensionCommand): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    switch (asked.op) {
      case "group": {
        const tabIds = (await Promise.all(asked.targetIds.map(tabOf))).filter((tabId): tabId is number => tabId !== undefined);
        if (tabIds.length === 0) {
          return { ok: true }; // closed meanwhile
        } else {
          const groups = ((await chrome.storage.local.get("groups")).groups as Record<string, number> | undefined) ?? {};
          const known = groups[asked.key];
          // its group while it stands; one the operator dissolved, made again
          const groupId = await chrome.tabs.group({ tabIds, ...(known !== undefined ? { groupId: known } : {}) }).catch(() => chrome.tabs.group({ tabIds }));
          await chrome.tabGroups.update(groupId, { title: asked.title, color: asked.color, collapsed: false });
          await chrome.storage.local.set({ groups: { ...groups, [asked.key]: groupId } });
          return { ok: true };
        }
      }
      case "ungroup": {
        const tabIds = (await Promise.all(asked.targetIds.map(tabOf))).filter((tabId): tabId is number => tabId !== undefined);
        if (tabIds.length > 0) {
          await chrome.tabs.ungroup(tabIds);
        } else {
          // closed meanwhile
        }
        return { ok: true };
      }
      case "notice":
        await chrome.storage.local.set({ notice: asked.text });
        await badge();
        return { ok: true };
      case "reload": {
        const tabId = await tabOf(asked.targetId);
        if (tabId === undefined) {
          return { ok: false, error: "no such tab" };
        } else {
          await chrome.tabs.reload(tabId);
          return { ok: true };
        }
      }
      default:
        throw new Error(`unknown command: ${JSON.stringify(asked satisfies never)}`);
    }
  } catch (failure) {
    return { ok: false, error: failure instanceof Error ? failure.message : String(failure) };
  }
}

/** What the host calls (protocol/browser-extension.ts). */
const harness = {
  async command(asked: string): Promise<string> {
    return JSON.stringify(await command(JSON.parse(asked) as ExtensionCommand));
  },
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
    tellTabs();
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
  // `menu`: the menu's item as a click on it would choose it (Chrome's own menu takes no click but the operator's)
  const asked = message as { op: "view" } | { op: "toggle"; what: "browser" | "webrtc" } | { op: "menu"; info: chrome.contextMenus.Clicked; tabId: number };
  switch (asked.op) {
    case "view":
      void view().then(respond);
      break;
    case "toggle":
      void toggle(asked.what).then(respond);
      break;
    case "menu":
      void menu(asked.info, asked.tabId).then(() => respond({}));
      break;
    default:
      throw new Error(`unknown message: ${JSON.stringify(asked satisfies never)}`);
  }
  return true; // answered later
});

// another extension or a policy took the proxy setting, or gave it back
chrome.proxy.settings.onChange.addListener(() => void apply());
chrome.proxy.onProxyError.addListener((details) => {
  if (details.fatal) {
    proxyError = details.error;
    status = { ...status, error: details.error, lastErrorAt: Date.now() };
    void badge();
    send({ kind: "status", status });
    if (!watching) {
      watching = true;
      chrome.webRequest.onCompleted.addListener(gotThrough, { urls: ["http://*/*", "https://*/*"] }, ["responseHeaders"]);
    } else {
      // watched for already
    }
  } else {
    // a page's own failure
  }
});

/**
 * A request completed while the proxy's failure stands: one that went through the proxy — not from
 * Chrome's cache, not the browser's proxy's own refusal (X-Harness-Proxy-Error) — clears it; its
 * time stays.
 */
function gotThrough(details: chrome.webRequest.Completed): void {
  const refused = details.responseHeaders?.some((header) => header.name.toLowerCase() === "x-harness-proxy-error") === true;
  if (proxyError === undefined || status.error !== proxyError) {
    stopWatching(); // the way was set again meanwhile: the failure went with it
  } else if (details.fromCache || !status.viaProxy || refused) {
    // nothing the proxy did
  } else {
    proxyError = undefined;
    const { error: _cleared, ...through } = status;
    status = through;
    stopWatching();
    void badge();
    send({ kind: "status", status });
  }
}

function stopWatching(): void {
  chrome.webRequest.onCompleted.removeListener(gotThrough);
  watching = false;
}

// the menu: what of the page goes to the session the operator works in (made once Chrome installed the extension)
chrome.runtime.onInstalled.addListener(() => {
  void chrome.contextMenus.removeAll().then(() => {
    chrome.contextMenus.create({ id: "harness", title: "harness", contexts: ["selection", "link", "page", "editable"] });
    for (const [id, item] of Object.entries(MENU_ITEMS)) {
      chrome.contextMenus.create({ id, parentId: "harness", title: item.title, contexts: item.contexts });
    }
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => void menu(info, tab?.id));

/** An item of the menu chosen on a tab: what of its page goes to the hub, for the window the operator works in. */
async function menu(info: chrome.contextMenus.Clicked, tabId: number | undefined): Promise<void> {
  const targetId = (await targets()).find((target) => target.type === "page" && target.tabId === tabId)?.id;
  const item = String(info.menuItemId) as MenuItem;
  if (targetId === undefined || !(item in MENU_ITEMS)) {
    return; // a tab harness cannot reach (Chrome's own pages)
  } else {
    const sent = await ask({
      kind: "menu",
      item,
      targetId,
      pageUrl: info.pageUrl ?? "",
      editable: info.editable,
      ...(info.frameUrl !== undefined ? { frameUrl: info.frameUrl } : {}),
      ...(info.selectionText !== undefined ? { selectionText: info.selectionText } : {}),
      ...(info.linkUrl !== undefined ? { linkUrl: info.linkUrl } : {}),
    });
    if (!sent) {
      await chrome.storage.local.set({ notice: "harness hub is not reachable: nothing was sent" });
      await badge();
    } else {
      // the hub has it: a window takes it, or the hub tells why none did (notice)
    }
  }
}

// the operator's tab in front, and the discarded ones
chrome.tabs.onActivated.addListener(() => tellTabs());
chrome.windows.onFocusChanged.addListener((windowId) => (windowId !== chrome.windows.WINDOW_ID_NONE ? tellTabs() : undefined));
chrome.tabs.onUpdated.addListener((_tabId, change) => (change.discarded !== undefined ? tellTabs() : undefined));
chrome.tabs.onReplaced.addListener(() => tellTabs());
chrome.tabs.onRemoved.addListener(() => tellTabs());

// a worker started again (Chrome stops an idle one): the way as it was
void apply();
