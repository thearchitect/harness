/**
 * harness - one browser of the machine (the browser host's, host.ts): a Chromium on a profile of
 * its own that the operator works in, and the models with them.
 *
 * Launched through Patchright (a pipe: no debugging port) in a window, or headless where no window
 * can be shown (a server; the tests). Without Playwright's flags that stand in the way of a browser
 * one works in: extensions load, sync works, in a window the system's keychain too; downloads go
 * where the browser puts them.
 *
 * Every tab has an owner: the operator (a tab they opened, and every tab the browser had when it
 * opened), or a caller (an agent: `<hub>/<agent>`); a popup belongs to its opener's owner. A caller
 * works in a tab of its own, in a window of its own (opened behind the operator's windows), opened
 * at its first call. A dialog of the operator's tab is the operator's (nobody answers it here); one
 * of a caller's tab is dismissed, and its text comes with the caller's next result.
 */

import { chromium, type BrowserContext, type Page } from "patchright";
import { AsyncFunction, DEFAULT_TIMEOUT_MS, describe, toContent, type Content } from "./browser.ts";

/** Playwright's default flags that a browser one works in cannot have (patchright-core 1.64). */
export const DAILY_BROWSER_BLOCKERS = ["--disable-extensions", "--disable-sync", "--disable-background-networking"];

/**
 * The system's keychain, for a browser in a window only: the operator's session has one. A headless
 * browser (a server, the tests' stands with a home of their own) keeps Playwright's stand-ins — a
 * real keychain there is not found, and macOS asks the operator about it.
 */
export const KEYCHAIN_BLOCKERS = ["--password-store=basic", "--use-mock-keychain"];

const OPERATOR = "operator";

/** The DevTools target of a page. */
async function targetOf(context: BrowserContext, page: Page): Promise<string | undefined> {
  const session = await context.newCDPSession(page);
  try {
    const { targetInfo } = await session.send("Target.getTargetInfo");
    return targetInfo.targetId;
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** The page of a target the browser opens: among the pages, or the next ones as they come. */
async function pageOf(context: BrowserContext, targetId: string): Promise<Page> {
  for (;;) {
    // waited for before looking: a page that comes meanwhile is not missed
    const next = context.waitForEvent("page");
    for (const page of context.pages()) {
      if ((await targetOf(context, page).catch(() => undefined)) === targetId) {
        next.catch(() => undefined);
        return page;
      } else {
        // another page
      }
    }
    await next;
  }
}

export class SharedBrowser {
  private readonly executable: string;
  readonly dir: string;
  private readonly headless: boolean;
  private readonly changed: () => void;
  private context: BrowserContext | undefined;
  private opening: Promise<BrowserContext> | undefined;
  private readonly owners = new WeakMap<Page, string>();
  private readonly ids = new WeakMap<Page, string>();
  private counter = 0;
  /** Each caller's own tab. */
  private readonly own = new Map<string, Page>();
  /** Dialogs of a caller's tabs, for its next result. */
  private readonly notes = new Map<string, string[]>();

  constructor(executable: string, dir: string, headless: boolean, changed: () => void) {
    this.executable = executable;
    this.dir = dir;
    this.headless = headless;
    this.changed = changed;
  }

  get open(): boolean {
    return this.context !== undefined;
  }

  /** Opens the browser for the operator, or brings its window to the front. */
  async front(): Promise<void> {
    const context = await this.ensure();
    const page = context.pages().find((candidate) => this.owners.get(candidate) === OPERATOR) ?? (await this.operatorPage(context));
    await page.bringToFront();
  }

  /** A caller's script on a tab: its own (none), the operator's active one, or one by id. */
  async run(caller: string, tab: string | undefined, url: string | undefined, script: string): Promise<Content[]> {
    const context = await this.ensure();
    const page = await this.tab(context, caller, tab);
    if (url !== undefined) {
      await page.goto(url);
    } else {
      // the script works on the page as it is
    }
    const fn = new AsyncFunction("page", "context", script);
    const result = toContent(await fn(page, context));
    return [...this.takeNotes(caller), result];
  }

  /** Brings a tab to the operator's front: the caller's own (none), or one by id. */
  async show(caller: string, tab: string | undefined, url: string | undefined): Promise<Content[]> {
    const context = await this.ensure();
    const page = await this.tab(context, caller, tab);
    if (url !== undefined) {
      await page.goto(url);
    } else {
      // the tab as it is
    }
    await page.bringToFront();
    return [...this.takeNotes(caller), { type: "text", text: await describe(page) }];
  }

  /** The tabs: id, whose, whether the operator sees it, title and address. */
  async tabs(caller: string): Promise<Content[]> {
    const context = await this.ensure();
    const lines: string[] = [];
    for (const page of context.pages()) {
      const owner = this.owners.get(page) ?? OPERATOR;
      const visible = (await page.evaluate(() => document.visibilityState).catch(() => "hidden")) === "visible";
      const whose = owner === OPERATOR ? "operator" : owner === caller ? "yours" : `${owner}`;
      lines.push(`${this.idOf(page)}  ${whose}${visible && owner === OPERATOR ? ", in sight" : ""}  ${await page.title().catch(() => "")} — ${page.url()}`);
    }
    return [{ type: "text", text: lines.length > 0 ? lines.join("\n") : "(no tabs)" }];
  }

  /** A caller is gone: its own tab stays the operator's to look at, marked as no one's any more. */
  forget(caller: string): void {
    this.own.delete(caller);
    this.notes.delete(caller);
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = undefined;
    if (context !== undefined) {
      await context.close();
    } else {
      // not open
    }
  }

  private takeNotes(caller: string): Content[] {
    const notes = this.notes.get(caller) ?? [];
    this.notes.delete(caller);
    return notes.map((text) => ({ type: "text", text }));
  }

  private idOf(page: Page): string {
    let id = this.ids.get(page);
    if (id === undefined) {
      this.counter += 1;
      id = `t${this.counter}`;
      this.ids.set(page, id);
    } else {
      // known
    }
    return id;
  }

  private async tab(context: BrowserContext, caller: string, tab: string | undefined): Promise<Page> {
    if (tab === undefined) {
      const own = this.own.get(caller);
      if (own !== undefined && !own.isClosed()) {
        return own;
      } else {
        const page = await this.callerPage(context, caller);
        this.own.set(caller, page);
        return page;
      }
    } else if (tab === "active") {
      const seen: Page[] = [];
      for (const page of context.pages()) {
        const owner = this.owners.get(page) ?? OPERATOR;
        if (owner === OPERATOR && (await page.evaluate(() => document.visibilityState).catch(() => "hidden")) === "visible") {
          seen.push(page);
        } else {
          // another's, or behind
        }
      }
      if (seen.length === 1 && seen[0] !== undefined) {
        return seen[0];
      } else if (seen.length === 0) {
        throw new Error("the operator has no tab in sight");
      } else {
        throw new Error(`the operator's windows show ${seen.length} tabs (${seen.map((page) => this.idOf(page)).join(", ")}): name one by its id`);
      }
    } else {
      const page = context.pages().find((candidate) => this.idOf(candidate) === tab);
      if (page === undefined) {
        throw new Error(`no tab ${tab}: tabs() lists them`);
      } else {
        return page;
      }
    }
  }

  /** A caller's own tab: in a window of its own, opened behind the operator's. */
  private async callerPage(context: BrowserContext, caller: string): Promise<Page> {
    const anchor = context.pages()[0] ?? (await this.operatorPage(context));
    const session = await context.newCDPSession(anchor);
    const { targetId } = await session.send("Target.createTarget", { url: "about:blank", newWindow: true, background: true });
    await session.detach();
    const page = await pageOf(context, targetId);
    this.owners.set(page, caller);
    return page;
  }

  private async operatorPage(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    this.owners.set(page, OPERATOR);
    return page;
  }

  private ensure(): Promise<BrowserContext> {
    if (this.context !== undefined) {
      return Promise.resolve(this.context);
    } else {
      this.opening ??= this.launch().finally(() => (this.opening = undefined));
      return this.opening;
    }
  }

  private async launch(): Promise<BrowserContext> {
    const context = await chromium.launchPersistentContext(this.dir, {
      executablePath: this.executable,
      headless: this.headless,
      viewport: null,
      ignoreDefaultArgs: this.headless ? DAILY_BROWSER_BLOCKERS : [...DAILY_BROWSER_BLOCKERS, ...KEYCHAIN_BLOCKERS],
    });
    context.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
    const watch = (page: Page): void => {
      const opener = page.opener();
      void opener.then((parent) => {
        if (!this.owners.has(page)) {
          this.owners.set(page, (parent !== null ? this.owners.get(parent) : undefined) ?? OPERATOR);
        } else {
          // a caller's own tab: owned already
        }
      });
      page.on("dialog", (dialog) => {
        const owner = this.owners.get(page) ?? OPERATOR;
        if (owner === OPERATOR) {
          // the operator's: answered in the browser by the operator
        } else {
          this.notes.set(owner, [...(this.notes.get(owner) ?? []), `A ${dialog.type()} dialog of tab ${this.idOf(page)} was dismissed: ${dialog.message()}`]);
          void dialog.dismiss().catch(() => undefined);
        }
      });
    };
    for (const page of context.pages()) {
      this.owners.set(page, OPERATOR);
      watch(page);
    }
    context.on("page", watch);
    context.on("close", () => {
      if (this.context === context) {
        this.context = undefined;
        this.own.clear();
        this.changed();
      } else {
        // closed by close(): told there
      }
    });
    // downloads as the browser itself makes them (Playwright keeps them in its own temporary place)
    const first = context.pages()[0] ?? (await this.operatorPage(context));
    const session = await context.newCDPSession(first);
    await session.send("Browser.setDownloadBehavior", { behavior: "default" }).catch(() => undefined);
    await session.detach();
    this.context = context;
    this.changed();
    return context;
  }
}
