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

/** A tab that did not become a page in time: discarded, or a dialog open in it. */
export class UnresponsiveTab extends Error {}

export type LinkHooks = {
  /** A tab Patchright makes (`chosen`): the host makes it and shows it. */
  create: CreateTarget;
  /** A dialog of a page, with the target the page is. */
  dialog: (dialog: Dialog, targetId: string | undefined) => void;
};

export class PatchrightLink {
  readonly context: BrowserContext;
  private readonly browser: Browser;
  private readonly relay: Relay;
  /** Each page's target, as it is learned. */
  private readonly targets = new Map<Page, Promise<string | undefined>>();

  private constructor(browser: Browser, context: BrowserContext, relay: Relay, hooks: LinkHooks) {
    this.browser = browser;
    this.context = context;
    this.relay = relay;
    context.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
    const watch = (page: Page): void => {
      const target = targetOf(context, page).catch(() => undefined);
      this.targets.set(page, target);
      page.on("dialog", (dialog) => void target.then((targetId) => hooks.dialog(dialog, targetId)));
      page.on("close", () => this.targets.delete(page));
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

  /** The page of a target Patchright has; undefined when it has none. */
  async pageOf(targetId: string): Promise<Page | undefined> {
    for (const [page, target] of this.targets) {
      if ((await target) === targetId && !page.isClosed()) {
        return page;
      } else {
        // another page
      }
    }
    return undefined;
  }

  /**
   * Shows a tab to Patchright and gives its page; one that does not become a page within `limitMs`
   * (discarded by Memory Saver, a dialog open in it) is taken back: UnresponsiveTab.
   */
  async show(targetId: string, limitMs: number): Promise<Page> {
    const shown = await this.pageOf(targetId);
    if (shown !== undefined) {
      return shown;
    } else {
      const waiting = { stopped: false };
      const appeared = this.waitPage(targetId, waiting);
      await this.relay.show(targetId);
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), limitMs)));
      const page = await Promise.race([appeared, late]);
      clearTimeout(timer);
      if (page !== undefined) {
        return page;
      } else {
        // its wait ends at the next page (or with the link)
        waiting.stopped = true;
        appeared.catch(() => undefined);
        await this.relay.hide(targetId);
        throw new UnresponsiveTab(targetId);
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

  /** The page a target becomes, when Patchright gets it. */
  private async waitPage(targetId: string, waiting: { stopped: boolean }): Promise<Page | undefined> {
    while (!waiting.stopped) {
      // waited for before looking: a page that comes meanwhile is not missed
      const next = this.context.waitForEvent("page", { timeout: 0 });
      const page = await this.pageOf(targetId);
      if (page !== undefined) {
        next.catch(() => undefined);
        return page;
      } else {
        await next;
      }
    }
    return undefined;
  }
}
