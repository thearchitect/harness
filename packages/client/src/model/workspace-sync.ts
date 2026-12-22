// A client's copy of its hubs' workspaces, and its changes of their tabs. Each hub's workspace has
// its confirmed copy — the newest revision an answer or an event brought (confirm: an older one
// never takes back a newer) — and an outbox of the changes made here (outbox.ts: one write in
// flight, the rest as the next). What the client shows is the confirmed copy with the pending
// changes applied by the hub's own rules (workspace-changes.ts), so an action shows at once and
// the hub's answer, applying the same changes, shows the same. A change that changes nothing in
// what is shown is not made: a reaction repeated (a tab seen again) costs nothing.

import type { WorkspaceData, WorkspaceTab } from "#protocol/hub.ts";
import { applyTabChanges, sameTabs, type TabChange } from "#protocol/workspace-changes.ts";
import type { RequestError } from "../connection.ts";
import { Outbox } from "./outbox.ts";

type HubWorkspace = { confirmed: WorkspaceData; outbox: Outbox<TabChange> };

export type WorkspaceSyncOptions = {
  /** One write of a hub's changes; resolves with the hub's answer. */
  send: (hub: string, changes: TabChange[]) => Promise<WorkspaceData>;
  /** The hub refused changes made here: they are gone from what is shown. */
  refused: (hub: string, error: RequestError, changes: TabChange[]) => void;
  /** What is shown changed. */
  changed: () => void;
};

export class WorkspaceSync {
  private readonly hubs = new Map<string, HubWorkspace>();
  /** What is shown, by hub: kept until its confirmed copy or its pending changes change. */
  readonly views = new Map<string, WorkspaceData>();

  private readonly options: WorkspaceSyncOptions;

  constructor(options: WorkspaceSyncOptions) {
    this.options = options;
  }

  /** A workspace a hub told (an answer, an event, the first read): kept unless a newer one is. */
  confirm(hub: string, workspace: WorkspaceData): void {
    const known = this.hubs.get(hub);
    if (known === undefined) {
      const outbox = new Outbox<TabChange>(
        (changes) => this.options.send(hub, changes).then((answer) => this.confirm(hub, answer)),
        (error, changes) => this.options.refused(hub, error, changes),
        () => this.show(hub),
      );
      this.hubs.set(hub, { confirmed: workspace, outbox });
      this.show(hub);
    } else if (workspace.revision >= known.confirmed.revision) {
      known.confirmed = workspace;
      this.show(hub);
    } else {
      // older than what is known: an answer that came after a newer event
    }
  }

  /** Changes a hub's tabs: shown at once, written in order. Nothing to change: nothing is sent. */
  change(hub: string, ...changes: TabChange[]): void {
    const known = this.hubs.get(hub);
    const shown = this.views.get(hub);
    if (known === undefined || shown === undefined) {
      throw new Error(`no workspace of hub ${hub} yet`);
    } else {
      let tabs: readonly WorkspaceTab[] = shown.tabs;
      let meant = 0;
      for (const change of changes) {
        const next = applyTabChanges(tabs, [change]);
        if (sameTabs(next, tabs)) {
          // changes nothing of what is shown: not sent
        } else {
          known.outbox.push(change);
          tabs = next;
          meant += 1;
        }
      }
      if (meant > 0) {
        this.show(hub);
      } else {
        // as shown already
      }
    }
  }

  /** The hub's connection is back: a write it lost goes again. */
  resume(hub: string): void {
    this.hubs.get(hub)?.outbox.resume();
  }

  /** Whether a hub has changes not confirmed yet. */
  pending(hub: string): number {
    return this.hubs.get(hub)?.outbox.pending().length ?? 0;
  }

  private show(hub: string): void {
    const known = this.hubs.get(hub);
    if (known === undefined) {
      return; // not known yet
    } else {
      const tabs = applyTabChanges(known.confirmed.tabs, known.outbox.pending());
      const before = this.views.get(hub);
      if (before !== undefined && before.revision === known.confirmed.revision && before.editing === known.confirmed.editing && sameTabs(before.tabs, tabs)) {
        return; // the same
      } else {
        this.views.set(hub, { ...known.confirmed, tabs: [...tabs] });
        this.options.changed();
      }
    }
  }
}
