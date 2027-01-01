/**
 * harness - Patchright on a browser harness runs (chrome.ts), for as long as the browser is open: a
 * relay (relay.ts) and `connectOverCDP` on it with `noDefaults` (nothing of the browser changed: its
 * downloads, viewport and emulation stay the browser's). With `chosen` attachment the host shows
 * Patchright the tabs a model works in (`show`: the tab's page) and takes them back (`hide`).
 *
 * Every page Patchright gets has a dialog listener from its first moment (Patchright dismisses a
 * dialog no one listens to): the host decides what becomes of it (shared.ts).
 */

import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Dialog, type Page } from "patchright";
import type { Chrome } from "./chrome.ts";
import { DEFAULT_TIMEOUT_MS, targetOf } from "./browser.ts";
import { Relay, type AttachmentMode, type CreateTarget } from "./relay.ts";

let counter = 0;

/** What Patchright still waited for on a tab when it was taken back: its log's detail. */
export type UnresponsiveDetail = {
  /** Patchright's sessions of the tab. */
  sessions: number;
  /** The tab's attachment had not come yet. */
  expected: boolean;
  /** Patchright's commands on its sessions without an answer (their methods). */
  unanswered: string[];
  /** Patchright's pages whose target is not learned (yet). */
  learning: number;
};

/** A tab that did not become a page in time: discarded, or a dialog open in it. */
export class UnresponsiveTab extends Error {
  readonly detail: UnresponsiveDetail;

  constructor(targetId: string, detail: UnresponsiveDetail) {
    super(targetId);
    this.detail = detail;
  }
}

export type LinkHooks = {
  /** A tab Patchright makes (`chosen`): the host makes it and shows it. */
  create: CreateTarget;
  /** A dialog of a page, with the target the page is. */
  dialog: (dialog: Dialog, targetId: string | undefined) => void;
  /** A page whose target could not be learned: it is no page to find (a call waiting for it is told by its limit). */
  unlearned: (url: string, error: unknown) => void;
};

export class PatchrightLink {
  readonly context: BrowserContext;
  private readonly browser: Browser;
  private readonly relay: Relay;
  /** Each page's target, as it is learned (a page whose asking never answers stays out: it holds up no other). */
  private readonly targets = new Map<Page, Promise<string | undefined>>();
  private readonly known = new Map<Page, string>();
  /** Told whenever a page's target is learned. */
  private readonly learned = new Set<() => void>();

  private constructor(browser: Browser, context: BrowserContext, relay: Relay, hooks: LinkHooks) {
    this.browser = browser;
    this.context = context;
    this.relay = relay;
    context.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
    const watch = (page: Page): void => {
      const target = targetOf(context, page).catch((error: unknown) => {
        if (!page.isClosed()) {
          hooks.unlearned(page.url(), error);
        } else {
          // closed meanwhile: nothing to learn
        }
        return undefined;
      });
      this.targets.set(page, target);
      void target.then((targetId) => {
        if (targetId !== undefined && !page.isClosed()) {
          this.known.set(page, targetId);
          for (const listener of [...this.learned]) {
            listener();
          }
        } else {
          // closed meanwhile, or no answer: not a page to find
        }
      });
      page.on("dialog", (dialog) => void target.then((targetId) => hooks.dialog(dialog, targetId)));
      page.on("close", () => {
        this.targets.delete(page);
        this.known.delete(page);
      });
    };
    context.pages().forEach(watch);
    context.on("page", watch);
  }

  /** Patchright on `chrome`: its relay in the user's run directory. */
  static async open(chrome: Chrome, runDir: string, mode: AttachmentMode, hooks: LinkHooks): Promise<PatchrightLink> {
    counter += 1;
    const relay = await Relay.open(chrome, join(runDir, `browser-${process.pid}-${counter}.sock`), mode, hooks.create);
    try {
      // isLocal: the browser runs on this machine (the host's child), so files go to it directly
      const browser = await chromium.connectOverCDP(relay.endpoint, { noDefaults: true, isLocal: true, timeout: DEFAULT_TIMEOUT_MS });
      const context = browser.contexts()[0];
      if (context === undefined) {
        throw new Error("the browser has no context to work in");
      } else {
        return new PatchrightLink(browser, context, relay, hooks);
      }
    } catch (error) {
      await relay.close();
      throw error;
    }
  }

  get connected(): boolean {
    return this.browser.isConnected();
  }

  /**
   * The page of a target Patchright has, its target learned; undefined when it has none. Only what
   * is known is looked at: a page that does not answer (a dialog open, discarded) holds up no other.
   */
  async pageOf(targetId: string): Promise<Page | undefined> {
    for (const [page, target] of this.known) {
      if (target === targetId && !page.isClosed()) {
        return page;
      } else {
        // another page
      }
    }
    return undefined;
  }

  /**
   * Shows a tab to Patchright and gives its page; one that does not become a page within `limitMs`
   * (discarded by Memory Saver, a dialog open in it) is taken back: UnresponsiveTab. Without a
   * limit it is waited for as long as the call lasts (a tab that can be neither: the caller's own).
   */
  async show(targetId: string, limitMs: number | undefined): Promise<Page> {
    const shown = await this.pageOf(targetId);
    if (shown !== undefined) {
      return shown;
    } else {
      const appeared = this.waitPage(targetId);
      await this.relay.show(targetId);
      let timer: NodeJS.Timeout | undefined;
      if (limitMs !== undefined) {
        timer = setTimeout(appeared.stop, limitMs);
      } else {
        // as long as the call lasts
      }
      const page = await appeared.page;
      clearTimeout(timer);
      if (page !== undefined) {
        return page;
      } else {
        // what Patchright waited for, before the tab is taken back
        const learning = [...this.targets.keys()].filter((shown) => !this.known.has(shown)).length;
        const detail = { ...this.relay.waiting(targetId), learning };
        await this.relay.hide(targetId);
        throw new UnresponsiveTab(targetId, detail);
      }
    }
  }

  /** Takes a tab back from Patchright. */
  hide(targetId: string): Promise<void> {
    return this.relay.hide(targetId);
  }

  /** Patchright disconnected (the browser stays), what it attached detached. The sessions detached. */
  async close(): Promise<number> {
    await this.browser.close().catch(() => undefined);
    return this.relay.close();
  }

  /** The page a target becomes, once its target is learned; undefined once `stop` is called. */
  private waitPage(targetId: string): { page: Promise<Page | undefined>; stop: () => void } {
    let stop: () => void = () => undefined;
    const page = new Promise<Page | undefined>((resolve) => {
      const look = (): void => {
        void this.pageOf(targetId).then((found) => {
          if (found !== undefined) {
            this.learned.delete(look);
            resolve(found);
          } else {
            // not yet: the next page learned looks again
          }
        });
      };
      stop = () => {
        this.learned.delete(look);
        resolve(undefined);
      };
      // listening before looking: a target learned meanwhile is not missed
      this.learned.add(look);
      look();
    });
    return { page, stop };
  }
}
