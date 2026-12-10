// /browser, the same model in every UI: the browsers of the machine the window is on (its home hub;
// without one, the hub of the active tab), `default` first; a row's name is its field — typing renames
// the selected browser, applied when the selection leaves it or on Enter, which opens the browser (or
// brings it to the front); the last row, `+ new`, makes a browser of the name typed and opens it.
// Ctrl+D removes the selected browser — asked once more by a second Ctrl+D, any other key keeps it.
// `default` keeps its name and stays. When the active session runs on another hub, a row shares this
// machine's browser with that hub (its sessions' scripts run here): Enter switches it. Esc closes,
// what was typed and not applied is dropped. The list follows the hub (`browsers`): another window's
// rename shows at once.

import { browserNameProblem, DEFAULT_BROWSER } from "#protocol/browsers.ts";
import type { BrowserInfo, BrowserList } from "#protocol/hub.ts";

export type BrowsersRow = { kind: "browser"; browser: BrowserInfo } | { kind: "new" } | { kind: "share"; hub: string; on: boolean };

export type BrowsersLine = { level: "info" | "warning"; text: string };

export type BrowsersDialogDeps = {
  /** The hub whose browsers these are (the machine's). */
  hub: string;
  list(): Promise<BrowserList>;
  create(name: string): Promise<BrowserList>;
  rename(id: string, name: string): Promise<BrowserList>;
  remove(id: string): Promise<BrowserList>;
  open(name: string): Promise<BrowserList>;
  /** Told the list after every change on the hub; returns how to stop. */
  onBrowsers(listener: (list: BrowserList) => void): () => void;
  /** The other hub the active session runs on, when it is not the machine's. */
  borrower(): string | undefined;
  /** Whether this machine's browser is lent to a hub, and the switch. */
  shared(hub: string): boolean;
  share(hub: string, on: boolean): Promise<void>;
  changed(): void;
  close(): void;
};

export const BROWSERS_HINT = "↑↓ browser · type to rename · Enter open · Ctrl+D remove · Esc close · Alt works as Ctrl";

export class BrowsersDialog {
  private readonly deps: BrowsersDialogDeps;
  private list: BrowserList | undefined;
  private readonly stop: () => void;
  /** The selected row. */
  selected = 0;
  /** The selected row's name as typed (a browser's, or the new one's). */
  draft = "";
  /** What the last action did; undefined: the selected row's own line. */
  message: BrowsersLine | undefined;
  /** The browser a first Ctrl+D asked about. */
  private removing: string | undefined;
  /** Settles once the list is read (or its failure said). */
  readonly loaded: Promise<void>;

  constructor(deps: BrowsersDialogDeps) {
    this.deps = deps;
    this.stop = deps.onBrowsers((list) => this.take(list));
    this.loaded = deps.list().then(
      (list) => this.take(list),
      (error: unknown) => {
        this.failed = true;
        this.say({ level: "warning", text: `the browsers of ${deps.hub}: ${String(error instanceof Error ? error.message : error)}` });
        deps.changed();
      },
    );
  }

  get hub(): string {
    return this.deps.hub;
  }

  /** The rows: the browsers, `+ new`, the share switch when a session runs elsewhere. */
  rows(): BrowsersRow[] {
    const borrower = this.deps.borrower();
    return [
      ...(this.list?.browsers ?? []).map((browser): BrowsersRow => ({ kind: "browser", browser })),
      { kind: "new" },
      ...(borrower !== undefined ? [{ kind: "share", hub: borrower, on: this.deps.shared(borrower) } satisfies BrowsersRow] : []),
    ];
  }

  /** Whether the list is asked for still (not read, not failed). */
  get loading(): boolean {
    return this.list === undefined && !this.failed;
  }

  private failed = false;

  /** The line under the rows: what the last action did, else what the selected row is. */
  line(): BrowsersLine | undefined {
    const row = this.rows()[this.selected];
    if (this.message !== undefined) {
      return this.message;
    } else if (row?.kind === "share") {
      return { level: "info", text: `${row.hub}'s sessions' scripts run on this machine, in its browsers` };
    } else if (row?.kind === "new") {
      return { level: "info", text: "type a name, Enter makes the browser and opens it" };
    } else {
      return undefined;
    }
  }

  hint(): string {
    return BROWSERS_HINT;
  }

  /** Whether the selected row's name is a field (`default` keeps its name; the share switch has none). */
  editable(): boolean {
    const row = this.rows()[this.selected];
    return row?.kind === "new" || (row?.kind === "browser" && row.browser.id !== DEFAULT_BROWSER);
  }

  /** Typing: the selected row's name. */
  type(value: string): void {
    if (this.editable()) {
      this.draft = value;
      this.message = undefined;
    } else {
      this.say({ level: "info", text: this.rows()[this.selected]?.kind === "share" ? "Enter switches it" : "default keeps its name" });
    }
    this.removing = undefined;
    this.deps.changed();
  }

  /** ↑↓: another row; the name typed is applied first. */
  async move(delta: number): Promise<void> {
    const applied = await this.apply();
    if (applied) {
      // what the rename said stays said on the next row
      const said = this.message;
      const count = this.rows().length;
      this.select((this.selected + delta + count) % count);
      this.message = said;
    } else {
      // the name is refused: the row stays selected with what was typed
    }
  }

  /** A click or a hover: that row (what was typed in another is dropped). */
  select(index: number): void {
    this.selected = Math.max(0, Math.min(this.rows().length - 1, index));
    const row = this.rows()[this.selected];
    this.draft = row?.kind === "browser" ? row.browser.name : "";
    this.message = undefined;
    this.removing = undefined;
    this.deps.changed();
  }

  /** Enter: the name applied; a browser opened, a new one made and opened, the share switched. */
  async enter(): Promise<void> {
    const row = this.rows()[this.selected];
    this.removing = undefined;
    if (row === undefined) {
      return; // no rows yet
    } else if (row.kind === "share") {
      await this.act(() => this.deps.share(row.hub, !row.on), `${row.hub}: this machine's browser ${row.on ? "no longer lent" : "lent"}`);
    } else if (row.kind === "new") {
      const problem = browserNameProblem(this.draft, (this.list?.browsers ?? []).map((browser) => browser.name));
      if (problem !== undefined) {
        this.say({ level: "warning", text: problem });
      } else {
        const name = this.draft;
        const made = await this.act(async () => this.take(await this.deps.create(name)), `${name}: made`);
        if (made) {
          this.select((this.list?.browsers ?? []).findIndex((browser) => browser.name === name));
          await this.act(async () => this.take(await this.deps.open(name)), `${name}: open`);
        } else {
          // said why
        }
      }
    } else if (await this.apply()) {
      const name = this.draft;
      await this.act(async () => this.take(await this.deps.open(name)), `${name}: open`);
    } else {
      // the name is refused: said why
    }
    this.deps.changed();
  }

  /** Ctrl+D: asked once, removed by the second. */
  async remove(): Promise<void> {
    const row = this.rows()[this.selected];
    if (row?.kind !== "browser") {
      this.say({ level: "info", text: "Ctrl+D removes a browser" });
    } else if (row.browser.id === DEFAULT_BROWSER) {
      this.say({ level: "info", text: "default stays" });
    } else if (this.removing !== row.browser.id) {
      this.removing = row.browser.id;
      this.say({ level: "warning", text: `remove ${row.browser.name}, its profile with its logins? Ctrl+D again` });
    } else {
      this.removing = undefined;
      const name = row.browser.name;
      const removed = await this.act(async () => this.take(await this.deps.remove(row.browser.id)), `${name}: removed`);
      if (removed) {
        this.select(Math.min(this.selected, this.rows().length - 1));
        this.say({ level: "info", text: `${name}: removed` });
      } else {
        // said why
      }
    }
    this.deps.changed();
  }

  /** Any key but Ctrl+D after a first one: the removal is not asked any more. */
  keep(): void {
    if (this.removing !== undefined) {
      this.removing = undefined;
      this.message = undefined;
      this.deps.changed();
    } else {
      // nothing asked
    }
  }

  close(): void {
    this.stop();
    this.deps.close();
  }

  /** The selected browser's name as typed, renamed on the hub when it changed; false when refused. */
  private async apply(): Promise<boolean> {
    const row = this.rows()[this.selected];
    if (row?.kind !== "browser" || row.browser.id === DEFAULT_BROWSER || this.draft === row.browser.name) {
      return true; // nothing typed to apply
    } else {
      const problem = browserNameProblem(this.draft, (this.list?.browsers ?? []).filter((browser) => browser.id !== row.browser.id).map((browser) => browser.name));
      if (problem !== undefined) {
        this.say({ level: "warning", text: problem });
        return false;
      } else {
        const name = this.draft;
        return this.act(async () => this.take(await this.deps.rename(row.browser.id, name)), `${row.browser.name} is ${name} now`);
      }
    }
  }

  private take(list: BrowserList): void {
    if (this.list === undefined || list.revision >= this.list.revision) {
      const first = this.list === undefined;
      const before = this.rows()[this.selected];
      this.list = list;
      // the selected browser keeps its selection when others come or go
      const at = before?.kind === "browser" ? list.browsers.findIndex((browser) => browser.id === before.browser.id) : -1;
      if (first) {
        this.selected = 0;
        this.draft = list.browsers[0]?.name ?? "";
      } else if (at >= 0) {
        this.selected = at;
      } else {
        this.selected = Math.min(this.selected, this.rows().length - 1);
      }
      this.deps.changed();
    } else {
      // an older list than the one shown
    }
  }

  private async act(work: () => Promise<unknown>, done: string): Promise<boolean> {
    try {
      await work();
      this.say({ level: "info", text: done });
      return true;
    } catch (error) {
      this.say({ level: "warning", text: error instanceof Error ? error.message.replace(/^[a-z_]+: /, "") : String(error) });
      return false;
    }
  }

  private say(line: BrowsersLine | undefined): void {
    this.message = line;
  }
}
