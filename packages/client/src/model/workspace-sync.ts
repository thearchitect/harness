// A client's copy of its hubs' workspaces, and its changes of their entries (tabs and separators). Each hub's workspace has
// its confirmed copy — the newest revision an answer or an event of this connection brought (copy.ts:
// a hub that came back with an older workspace is shown as it is) — and an outbox of the changes made here (outbox.ts: one write in
// flight, the rest as the next). What the client shows is the confirmed copy with the pending
// changes applied by the hub's own rules (workspace-changes.ts), so an action shows at once and
// the hub's answer, applying the same changes, shows the same. A change that changes nothing in
// what is shown is not made: a reaction repeated (a tab seen again) costs nothing.

import type { WorkspaceData, WorkspaceEntry } from "#protocol/hub.ts";
import { applyTabChanges, sameEntries, type TabChange } from "#protocol/workspace-changes.ts";
import type { RequestError } from "../connection.ts";
import { Copy } from "./copy.ts";
import { Outbox } from "./outbox.ts";

type HubWorkspace = { confirmed: Copy<WorkspaceData>; outbox: Outbox<TabChange> };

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

  /** A new connection to a hub: the first workspace it brings is taken whatever its revision. */
  begin(hub: string): void {
    this.hubs.get(hub)?.confirmed.begin();
  }

  /** A workspace a hub told (an answer, an event, the first read): kept unless a newer one is. */
  confirm(hub: string, workspace: WorkspaceData): void {
    const known = this.hubs.get(hub) ?? this.made(hub);
    if (known.confirmed.take(workspace)) {
      this.show(hub);
    } else {
      // older than what is known: an answer that came after a newer event
    }
  }

  private made(hub: string): HubWorkspace {
    const outbox = new Outbox<TabChange>(
      async (changes) => this.confirm(hub, await this.options.send(hub, changes)),
      (error, changes) => this.options.refused(hub, error, changes),
      () => this.show(hub),
    );
    const known: HubWorkspace = { confirmed: new Copy<WorkspaceData>((workspace) => workspace.revision), outbox };
    this.hubs.set(hub, known);
    return known;
  }

  /** Changes a hub's entries: shown at once, written in order. Nothing to change: nothing is sent. */
  change(hub: string, ...changes: TabChange[]): void {
    const known = this.hubs.get(hub);
    const shown = this.views.get(hub);
    if (known === undefined || shown === undefined) {
      throw new Error(`no workspace of hub ${hub} yet`);
    } else {
      let entries: readonly WorkspaceEntry[] = shown.entries;
      let meant = 0;
      for (const change of changes) {
        const next = applyTabChanges(entries, [change]);
        if (sameEntries(next, entries)) {
          // changes nothing of what is shown: not sent
        } else {
          known.outbox.push(change);
          entries = next;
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
    const confirmed = known?.confirmed.value;
    if (known === undefined || confirmed === undefined) {
      return; // not known yet
    } else {
      const entries = applyTabChanges(confirmed.entries, known.outbox.pending());
      const before = this.views.get(hub);
      if (before !== undefined && before.revision === confirmed.revision && before.editing === confirmed.editing && sameEntries(before.entries, entries)) {
        return; // the same
      } else {
        this.views.set(hub, { ...confirmed, entries: [...entries] });
        this.options.changed();
      }
    }
  }
}
