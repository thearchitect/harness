/**
 * harness - the machine's browser (the browser host's, host.ts): one profile the operator works in,
 * and the models with them (profile-policy.ts `persistent`). Opened by the operator (/browser,
 * `harness browser run`, a link) or a model's first call; never by itself.
 *
 * The host keeps the browser's tabs itself (discovery on the browser's session, attached to none),
 * and shows Patchright only the tabs a model works in (attach.ts, `chosen`):
 * - a caller's own tab and the popups of its tabs: shown while the caller lives — their dialogs are
 *   dismissed at once and told in its next result;
 * - a tab of the operator a call names (`tab: <id>`, `active`): shown for that call alone;
 * - every other tab: never. Chrome treats it as any tab of any Chrome: Memory Saver discards it,
 *   Energy Saver throttles it, a dialog in it is the operator's and stands in no model's way.
 * A tab Memory Saver discarded is a new target (Chrome makes it, then destroys the old one) that does
 * not answer until it loads again: it keeps its id, and a call on it loads it again in the
 * background first. A tab with a dialog open in it does not answer either; the dialog is the
 * operator's: a call on it is told so, not left waiting.
 *
 * Every tab has an owner: the operator (a tab they opened, and every tab the browser had when it
 * opened), or a caller (an agent: `<hub>/<agent>`); a popup is its opener's owner's. A caller works
 * in a tab of its own, a background tab of the operator's front window (the operator's tab stays the
 * one in sight; a background tab renders and takes clicks as a tab in sight). When a caller is gone,
 * its tabs close.
 *
 * The browser is held (holder.ts): it outlives the host. The host stopped, the models' tabs close and
 * the browser is let go of, as it is; the next host takes it as it finds it — every tab the
 * operator's, what a host that crashed left (its session, its models' tabs) taken away first.
 */

import { existsSync } from "node:fs";
import type { Dialog, Page } from "patchright";
import type { BrowserRunning } from "#protocol/browsers.ts";
import { toYaml, yamlOr } from "../core/yaml.ts";
import { BLANK, describe, runScript, withinCallLimit, type Content, type Runtime, type ScriptSecrets } from "./browser.ts";
import { describeExit, type Chrome, type Message } from "./chrome.ts";
import { holdProfile, letGo, writeModelTabs } from "./holder.ts";
import { holderPlace } from "./holder-place.ts";
import { BrowserProxyLink, browserProxyPorts } from "./proxy-link.ts";
import { ExtensionLink } from "./extension-link.ts";
import { groupColor, groupTitle, secretName, type ExtensionMessage, type ExtensionState } from "#protocol/browser-extension.ts";
import type { SentItem } from "#protocol/browsers.ts";
import { PatchrightLink, UnresponsiveTab } from "./attach.ts";
import { PROFILE_POLICY } from "./profile-policy.ts";

const OPERATOR = "operator";
/** How long Chrome's own first window is waited for before a tab is made without it (it comes in a moment, on a loaded machine in seconds). */
const START_LIMIT_MS = 30_000;
/** How long a tab shown to Patchright may take to become a page (a page that loaded: a moment). */
const SHOW_LIMIT_MS = 10_000;
/** How long a tab may take to answer (a page that answers: a moment; one with a dialog open never does). */
const ANSWER_LIMIT_MS = 2_000;

type Tab = { url: string; title: string; openerId?: string };
type Shown = "own" | "popup" | "call";

export class SharedBrowser {
  readonly dir: string;
  private readonly runtime: Runtime;
  private chrome: Chrome | undefined;
  private opening: Promise<Chrome> | undefined;
  /** Launched, its first window not there yet (launch). */
  private starting: Chrome | undefined;
  private link: PatchrightLink | undefined;
  private linking: Promise<PatchrightLink> | undefined;
  /** The browser's tabs (its pages, not DevTools'), by target. */
  private readonly tabsFound = new Map<string, Tab>();
  /** Tabs' owners by target; a tab not here is the operator's. */
  private readonly owners = new Map<string, string>();
  /** Each caller's own tab. */
  private readonly own = new Map<string, string>();
  /** The tabs shown to Patchright, and why. */
  private readonly shown = new Map<string, Shown>();
  /** The tabs' short ids (t1, t2…) by target. */
  private readonly ids = new Map<string, string>();
  private counter = 0;
  /** The operator's tabs Memory Saver discarded (by their new targets), until they load again. */
  private readonly discarded = new Set<string>();
  /** The tab in front of the operator's last focused window, as the extension tells it. */
  private inFront: string | undefined;
  /** Its first word of the tabs since the browser was taken. */
  private frontTold = Promise.withResolvers<void>();
  /** The names of the callers' sessions, for their tabs' groups. */
  private readonly titles = new Map<string, string>();
  /** The page the browser's last target event made: a discard's new target, when the next destroys its old one. */
  private lastCreated: string | undefined;
  /** What a caller is to be told with its next result: its dialogs dismissed. */
  private readonly notes = new Map<string, string[]>();
  /** The caller of the call going on: a tab Patchright makes is its. */
  private calling: string | undefined;

  /** Told as the browser opens, and (undefined) as it ends. */
  private readonly running: (browser: BrowserRunning | undefined) => void;

  private readonly launcher: typeof holdProfile;
  /** The browser was started by this host (not found running): Chrome opened its link itself. */
  private fresh = false;
  /** The browser's own proxy, while the browser is held. */
  private proxyLink: BrowserProxyLink | undefined;
  /** Its extension, while the browser is held. */
  private extensionLink: ExtensionLink | undefined;

  /** `launcher`: how the browser is held (a test's own in place of a process). */
  constructor(dir: string, runtime: Runtime, running: (browser: BrowserRunning | undefined) => void, launcher: typeof holdProfile = holdProfile) {
    this.launcher = launcher;
    this.dir = dir;
    this.runtime = runtime;
    this.running = running;
  }

  /**
   * Opens the browser for the operator, or brings one of its tabs to the front (a new one when it has
   * none); `url`: opened as a new tab in front of the operator's front window (a link followed).
   */
  async front(url?: string): Promise<void> {
    const running = this.chrome?.alive === true;
    const chrome = await this.ensure(url);
    const first = [...this.tabsFound.keys()].find((targetId) => this.ownerOf(targetId) === OPERATOR);
    if (!running && this.fresh) {
      // opened now: Chrome shows its own window (the tabs it restores and the link, else its start)
      this.runtime.log("info", "browser_front", { browser: this.dir, opened: true, link: url !== undefined });
    } else if (url !== undefined) {
      // a tab of the operator's: in their front window (Chrome's last active), in front
      const { targetId } = (await chrome.send("Target.createTarget", { url })) as { targetId: string };
      await chrome.send("Target.activateTarget", { targetId });
    } else if (first === undefined) {
      await chrome.send("Target.createTarget", { url: BLANK, newWindow: true });
    } else {
      await chrome.send("Target.activateTarget", { targetId: first });
    }
  }

  /** A caller's script on a tab: its own (none), the operator's in sight, or one by id. */
  run(caller: string, tab: string | undefined, url: string | undefined, script: string, secrets: ScriptSecrets): Promise<Content[]> {
    return this.call(caller, async (link) => {
      const page = await this.tab(link, caller, tab);
      if (url !== undefined) {
        await page.goto(url);
      } else {
        // the script works on the page as it is
      }
      const result = await runScript(page, link.context, script, secrets);
      return [...this.takeNotes(caller), result];
    });
  }

  /** Brings a tab to the operator's front (default: the caller's own), with its page; a discarded tab loads again. */
  show(caller: string, tab: string | undefined, url: string | undefined): Promise<Content[]> {
    return this.call(caller, async (link) => {
      const chrome = await this.ensure();
      const named = tab !== undefined && tab !== "active" ? this.targetOfId(tab) : undefined;
      if (named !== undefined) {
        // the operator's look at it loads a discarded tab again
        await chrome.send("Target.activateTarget", { targetId: named });
      } else {
        // its own, or the one in sight: brought to the front below
      }
      try {
        const page = await this.tab(link, caller, tab);
        if (url !== undefined) {
          await page.goto(url);
        } else {
          // the tab as it is
        }
        const targetId = tab === undefined ? this.own.get(caller) : named;
        if (targetId !== undefined) {
          await chrome.send("Target.activateTarget", { targetId });
        } else {
          // the operator's tab in sight: in sight already
        }
        const notes = this.noteTexts(caller);
        return [{ type: "text", text: toYaml({ ...(await describe(page)), ...(notes.length > 0 ? { notes } : {}) }) }];
      } catch (error) {
        if (error instanceof UnresponsiveTab && named !== undefined) {
          return [{ type: "text", text: `Tab ${tab} is in the operator's view, not answering: a dialog is open in it (the operator's to answer), or its page is busy.` }];
        } else {
          throw error;
        }
      }
    });
  }

  /** The tabs, from the host's own list: id, whose, whether the model is attached to it, title and address. */
  async tabs(caller: string): Promise<Content[]> {
    const chrome = await this.ensure();
    // titles and addresses as they are now (the browser's own list: no tab attached for it)
    const { targetInfos } = (await chrome.send("Target.getTargets")) as { targetInfos: { targetId: string; url: string; title: string }[] };
    for (const info of targetInfos) {
      const known = this.tabsFound.get(info.targetId);
      if (known !== undefined) {
        known.url = info.url;
        known.title = info.title;
      } else {
        // not a tab (a worker, an extension's page), or gone
      }
    }
    // whose: the operator's, yours, or another session's (its id); attached: to a model, whichever
    const tabs = [...this.tabsFound].map(([targetId, tab]) => {
      const owner = this.ownerOf(targetId);
      return { id: this.idOf(targetId), owner: owner === OPERATOR ? "operator" : owner === caller ? "you" : owner, model_attached: this.shown.has(targetId), title: tab.title, url: tab.url };
    });
    const notes = this.noteTexts(caller);
    return [{ type: "text", text: yamlOr({ tabs, ...(notes.length > 0 ? { notes } : {}) }, "No tabs.") }];
  }

  /** The hub's way changed: the browser's own proxy and its extension are told. */
  configureProxy(): void {
    this.proxyLink?.configure(this.runtime.browserProxy());
    void this.extensionLink?.apply().catch((error: unknown) => this.runtime.log("warn", "browser_extension_failed", { error: error instanceof Error ? error.message : String(error) }));
  }

  /** The browser as it runs: what its proxy and its extension told last. */
  private runningNow(): BrowserRunning {
    const proxy = this.proxyLink?.state;
    const extension = this.extensionLink?.status;
    return { ...(proxy !== undefined ? { proxy } : {}), ...(extension !== undefined ? { extension } : {}) };
  }

  /** What the extension is given: the hub's way, the ports of the browser's proxy. */
  private extensionState(): ExtensionState {
    return { ...this.runtime.browserWay(), ports: browserProxyPorts(holderPlace(this.runtime.home)) };
  }

  /** Takes the browser its holder runs, if one does (the hub's start): whether it was there. */
  async adopt(): Promise<boolean> {
    if (this.chrome?.alive === true) {
      return true;
    } else if (existsSync(holderPlace(this.runtime.home).socket)) {
      await this.ensure();
      return true;
    } else {
      return false; // none runs: it opens at its first use
    }
  }

  /** A caller is gone: its tabs close. */
  async forget(caller: string): Promise<void> {
    const chrome = this.chrome;
    const tabs = [...this.owners].filter(([, owner]) => owner === caller).map(([targetId]) => targetId);
    this.own.delete(caller);
    this.notes.delete(caller);
    if (chrome?.alive === true) {
      // a tab the operator closed already is gone: its refusal says nothing
      await Promise.all(tabs.map((targetId) => chrome.send("Target.closeTarget", { targetId }).catch(() => undefined)));
    } else {
      // not open: its tabs went with it
    }
  }

  /**
   * The host's end: the models' tabs closed, Patchright detached, the browser let go of (it stays,
   * its holder's); each step in the log, for an end that hangs.
   */
  async close(): Promise<void> {
    const chrome = this.chrome ?? this.starting;
    const step = (name: string): void => this.runtime.log("info", "browser_let_go", { browser: this.dir, step: name });
    if (chrome === undefined) {
      return; // not held
    } else {
      const tabs = [...this.owners.keys()];
      if (chrome.alive) {
        // a tab the operator closed already is gone: its refusal says nothing
        await Promise.all(tabs.map((targetId) => chrome.send("Target.closeTarget", { targetId }).catch(() => undefined)));
      } else {
        // ended: its tabs went with it
      }
      step("tabs closed");
      await this.link?.close();
      step("detached");
      await this.extensionLink?.close();
      this.proxyLink?.close();
      await letGo(chrome, this.runtime);
      step("let go");
    }
  }

  /**
   * `work` with Patchright on the browser, within the call's limit (a script that does not end is
   * left to its page: the call ends, the browser takes the next one); the operator's tabs it showed
   * for the call, taken back after.
   */
  private async call<T>(caller: string, work: (link: PatchrightLink) => Promise<T>): Promise<T> {
    const link = await this.ensureLink();
    const started = Date.now();
    this.calling = caller;
    try {
      return await withinCallLimit(work(link));
    } finally {
      this.calling = undefined;
      const forCall = [...this.shown].filter(([, why]) => why === "call").map(([targetId]) => targetId);
      for (const targetId of forCall) {
        this.shown.delete(targetId);
        await link.hide(targetId);
        this.runtime.log("info", "tab_detached", { browser: this.dir, caller, tab: this.idOf(targetId) });
      }
      this.runtime.log("info", "browser_call", { browser: this.dir, caller, ms: Date.now() - started });
    }
  }

  /** The page a call works on: the caller's own (made when it has none), the operator's in sight, or one by id. */
  private async tab(link: PatchrightLink, caller: string, tab: string | undefined): Promise<Page> {
    if (tab === undefined) {
      const own = this.own.get(caller);
      const page = own !== undefined ? await link.pageOf(own) : undefined;
      if (page !== undefined) {
        return page;
      } else {
        const targetId = await this.make(caller, BLANK);
        return this.showTab(link, targetId, "own");
      }
    } else if (tab === "active") {
      // the tab in front of the operator's last focused window, as the browser's extension tells it
      // (a browser just opened: its first word waited for, a moment)
      if (this.inFront === undefined && this.extensionLink !== undefined) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([this.frontTold.promise, new Promise<void>((resolve) => (timer = setTimeout(resolve, ANSWER_LIMIT_MS)))]);
        clearTimeout(timer);
      } else {
        // told already, or no extension to tell it
      }
      const front = this.inFront;
      if (front === undefined || !this.tabsFound.has(front)) {
        throw new Error("the operator has no tab in front (no window of the browser, or its extension has not told it): name one by its id, tabs() lists them");
      } else if (!(await this.answers(front))) {
        this.runtime.log("warn", "tab_unresponsive", { browser: this.dir, tab: this.idOf(front) });
        throw new Error(`the operator's tab in front (${this.idOf(front)}) does not answer: a dialog is open in it (the operator's to answer), or its page is busy.`);
      } else {
        const owner = this.ownerOf(front);
        return this.showTab(link, front, owner === OPERATOR ? "call" : this.shown.get(front) ?? "popup");
      }
    } else {
      const targetId = this.targetOfId(tab);
      if (targetId === undefined) {
        throw new Error(`no tab ${tab}: tabs() lists them`);
      } else {
        const owner = this.ownerOf(targetId);
        return this.showTab(link, targetId, owner === OPERATOR ? "call" : this.shown.get(targetId) ?? "popup");
      }
    }
  }

  /**
   * A tab shown to Patchright, its page; an operator's tab that does not answer is told so. A
   * caller's own tab and its popups are never discarded (attached) and their dialogs are dismissed:
   * they are waited for as long as the call lasts, however slow the machine. A tab Memory Saver
   * discarded is loaded again first, in the background.
   */
  private async showTab(link: PatchrightLink, targetId: string, why: Shown): Promise<Page> {
    if (this.discarded.has(targetId)) {
      this.discarded.delete(targetId);
      await this.wake(targetId);
      this.runtime.log("info", "tab_woken", { browser: this.dir, tab: this.idOf(targetId) });
    } else {
      // loaded (or never seen discarded)
    }
    try {
      const page = await link.show(targetId, why === "call" ? SHOW_LIMIT_MS : undefined);
      if (!this.shown.has(targetId)) {
        this.shown.set(targetId, why);
        this.runtime.log("info", "tab_attached", { browser: this.dir, tab: this.idOf(targetId), why });
      } else {
        // shown already
      }
      return page;
    } catch (error) {
      if (error instanceof UnresponsiveTab) {
        this.runtime.log("warn", "tab_unresponsive", { browser: this.dir, tab: this.idOf(targetId), ...error.detail });
        throw new Error(`tab ${this.idOf(targetId)} does not answer: a dialog is open in it (the operator's to answer), or its page is busy. show({ tab: "${this.idOf(targetId)}" }) brings it to the operator's front.`);
      } else {
        throw error;
      }
    }
  }

  /**
   * A discarded tab loaded again in its place, in the background, the operator's tab in front kept:
   * by the browser's extension (its history kept), else by the protocol.
   */
  private async wake(targetId: string): Promise<void> {
    const chrome = await this.ensure();
    if (this.extensionLink !== undefined && (await this.extensionLink.command({ op: "reload", targetId }))) {
      return; // loading again
    } else {
      const { sessionId } = (await chrome.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
      try {
        await chrome.send("Page.reload", {}, sessionId);
      } finally {
        await chrome.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      }
    }
  }

  /** Whether a tab's page answers, in a moment: one with a dialog open does not (nothing tells of the dialog itself). */
  private async answers(targetId: string): Promise<boolean> {
    const chrome = await this.ensure();
    try {
      const { sessionId } = (await chrome.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
      try {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), ANSWER_LIMIT_MS)));
        const answer = await Promise.race([chrome.send("Runtime.evaluate", { expression: "1", returnByValue: true }, sessionId).then(() => "answered" as const, () => "failed" as const), late]);
        clearTimeout(timer);
        return answer === "answered";
      } finally {
        await chrome.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      }
    } catch {
      return false; // closed meanwhile
    }
  }

  /** A caller's tabs in a group of their own in the operator's window, named after its session (its extension's). */
  private group(caller: string): void {
    const targetIds = [...this.owners].filter(([, owner]) => owner === caller).map(([targetId]) => targetId);
    if (this.extensionLink !== undefined && targetIds.length > 0) {
      const title = groupTitle(this.titles.get(caller) ?? caller);
      void this.extensionLink.command({ op: "group", key: caller, targetIds, title, color: groupColor(caller) }).catch((error: unknown) => this.runtime.log("warn", "tabs_not_grouped", { browser: this.dir, error: String(error) }));
    } else {
      // no extension: the tabs stay as they are
    }
  }

  /** Words for the operator in the extension's window (nothing was sent, and why). */
  async notice(text: string): Promise<void> {
    if (this.extensionLink === undefined || !(await this.extensionLink.command({ op: "notice", text }))) {
      this.runtime.log("warn", "browser_notice_lost", { text });
    } else {
      // shown
    }
  }

  /**
   * What the operator sends from the browser's menu, read from the page on a session of the host's
   * own (the page attached for the reading alone): to the hub, for the window they work in.
   */
  private async menu(message: Extract<ExtensionMessage, { kind: "menu" }>): Promise<void> {
    const items = await this.read(message);
    this.runtime.log("info", "browser_sent", { item: message.item, kinds: items.map((item) => item.kind) });
    this.runtime.sent(items);
  }

  private async read(message: Extract<ExtensionMessage, { kind: "menu" }>): Promise<SentItem[]> {
    switch (message.item) {
      case "link":
        return [{ kind: "url", url: message.linkUrl ?? message.pageUrl }];
      case "page":
        return [{ kind: "url", url: message.pageUrl }];
      case "selection": {
        // a frame of another site is not the page's to read: the menu's own text of it (its lines joined)
        const own = message.frameUrl === undefined || message.frameUrl === message.pageUrl;
        const text = own ? await this.onPage(message.targetId, (send) => selection(send, message.editable)) : (message.selectionText ?? "");
        return text !== "" ? [{ kind: "text", text }] : [];
      }
      case "secret": {
        // a field's value as a whole (its selected part when one is), never in the log
        const own = message.frameUrl === undefined || message.frameUrl === message.pageUrl;
        const value = own ? await this.onPage(message.targetId, (send) => selection(send, true)) : (message.selectionText ?? "");
        if (value === "") {
          throw new Error("nothing selected, and no field with a value");
        } else {
          return [{ kind: "secret", name: secretName(message.pageUrl), value }];
        }
      }
      case "visible":
      case "whole": {
        const whole = message.item === "whole";
        return [await this.onPage(message.targetId, (send) => picture(send, whole, message.pageUrl))];
      }
      default:
        throw new Error(`unknown menu item: ${JSON.stringify(message.item satisfies never)}`);
    }
  }

  /** Works on a page through a session of the host's own, while it answers (a dialog open in it: refused). */
  private async onPage<T>(targetId: string, work: (send: (method: string, params?: Record<string, unknown>) => Promise<unknown>) => Promise<T>): Promise<T> {
    const chrome = await this.ensure();
    if (!(await this.answers(targetId))) {
      throw new Error("the page does not answer (a dialog is open in it, or it is busy)");
    } else {
      const { sessionId } = (await chrome.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
      try {
        return await work((method, params) => chrome.send(method, params ?? {}, sessionId));
      } finally {
        await chrome.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
      }
    }
  }

  /** The name of a caller's session, for its tabs' group. */
  name(caller: string, title: string): void {
    this.titles.set(caller, title);
  }

  /** What the browser's extension tells of the tabs: the one in front, the discarded ones. */
  private tabsTold(active: string | undefined, discarded: readonly string[]): void {
    this.inFront = active;
    this.frontTold.resolve();
    // ids alone (the operator's browsing stays out of the log), never one made for it: a tab not found yet is `?`
    const idNow = (targetId: string): string => this.ids.get(targetId) ?? "?";
    this.runtime.log("info", "tab_in_front", { browser: this.dir, ...(active !== undefined ? { tab: idNow(active) } : {}), discarded: discarded.map(idNow) });
    for (const targetId of discarded) {
      if (this.tabsFound.has(targetId)) {
        this.discarded.add(targetId);
      } else {
        // not a tab the host found (yet)
      }
    }
  }

  /** A caller's own tab, made: a background tab of the operator's front window. */
  private async make(caller: string, url: string): Promise<string> {
    const chrome = await this.ensure();
    const { targetId } = (await chrome.send("Target.createTarget", { url, background: true })) as { targetId: string };
    this.tabsFound.set(targetId, { url, title: "" });
    this.owners.set(targetId, caller);
    writeModelTabs(this.runtime.home, this.owners.keys());
    if (!this.own.has(caller)) {
      this.own.set(caller, targetId);
    } else {
      // another tab of the caller (context.newPage()): its own stays
    }
    this.group(caller);
    return targetId;
  }

  /** A dialog of a caller's tab is dismissed and told; one of the operator's is theirs (a listener keeps Patchright from dismissing it). */
  private dialog(dialog: Dialog, targetId: string | undefined): void {
    const owner = targetId !== undefined ? this.ownerOf(targetId) : OPERATOR;
    if (owner === OPERATOR) {
      // the operator's: answered in the browser by the operator
    } else {
      this.notes.set(owner, [...(this.notes.get(owner) ?? []), `A ${dialog.type()} dialog of tab ${targetId !== undefined ? this.idOf(targetId) : "?"} was dismissed: ${dialog.message()}`]);
      this.runtime.log("info", "dialog_dismissed", { browser: this.dir, caller: owner, type: dialog.type() });
      void dialog.dismiss().catch(() => undefined);
    }
  }

  /** The tabs as the browser tells of them: found, changed, gone; a popup of a caller's shown tab is the caller's, shown. */
  private found(event: Message): void {
    const info = (event.params?.targetInfo ?? {}) as { targetId?: string; type?: string; url?: string; title?: string; openerId?: string };
    const targetId = info.targetId ?? (event.params?.targetId as string | undefined);
    // Memory Saver's discard: the tab's new target made, then its old one destroyed, one right after
    // the other, the same page; the tab keeps its id, marked discarded until it loads again
    const created = this.lastCreated;
    this.lastCreated = undefined;
    if (targetId === undefined) {
      return; // not of a target
    } else if (event.method === "Target.targetDestroyed") {
      const was = this.tabsFound.get(targetId);
      const now = created !== undefined ? this.tabsFound.get(created) : undefined;
      const id = this.ids.get(targetId);
      if (created !== undefined && was !== undefined && now !== undefined && now.url === was.url && now.title === was.title && this.ownerOf(targetId) === OPERATOR && !this.shown.has(targetId)) {
        this.discarded.add(created);
        if (id !== undefined) {
          this.ids.delete(targetId);
          this.ids.set(created, id);
        } else {
          // never named: its id comes when it is
        }
        this.runtime.log("info", "tab_discarded", { browser: this.dir, tab: this.idOf(created) });
      } else if (was !== undefined) {
        this.runtime.log("info", "tab_gone", { browser: this.dir, tab: this.idOf(targetId) });
      } else {
        // not a tab (a worker, an extension's page)
      }
      this.discarded.delete(targetId);
      this.tabsFound.delete(targetId);
      if (this.owners.delete(targetId)) {
        writeModelTabs(this.runtime.home, this.owners.keys());
      } else {
        // the operator's
      }
      this.shown.delete(targetId);
      for (const [caller, own] of this.own) {
        if (own === targetId) {
          this.own.delete(caller);
        } else {
          // another caller's
        }
      }
    } else if ((event.method === "Target.targetCreated" || event.method === "Target.targetInfoChanged") && info.type === "page" && !(info.url ?? "").startsWith("devtools://")) {
      const fresh = !this.tabsFound.has(targetId);
      const known = this.tabsFound.get(targetId);
      if (event.method === "Target.targetCreated") {
        this.lastCreated = targetId;
        this.runtime.log("info", "tab_found", { browser: this.dir, tab: this.idOf(targetId), ...(info.openerId !== undefined ? { opener: this.idOf(info.openerId) } : {}) });
      } else if (known !== undefined && (known.url !== (info.url ?? "") || known.title !== (info.title ?? ""))) {
        this.discarded.delete(targetId); // loading again (the operator's look at it, or woken): no longer discarded
      } else {
        // the same page
      }
      this.tabsFound.set(targetId, { url: info.url ?? "", title: info.title ?? "", ...(info.openerId !== undefined ? { openerId: info.openerId } : {}) });
      const opener = info.openerId !== undefined ? this.owners.get(info.openerId) : undefined;
      if (fresh && opener !== undefined && !this.owners.has(targetId)) {
        this.owners.set(targetId, opener);
        writeModelTabs(this.runtime.home, this.owners.keys());
        this.group(opener);
        if (info.openerId !== undefined && this.shown.has(info.openerId) && this.link !== undefined) {
          // a popup of a tab a caller works in: shown to it as its own are
          void this.showTab(this.link, targetId, "popup").catch((error: unknown) => this.runtime.log("warn", "popup_not_shown", { browser: this.dir, error: String(error) }));
        } else {
          // its opener is not shown: it waits to be named
        }
      } else {
        // known, or the operator's
      }
    } else {
      // another kind of target (a worker, an extension's page)
    }
  }

  private ownerOf(targetId: string): string {
    return this.owners.get(targetId) ?? OPERATOR;
  }

  private targetOfId(tab: string): string | undefined {
    const targetId = [...this.ids].find(([, id]) => id === tab)?.[0];
    return targetId !== undefined && this.tabsFound.has(targetId) ? targetId : undefined;
  }

  private takeNotes(caller: string): Content[] {
    return this.noteTexts(caller).map((text) => ({ type: "text", text }));
  }

  /** The caller's notes, taken: told once. */
  private noteTexts(caller: string): string[] {
    const notes = this.notes.get(caller) ?? [];
    this.notes.delete(caller);
    return notes;
  }

  private idOf(targetId: string): string {
    let id = this.ids.get(targetId);
    if (id === undefined) {
      this.counter += 1;
      id = `t${this.counter}`;
      this.ids.set(targetId, id);
    } else {
      // known
    }
    return id;
  }

  /** The browser running; one launched now opens `url` beside the tabs it restores. */
  private ensure(url?: string): Promise<Chrome> {
    if (this.chrome?.alive === true) {
      return Promise.resolve(this.chrome);
    } else {
      this.opening ??= this.launch(url).finally(() => (this.opening = undefined));
      return this.opening;
    }
  }

  private ensureLink(): Promise<PatchrightLink> {
    if (this.link?.connected === true && this.chrome?.alive === true) {
      return Promise.resolve(this.link);
    } else {
      this.linking ??= this.ensure()
        .then((chrome) =>
          PatchrightLink.open(chrome, this.runtime.runDir, PROFILE_POLICY.persistent.attachment, {
            create: async (params) => {
              const caller = this.calling;
              if (caller === undefined) {
                throw new Error("a tab is made in a call");
              } else {
                const targetId = await this.make(caller, typeof params.url === "string" ? params.url : BLANK);
                // shown before the answer: Patchright looks the tab up when it is told the target
                await this.showTab(this.link ?? (await this.ensureLink()), targetId, "own");
                return targetId;
              }
            },
            dialog: (dialog, targetId) => this.dialog(dialog, targetId),
            unlearned: (url, error) => this.runtime.log("warn", "page_unlearned", { browser: this.dir, url, error: String(error) }),
          }),
        )
        .then((link) => {
          this.link = link;
          return link;
        })
        .finally(() => (this.linking = undefined));
      return this.linking;
    }
  }

  private async launch(url?: string): Promise<Chrome> {
    // the operator's browser: in a window whenever a screen is there
    const { chrome, fresh } = await this.launcher(this.dir, url !== undefined ? { url } : {}, this.runtime);
    this.fresh = fresh;
    this.starting = chrome;
    // its own proxy and its extension, given the hub's way now and at each change; what they tell, the browser's state
    const report = (): void => (this.chrome === chrome ? this.running(this.runningNow()) : undefined);
    this.proxyLink?.close();
    const proxyLink = new BrowserProxyLink({ place: holderPlace(this.runtime.home), config: this.runtime.browserProxy(), log: this.runtime.log, changed: report });
    this.proxyLink = proxyLink;
    const extension =
      this.runtime.extension !== undefined
        ? new ExtensionLink({
            chrome,
            path: this.runtime.extension,
            state: () => this.extensionState(),
            told: (message) => {
              if (message.kind === "tabs") {
                this.tabsTold(message.active?.targetId, message.discarded);
              } else if (message.kind === "menu") {
                void this.menu(message).catch((error: unknown) => {
                  this.runtime.log("warn", "browser_send_failed", { item: message.item, error: error instanceof Error ? error.message : String(error) });
                  void this.notice(`nothing was sent: ${error instanceof Error ? error.message : String(error)}`);
                });
              } else {
                this.runtime.extensionMessage(message);
              }
            },
            changed: report,
            log: this.runtime.log,
          })
        : undefined;
    this.extensionLink = extension;
    // its own first tab, or its end before one
    const { promise: shown, resolve: started } = Promise.withResolvers<"shown" | "exited">();
    chrome.onEvent((event) => {
      this.found(event);
      if (this.tabsFound.size > 0) {
        started("shown");
      } else {
        // no tab yet
      }
    });
    chrome.onExit((exit) => {
      started("exited");
      if (exit.released !== true) {
        this.runtime.log("info", "browser_exit", { kind: "persistent", dir: this.dir, how: describeExit(exit) });
      } else {
        // let go of by this host: it runs on
      }
      if (this.chrome === chrome || this.chrome === undefined) {
        // the operator quit it, or it crashed: the next use opens it again (its tabs restored)
        proxyLink.close();
        this.extensionLink = undefined;
        this.inFront = undefined;
        this.frontTold = Promise.withResolvers<void>();
        this.chrome = undefined;
        this.link = undefined;
        this.running(undefined);
        this.tabsFound.clear();
        this.owners.clear();
        this.own.clear();
        this.shown.clear();
        this.ids.clear();
        this.discarded.clear();
      } else {
        // replaced already
      }
    });
    await chrome.send("Target.setDiscoverTargets", { discover: true });
    if (extension !== undefined) {
      // without it the browser stays on its launch's way: its own proxy
      await extension.start(this.runtime.home).catch((error: unknown) => this.runtime.log("warn", "browser_extension_failed", { error: error instanceof Error ? error.message : String(error) }));
    } else {
      this.runtime.log("warn", "browser_extension_missing", {});
    }
    // started now: open once Chrome shows a window of its own (a caller's tab made before it would be a
    // window more); found running: as it is
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), START_LIMIT_MS)));
    const start = fresh ? await Promise.race([shown, late]) : "shown";
    clearTimeout(timer);
    this.starting = undefined;
    if (start === "exited" || !chrome.alive) {
      throw new Error("the browser ended as it started: closed, or it crashed");
    } else {
      if (start === "late") {
        this.runtime.log("warn", "browser_start_late", { browser: this.dir });
      } else {
        // its first tab is there
      }
      this.chrome = chrome;
      this.running(this.runningNow());
      return chrome;
    }
  }
}

/** The tallest picture of a whole page Chrome makes whole: a longer page is cut there. */
const PICTURE_MAX_HEIGHT = 16_384;

/** The operator's selection on a page: in its field (its selected part, or a field's whole value when nothing is), else the page's. */
async function selection(send: (method: string, params?: Record<string, unknown>) => Promise<unknown>, editable: boolean): Promise<string> {
  const expression = `(() => {
    const field = document.activeElement;
    if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.selectionEnd > field.selectionStart) {
      return field.value.slice(field.selectionStart, field.selectionEnd);
    }
    const selected = getSelection()?.toString() ?? "";
    return selected !== "" ? selected : ${editable} && field !== null && "value" in field ? String(field.value) : "";
  })()`;
  const answer = (await send("Runtime.evaluate", { expression, returnByValue: true })) as { result?: { value?: unknown } };
  return typeof answer.result?.value === "string" ? answer.result.value : "";
}

/** A picture of a page as a file: what is in sight, or the whole page (cut at PICTURE_MAX_HEIGHT, and said so). */
async function picture(send: (method: string, params?: Record<string, unknown>) => Promise<unknown>, whole: boolean, pageUrl: string): Promise<SentItem> {
  const name = `${pictureName(pageUrl)}${whole ? "-page" : ""}.png`;
  if (!whole) {
    const { data } = (await send("Page.captureScreenshot", { format: "png" })) as { data: string };
    return { kind: "file", name, mime: "image/png", base64: data };
  } else {
    const metrics = (await send("Page.getLayoutMetrics")) as { cssContentSize: { width: number; height: number } };
    const { width, height } = metrics.cssContentSize;
    const cut = height > PICTURE_MAX_HEIGHT;
    const clip = { x: 0, y: 0, width: Math.ceil(width), height: Math.ceil(Math.min(height, PICTURE_MAX_HEIGHT)), scale: 1 };
    const { data } = (await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip })) as { data: string };
    return { kind: "file", name, mime: "image/png", base64: data, ...(cut ? { cut: true } : {}) };
  }
}

/** A picture's name: its page's host. */
function pictureName(pageUrl: string): string {
  try {
    const host = new URL(pageUrl).hostname.replace(/[^A-Za-z0-9.-]/g, "_");
    return host !== "" ? host : "page";
  } catch {
    return "page";
  }
}
