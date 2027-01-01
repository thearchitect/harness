/**
 * harness - a session's own browser profile (the browser host's, host.ts; profile-policy.ts
 * `session`): a profile in the session's workspace, so cookies and logins survive the session's
 * calls. Headless, with the user agent of the regular browser; `show` reopens the same profile in a
 * visible window for the operator, and the model keeps working in it until the operator closes it.
 *
 * Switching between headless and visible restarts the browser: cookies and storage persist in the
 * profile, in-page state does not. Each switch is made visible to the model: `show` returns the
 * window's page, and a `run` that has to reopen a closed browser says so before its result.
 *
 * One browser at a time per caller (a session's agent): another profile closes the current one; the
 * host closes it when the caller is gone. Patchright is on it for as long as it is open, every tab
 * (attach.ts, `all`): a work browser of one session, no tab of anyone else's in it.
 */

import { resolve } from "node:path";
import type { BrowserContext, Page } from "patchright";
import { toYaml } from "../core/yaml.ts";
import { BLANK, describe, reopenedNote, runScript, targetOf, userAgentOf, withinCallLimit, type Content, type Runtime, type ScriptSecrets } from "./browser.ts";
import { closeBrowser, launchProfile, type Chrome } from "./chrome.ts";
import { PatchrightLink } from "./attach.ts";
import { PROFILE_POLICY } from "./profile-policy.ts";

type Open = {
  profile: string;
  visible: boolean;
  chrome: Chrome;
  link: PatchrightLink;
  /** The page the tools work on, by its target. */
  target: string | undefined;
  /** Where that page was last: the page to reopen after the browser closed. */
  lastUrl: string;
};

export class SessionBrowser {
  private readonly runtime: Runtime;
  /** The open browser, or the last one when it closed under the host (its `lastUrl` is reopened). */
  private current: Open | undefined;
  /** The headless user agent, read from the executable once. */
  private userAgent: Promise<string> | undefined;

  constructor(runtime: Runtime) {
    this.runtime = runtime;
  }

  /**
   * Runs `script` (an async function body with `page` and `context`) on the live page of `profile`,
   * headless or in the operator's window. A browser that closed under the host reopens headless at
   * its last page, and the result starts with a note saying so.
   */
  async run(profile: string, url: string | undefined, script: string, secrets: ScriptSecrets): Promise<Content[]> {
    const dir = resolve(profile);
    const previous = this.current;
    const notes: Content[] = [];
    let open: Open;
    if (previous !== undefined && previous.profile === dir && previous.chrome.alive) {
      open = previous;
    } else if (previous !== undefined && previous.profile === dir) {
      open = await this.open(dir, false, previous.lastUrl);
      notes.push({ type: "text", text: reopenedNote(previous.lastUrl) });
    } else {
      open = await this.open(dir, false, BLANK);
    }
    return this.attached(open, async (context, page) => {
      if (url !== undefined) {
        await page.goto(url);
      } else {
        // the script works on the current page
      }
      return [...notes, await runScript(page, context, script, secrets)];
    });
  }

  /**
   * Shows `profile` to the operator: reopens it in a visible window at `url` (default: the current
   * page) and returns its page - URL, title and outline - as it is after the restart. An open
   * window is reused.
   */
  async show(profile: string, url: string | undefined): Promise<string> {
    const dir = resolve(profile);
    const previous = this.current;
    if (previous !== undefined && previous.profile === dir && previous.visible && previous.chrome.alive) {
      return this.attached(previous, async (_context, page) => {
        if (url !== undefined) {
          await page.goto(url);
        } else {
          // the window stays where the operator is
        }
        return toYaml(await describe(page));
      });
    } else {
      const target = url ?? (previous !== undefined && previous.profile === dir ? previous.lastUrl : BLANK);
      const open = await this.open(dir, true, target);
      return this.attached(open, async (_context, page) => toYaml(await describe(page)));
    }
  }

  /** Closes the browser, if one is open. */
  async close(): Promise<void> {
    const current = this.current;
    this.current = undefined;
    if (current !== undefined) {
      await closeBrowser(current.profile, current.chrome, current.link, this.runtime);
    } else {
      // none open
    }
  }

  /** `work` on the session's page, within the call's limit; the page and where it is, kept. */
  private async attached<T>(open: Open, work: (context: BrowserContext, page: Page) => Promise<T>): Promise<T> {
    const started = Date.now();
    const page = await this.livePage(open);
    try {
      return await withinCallLimit(work(open.link.context, page));
    } finally {
      this.runtime.log("info", "browser_call", { browser: open.profile, ms: Date.now() - started });
    }
  }

  /** The page the previous call left; when it was closed (a closed tab or popup), the last tab, or a new one. */
  private async livePage(open: Open): Promise<Page> {
    const context = open.link.context;
    const known = open.target !== undefined ? await open.link.pageOf(open.target) : undefined;
    if (known !== undefined) {
      return known;
    } else {
      const all = context.pages();
      const page = all[all.length - 1] ?? (await context.newPage());
      open.target = await targetOf(context, page);
      open.lastUrl = page.url();
      // where it goes is the page to reopen after the browser closed
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) {
          open.lastUrl = frame.url();
        } else {
          // a frame inside the page
        }
      });
      return page;
    }
  }

  /** Replaces the current browser with `profile`, headless or visible, at `url`. */
  private async open(profile: string, visible: boolean, url: string): Promise<Open> {
    await this.close();
    // a visible window is the regular browser: its user agent is genuine
    const userAgent = visible ? undefined : await (this.userAgent ??= userAgentOf(this.runtime.executable));
    const chrome = await launchProfile("session", profile, { window: visible, url, ...(userAgent !== undefined ? { userAgent } : {}) }, this.runtime);
    // a session's own browser: every tab its, its dialogs dismissed as Patchright does when none listens
    const link = await PatchrightLink.open(chrome, this.runtime.runDir, PROFILE_POLICY.session.attachment, {
      create: async () => {
        throw new Error("tabs are made by the browser here");
      },
      dialog: (dialog) => void dialog.dismiss().catch(() => undefined),
      unlearned: (pageUrl, error) => this.runtime.log("warn", "page_unlearned", { browser: profile, url: pageUrl, error: String(error) }),
    });
    const open: Open = { profile, visible, chrome, link, target: undefined, lastUrl: url };
    this.current = open;
    return open;
  }
}
