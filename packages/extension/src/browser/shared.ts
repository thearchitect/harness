/**
 * harness - one browser of the machine (the browser host's, host.ts): a profile of its own the
 * operator works in, and the models with them (profile-policy.ts `persistent`). Opened by the
 * operator (/browser, `harness browser run`) or a model's first call; never by itself.
 *
 * The host keeps the browser's tabs itself (discovery on the browser's session, attached to none),
 * and shows Patchright only the tabs a model works in (attach.ts, `chosen`):
 * - a caller's own tab and the popups of its tabs: shown while the caller lives — their dialogs are
 *   dismissed at once and told in its next result;
 * - a tab of the operator a call names (`tab: <id>`, `active`): shown for that call alone;
 * - every other tab: never. Chrome treats it as any tab of any Chrome: Memory Saver discards it,
 *   Energy Saver throttles it, a dialog in it is the operator's and stands in no model's way.
 * A tab Memory Saver discarded is a new target (its id changes) that does not answer until it loads
 * again; so is a tab with a dialog open in it: a call on either is told so, not left waiting.
 *
 * Every tab has an owner: the operator (a tab they opened, and every tab the browser had when it
 * opened), or a caller (an agent: `<hub>/<agent>`); a popup is its opener's owner's. A caller works
 * in a tab of its own, a background tab of the operator's front window (the operator's tab stays the
 * one in sight; a background tab renders and takes clicks as a tab in sight). When a caller is gone,
 * its tabs close.
 */

import type { Dialog, Page } from "patchright";
import { BLANK, describe, runScript, withinCallLimit, type Content, type Runtime } from "./browser.ts";
import { launchProfile, type Chrome, type Message } from "./chrome.ts";
import { PatchrightLink, UnresponsiveTab } from "./attach.ts";
import { PROFILE_POLICY } from "./profile-policy.ts";

const OPERATOR = "operator";
/** How long a tab shown to Patchright may take to become a page (a page that loaded: a moment). */
const SHOW_LIMIT_MS = 10_000;
/** How long a tab may take to tell its visibility (a tab that answers: a moment). */
const VISIBILITY_LIMIT_MS = 2_000;

type Tab = { url: string; title: string; openerId?: string };
type Shown = "own" | "popup" | "call";

export class SharedBrowser {
  readonly dir: string;
  private readonly runtime: Runtime;
  private readonly changed: () => void;
  private chrome: Chrome | undefined;
  private opening: Promise<Chrome> | undefined;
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
  /** What a caller is to be told with its next result: its dialogs dismissed. */
  private readonly notes = new Map<string, string[]>();
  /** The caller of the call going on: a tab Patchright makes is its. */
  private calling: string | undefined;

  constructor(dir: string, runtime: Runtime, changed: () => void) {
    this.dir = dir;
    this.runtime = runtime;
    this.changed = changed;
  }

  get open(): boolean {
    return this.chrome?.alive === true;
  }

  /** Opens the browser for the operator, or brings one of its tabs to the front (a new one when it has none). */
  async front(): Promise<void> {
    const chrome = await this.ensure();
    const first = [...this.tabsFound.keys()].find((targetId) => this.ownerOf(targetId) === OPERATOR);
    if (first === undefined) {
      await chrome.send("Target.createTarget", { url: BLANK, newWindow: true });
    } else {
      await chrome.send("Target.activateTarget", { targetId: first });
    }
  }

  /** A caller's script on a tab: its own (none), the operator's in sight, or one by id. */
  run(caller: string, tab: string | undefined, url: string | undefined, script: string): Promise<Content[]> {
    return this.call(caller, async (link) => {
      const page = await this.tab(link, caller, tab);
      if (url !== undefined) {
        await page.goto(url);
      } else {
        // the script works on the page as it is
      }
      const result = await runScript(page, link.context, script);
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
        return [...this.takeNotes(caller), { type: "text", text: await describe(page) }];
      } catch (error) {
        if (error instanceof UnresponsiveTab && named !== undefined) {
          return [{ type: "text", text: `Tab ${tab} is loading again in the operator's view (Memory Saver had discarded it, or a dialog is open in it): tabs() lists it anew.` }];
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
    const lines = [...this.tabsFound].map(([targetId, tab]) => {
      const owner = this.ownerOf(targetId);
      const whose = owner === OPERATOR ? "operator" : owner === caller ? "yours" : owner;
      return `${this.idOf(targetId)}  ${whose}${this.shown.has(targetId) ? ", attached" : ""}  ${tab.title} — ${tab.url}`;
    });
    const told = lines.length > 0 ? lines.join("\n") : "(no tabs)";
    return [...this.takeNotes(caller), { type: "text", text: `${told}\n(a tab Memory Saver discards gets a new id: list them again before naming one)` }];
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

  async close(): Promise<void> {
    await this.link?.close();
    await this.chrome?.close();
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
      const seen = await this.inSight();
      const only = seen.length === 1 ? seen[0] : undefined;
      if (only !== undefined) {
        return this.showTab(link, only, "call");
      } else if (seen.length === 0) {
        throw new Error("the operator has no tab in sight that answers (one with a dialog open, or discarded, does not)");
      } else {
        throw new Error(`the operator's windows show ${seen.length} tabs (${seen.map((targetId) => this.idOf(targetId)).join(", ")}): name one by its id`);
      }
    } else {
      const targetId = this.targetOfId(tab);
      if (targetId === undefined) {
        throw new Error(`no tab ${tab}: tabs() lists them (a tab Memory Saver discarded has a new id)`);
      } else {
        const owner = this.ownerOf(targetId);
        return this.showTab(link, targetId, owner === OPERATOR ? "call" : this.shown.get(targetId) ?? "popup");
      }
    }
  }

  /** A tab shown to Patchright, its page; one that does not answer is told so. */
  private async showTab(link: PatchrightLink, targetId: string, why: Shown): Promise<Page> {
    try {
      const page = await link.show(targetId, SHOW_LIMIT_MS);
      if (!this.shown.has(targetId)) {
        this.shown.set(targetId, why);
        this.runtime.log("info", "tab_attached", { browser: this.dir, tab: this.idOf(targetId), why });
      } else {
        // shown already
      }
      return page;
    } catch (error) {
      if (error instanceof UnresponsiveTab) {
        this.runtime.log("warn", "tab_unresponsive", { browser: this.dir, tab: this.idOf(targetId) });
        throw new Error(`tab ${this.idOf(targetId)} does not answer: Memory Saver discarded it, or a dialog is open in it. The operator brings it back with a click or answers the dialog; show({ tab: "${this.idOf(targetId)}" }) brings it to the front.`);
      } else {
        throw error;
      }
    }
  }

  /** A caller's own tab, made: a background tab of the operator's front window. */
  private async make(caller: string, url: string): Promise<string> {
    const chrome = await this.ensure();
    const { targetId } = (await chrome.send("Target.createTarget", { url, background: true })) as { targetId: string };
    this.tabsFound.set(targetId, { url, title: "" });
    this.owners.set(targetId, caller);
    if (!this.own.has(caller)) {
      this.own.set(caller, targetId);
    } else {
      // another tab of the caller (context.newPage()): its own stays
    }
    return targetId;
  }

  /** The operator's tabs in sight: each asked its visibility on a session of the host's, for a moment. */
  private async inSight(): Promise<string[]> {
    const chrome = await this.ensure();
    const operator = [...this.tabsFound.keys()].filter((targetId) => this.ownerOf(targetId) === OPERATOR);
    const visible = await Promise.all(
      operator.map(async (targetId) => {
        try {
          const { sessionId } = (await chrome.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
          try {
            let timer: NodeJS.Timeout | undefined;
            const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), VISIBILITY_LIMIT_MS)));
            // a discarded tab, or one with a dialog open, does not answer (and is not loaded by the asking)
            const answer = await Promise.race([chrome.send("Runtime.evaluate", { expression: "document.visibilityState", returnByValue: true }, sessionId).catch((error: unknown) => ({ error: String(error) })), late]);
            clearTimeout(timer);
            const value = answer !== undefined && "result" in answer ? (answer.result as { value?: unknown } | undefined)?.value : undefined;
            this.runtime.log("info", "tab_visibility", { browser: this.dir, tab: this.idOf(targetId), visibility: value ?? (answer === undefined ? "no answer" : answer) });
            return value === "visible";
          } finally {
            await chrome.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
          }
        } catch (error) {
          this.runtime.log("info", "tab_visibility", { browser: this.dir, tab: this.idOf(targetId), visibility: `not attached: ${String(error)}` });
          return false; // closed meanwhile
        }
      }),
    );
    return operator.filter((_, index) => visible[index] === true);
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
    if (targetId === undefined) {
      return; // not of a target
    } else if (event.method === "Target.targetDestroyed") {
      this.tabsFound.delete(targetId);
      this.owners.delete(targetId);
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
      this.tabsFound.set(targetId, { url: info.url ?? "", title: info.title ?? "", ...(info.openerId !== undefined ? { openerId: info.openerId } : {}) });
      const opener = info.openerId !== undefined ? this.owners.get(info.openerId) : undefined;
      if (fresh && opener !== undefined && !this.owners.has(targetId)) {
        this.owners.set(targetId, opener);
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
    const notes = this.notes.get(caller) ?? [];
    this.notes.delete(caller);
    return notes.map((text) => ({ type: "text", text }));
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

  private ensure(): Promise<Chrome> {
    if (this.chrome?.alive === true) {
      return Promise.resolve(this.chrome);
    } else {
      this.opening ??= this.launch().finally(() => (this.opening = undefined));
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

  private async launch(): Promise<Chrome> {
    const chrome = await launchProfile("persistent", this.dir, { window: this.runtime.display }, this.runtime);
    chrome.onEvent((event) => this.found(event));
    chrome.onExit(() => {
      if (this.chrome === chrome) {
        // the operator quit it, or it crashed: the next use opens it again (its tabs restored)
        this.chrome = undefined;
        this.link = undefined;
        this.tabsFound.clear();
        this.owners.clear();
        this.own.clear();
        this.shown.clear();
        this.ids.clear();
        this.changed();
      } else {
        // replaced already
      }
    });
    await chrome.send("Target.setDiscoverTargets", { discover: true });
    this.chrome = chrome;
    this.changed();
    return chrome;
  }
}
