// The files shown to the operator in a window's sessions (display_file's results; an older
// send_file's), and what the window's client does with them: its actions, and — the TUI's — the
// copies it keeps on its machine.
//
// The cards come from the store: the results of those tools in the tabs' journals (store
// shownFiles), looked through whole when a tab is first seen and by the range of each ④ after. A
// card is the file as its hub had it when shown: its path, name, size, time and type.
//
// The TUI (a desk of paths) keeps a copy of each card of another machine's hub in
// `~/.harness/client/files/<hub>/<session>/<name>`, made in pieces (`<name>.part`, resumed from its
// size) by the read planner's class P4 (store/planner.ts): in the background only while nothing else
// is read; an action on a copy not yet whole makes its rest P0 and waits for it. A copy is ready when
// its size and time are the card's (it is given the card's time when whole): nothing else is kept
// beside it, and it outlives the window. A file found changed on its hub (its size or time not the
// card's) stops its copy: its row says `changed since shown`, and only an action takes it again —
// the file as it is now. A file gone from its hub: `not on the hub`. The copies of a session go with
// it when its hub's list drops it. A hub on this machine needs no copy: the actions take its file
// where it is.
//
// The web and the app (a desk of bytes) keep no copies: an action reads the file whole into memory
// and gives it to the browser or the share sheet.

import { shownFileOf, type ShownCard } from "#protocol/documents/entries.ts";
import { RequestError } from "../connection.ts";
import type { Logger } from "#protocol/log.ts";
import { errorFields } from "#protocol/log.ts";
import { parseEntry } from "../store/ingest.ts";
import type { FileJob, FileSource } from "../store/planner.ts";
import type { SessionSync } from "../store/sync.ts";
import { readPiece, readWhole, type FileReader, type Piece } from "./fetch.ts";

/** What a file's row offers, in its order. */
export const FILE_ACTIONS = ["open", "save", "folder", "copy", "copy path", "hub path"] as const;
export type FileAction = (typeof FILE_ACTIONS)[number];

/** A file's size and modification time (ms). */
export type FileStat = { size: number; modified: number };

/** The disk under a client's copies (the TUI's), behind a port: this package touches no file itself. */
export type CopyStore = {
  /** A file's size and time; undefined when there is none. */
  stat(path: string): Promise<FileStat | undefined>;
  /** Bytes written at `offset` (what lies past it cut off; the directories made). */
  write(path: string, offset: number, bytes: Uint8Array): Promise<void>;
  /** A part made whole: renamed to its place, given the file's time. */
  seal(part: string, path: string, modified: number): Promise<void>;
  /** A file or a directory removed, whole; nothing when there is none. */
  remove(path: string): Promise<void>;
};

/** What a client does with a file: the TUI with paths on its machine, the web and the app with the bytes. */
export type FileDesk =
  | {
      kind: "paths";
      /** Where the copies are kept (`~/.harness/client/files`). */
      root: string;
      copies: CopyStore;
      /** The file opened by its default program. */
      open(path: string): Promise<void>;
      /** Its folder opened, the file selected where the system can. */
      reveal(path: string): Promise<void>;
      /** The file itself on the clipboard (not its path). */
      copyFile(path: string): Promise<void>;
      /** A copy in the downloads folder; the place it went, as the operator reads it. */
      save(path: string, name: string): Promise<string>;
    }
  | {
      kind: "bytes";
      /** The actions this client has (a platform that cannot do one has no button for it). */
      actions: readonly FileAction[];
      /** The bytes opened where the client runs (a browser's tab: opened at once, the bytes given when they come). */
      open(bytes: Promise<Uint8Array>, name: string, type: string): void;
      save(bytes: Uint8Array, name: string, type: string): void;
    };

/** What a row says of its file beside its actions: changed on its hub since shown, or gone from it. */
export type FileDrift = "changed" | "gone";

/** A tab of the window as the files see it: its hub, its session, its journal. */
export type FilesTab = { hub: string; sessionId: string; file: string | undefined };

/** A card of a session and its copy. */
type Copy = {
  key: string;
  hub: string;
  sessionId: string;
  card: ShownCard;
  /** The entry that showed it first. */
  n: number;
  /** The size and time the copy is made to (the card's; the hub's when it is taken again, or for an older send_file's card). */
  expected: FileStat | undefined;
  /** The bytes of the part so far (undefined: not looked at yet). */
  got: number | undefined;
  whole: boolean;
  drift: FileDrift | undefined;
  /** Whether an action waits on it (its pieces P0). */
  urgent: boolean;
  /** A read failed: left until an action. */
  failed: boolean;
  waiters: { resolve: (path: string) => void; reject: (error: unknown) => void }[];
};

const PART = ".part";

function keyOf(hub: string, card: ShownCard): string {
  return `${hub}\u0000${card.file.path}\u0000${card.file.modified ?? ""}`;
}

/** `report.pdf`, the second of the name: `report (2).pdf`. */
function numbered(name: string, index: number): string {
  if (index === 0) {
    return name;
  } else {
    const dot = name.lastIndexOf(".");
    return dot > 0 ? `${name.slice(0, dot)} (${index + 1})${name.slice(dot)}` : `${name} (${index + 1})`;
  }
}

export class ClientFiles implements FileSource {
  private readonly desk: FileDesk;
  private readonly copyText: (text: string) => void;
  private readonly sync: SessionSync;
  private readonly connection: (hub: string) => FileReader;
  private readonly home: () => string | undefined;
  private readonly tabs: () => readonly FilesTab[];
  private readonly log: () => Logger;
  private readonly now: () => number;
  /** The copies by key, in the order found. */
  private readonly copies = new Map<string, Copy>();
  /** The journals looked through whole (hub, file), with their session. */
  private readonly scanned = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  /** The planner, told when there is something to copy. */
  private replan: () => void = () => undefined;

  constructor(options: {
    desk: FileDesk;
    /** Text on the device's clipboard (a path). */
    copyText: (text: string) => void;
    sync: SessionSync;
    connection: (hub: string) => FileReader;
    home: () => string | undefined;
    tabs: () => readonly FilesTab[];
    log: () => Logger;
    now?: () => number;
  }) {
    this.desk = options.desk;
    this.copyText = options.copyText;
    this.sync = options.sync;
    this.connection = options.connection;
    this.home = options.home;
    this.tabs = options.tabs;
    this.log = options.log;
    this.now = options.now ?? Date.now;
    this.sync.onStored((stored) => {
      const session = this.scanned.get(`${stored.hub}\u0000${stored.file}`);
      if (session === undefined || stored.rows === undefined) {
        // not a tab's journal, or none of its entries taken
      } else if (stored.rows === "anew") {
        this.scan(stored.hub, stored.file, session, 0, Number.MAX_SAFE_INTEGER);
      } else {
        this.scan(stored.hub, stored.file, session, stored.rows.from, stored.rows.to);
      }
    });
    this.sync.onSessionsDropped((hub, sessions) => void this.drop(hub, sessions));
  }

  /** The planner that reads the copies' pieces (P0 for an action, P4 else). */
  plannedBy(planner: { useFiles(files: FileSource): void; replan(): void }): void {
    this.replan = () => planner.replan();
    planner.useFiles(this);
  }

  /** Told whenever what a row shows may have changed (a file found changed or gone). */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  /** The window's tabs as they are now: a journal not looked through yet is, whole. */
  refresh(): void {
    for (const tab of this.tabs()) {
      const key = tab.file !== undefined ? `${tab.hub}\u0000${tab.file}` : undefined;
      if (key === undefined || tab.file === undefined || this.scanned.has(key)) {
        // nothing written yet, or looked through
      } else {
        this.scanned.set(key, tab.sessionId);
        this.scan(tab.hub, tab.file, tab.sessionId, 0, Number.MAX_SAFE_INTEGER);
      }
    }
  }

  /** Whether a hub is this machine's: its files are taken where they are. */
  private local(hub: string): boolean {
    return this.desk.kind === "paths" && hub === this.home();
  }

  /** The actions a file of `hub` has in this client. */
  actionsOf(hub: string): readonly FileAction[] {
    if (this.desk.kind === "bytes") {
      return this.desk.actions;
    } else if (this.local(hub)) {
      return FILE_ACTIONS.filter((action) => action !== "copy path");
    } else {
      return FILE_ACTIONS;
    }
  }

  /** What a row of a card says beside its actions. */
  driftOf(hub: string, card: ShownCard): FileDrift | undefined {
    return this.copies.get(keyOf(hub, card))?.drift;
  }

  /** The cards of a session, the last shown first. */
  cardsOf(hub: string, sessionId: string): ShownCard[] {
    return [...this.copies.values()]
      .filter((copy) => copy.hub === hub && copy.sessionId === sessionId)
      .sort((a, b) => b.n - a.n)
      .map((copy) => copy.card);
  }

  private scan(hub: string, file: string, sessionId: string, from: number, to: number): void {
    void Promise.resolve(this.sync.store.shownFiles(hub, file, from, to))
      .then((lines) => {
        for (const line of lines) {
          const message = (parseEntry(line.line) as { message?: { toolName?: string; details?: unknown; isError?: boolean } } | undefined)?.message;
          const card = shownFileOf(message?.toolName, message?.details, message?.isError === true);
          if (card !== undefined) {
            this.found(hub, sessionId, line.n, card);
          } else {
            // a failed call, or a format this client does not read
          }
        }
      })
      .catch((error: unknown) => this.log().warn("files_scan_failed", { hub, file, ...errorFields(error) }));
  }

  /** A card found in a session: its copy (or its file on this machine) looked at. */
  private found(hub: string, sessionId: string, n: number, card: ShownCard): void {
    const key = keyOf(hub, card);
    const known = this.copies.get(key);
    if (known !== undefined) {
      known.n = Math.min(known.n, n);
    } else {
      const expected = card.file.modified !== undefined ? { size: card.file.size, modified: card.file.modified } : undefined;
      const copy: Copy = { key, hub, sessionId, card, n, expected, got: undefined, whole: false, drift: undefined, urgent: false, failed: false, waiters: [] };
      this.copies.set(key, copy);
      void this.look(copy)
        .catch((error: unknown) => this.log().warn("file_look_failed", { hub, name: card.file.name, ...errorFields(error) }))
        .finally(() => this.replan());
    }
  }

  /** What is on this machine of a card: its file of a local hub, or its copy and part. */
  private async look(copy: Copy): Promise<void> {
    if (this.desk.kind === "bytes") {
      return; // no copies: an action reads it
    } else if (this.local(copy.hub)) {
      const now = await this.desk.copies.stat(copy.card.file.path);
      copy.whole = true;
      copy.drift = now === undefined ? "gone" : copy.expected !== undefined && (now.size !== copy.expected.size || now.modified !== copy.expected.modified) ? "changed" : undefined;
      if (copy.drift !== undefined) {
        this.changed();
      } else {
        // as shown
      }
    } else {
      const path = this.copyPath(copy);
      const made = await this.desk.copies.stat(path);
      if (made !== undefined && this.ready(copy, made)) {
        copy.whole = true;
        copy.got = made.size;
      } else {
        copy.got = (await this.desk.copies.stat(`${path}${PART}`))?.size ?? 0;
      }
    }
  }

  /** Whether a copy on disk is the file the card names: its size and time; an older send_file's card, its size. */
  private ready(copy: Copy, made: FileStat): boolean {
    if (copy.expected !== undefined) {
      return made.size === copy.expected.size && made.modified === copy.expected.modified;
    } else {
      return copy.card.file.size > 0 && made.size === copy.card.file.size;
    }
  }

  /** Where a card's copy is: its hub's, its session's, its name (the later of two files of one name numbered). */
  private copyPath(copy: Copy): string {
    if (this.desk.kind !== "paths") {
      throw new Error("this client keeps no copies");
    } else {
      const namesakes = [...this.copies.values()]
        .filter((other) => other.hub === copy.hub && other.sessionId === copy.sessionId && other.card.file.name === copy.card.file.name)
        .sort((a, b) => a.n - b.n)
        .map((other) => other.card.file.path)
        .filter((path, index, paths) => paths.indexOf(path) === index);
      return `${this.desk.root}/${encodeURIComponent(copy.hub)}/${copy.sessionId}/${numbered(copy.card.file.name, namesakes.indexOf(copy.card.file.path))}`;
    }
  }

  // ── the planner's ─────────────────────────────────────────────────────────────

  urgent(): FileJob[] {
    return [...this.copies.values()].filter((copy) => copy.urgent && !copy.whole).map((copy) => this.job(copy));
  }

  /** The first copy not whole of the window's tabs, in their order: not changed, gone or failed. */
  next(online: ReadonlySet<string>): FileJob | undefined {
    if (this.desk.kind !== "paths") {
      return undefined;
    } else {
      const order = new Map(this.tabs().map((tab, index) => [`${tab.hub}\u0000${tab.sessionId}`, index]));
      const waiting = [...this.copies.values()]
        .filter((copy) => !copy.whole && copy.got !== undefined && copy.drift === undefined && !copy.failed && online.has(copy.hub) && !this.local(copy.hub) && order.has(`${copy.hub}\u0000${copy.sessionId}`))
        .sort((a, b) => (order.get(`${a.hub}\u0000${a.sessionId}`) ?? 0) - (order.get(`${b.hub}\u0000${b.sessionId}`) ?? 0) || a.n - b.n);
      const first = waiting[0];
      return first !== undefined ? this.job(first) : undefined;
    }
  }

  private job(copy: Copy): FileJob {
    return { hub: copy.hub, key: copy.key, step: () => this.step(copy) };
  }

  /** One piece of a copy: from its part's end, checked against what the copy is made to. */
  private async step(copy: Copy): Promise<void> {
    if (this.desk.kind !== "paths") {
      throw new Error("this client keeps no copies");
    } else {
      const desk = this.desk;
      const path = this.copyPath(copy);
      const offset = copy.got ?? 0;
      let piece: Piece;
      try {
        piece = await readPiece(this.connection(copy.hub), copy.card.file.path, offset);
      } catch (error) {
        this.failed(copy, error);
        return;
      }
      const expected = copy.expected ?? { size: piece.size, modified: piece.modified };
      if (piece.size !== expected.size || piece.modified !== expected.modified) {
        if (copy.drift !== "changed") {
          this.log().info("file_changed", { hub: copy.hub, name: copy.card.file.name });
          copy.drift = "changed";
          this.changed();
        } else {
          // told already
        }
        if (copy.urgent) {
          // an action takes it: the file as it is now, from its start (its next piece sets what it is made to)
          copy.got = 0;
          copy.expected = undefined;
        } else {
          // the background stops here: only an action takes it again
        }
      } else {
        copy.expected = expected;
        await this.store(desk, copy, path, offset, piece);
      }
    }
  }

  /** A piece written into the part; the part sealed once whole, and those waiting told. */
  private async store(desk: FileDesk & { kind: "paths" }, copy: Copy, path: string, offset: number, piece: Piece): Promise<void> {
    const expected = copy.expected ?? { size: piece.size, modified: piece.modified };
    const started = copy.got === 0 || copy.got === undefined ? this.now() : undefined;
    await desk.copies.write(`${path}${PART}`, offset, piece.bytes);
    copy.got = offset + piece.bytes.length;
    if (copy.got >= expected.size) {
      await desk.copies.seal(`${path}${PART}`, path, expected.modified);
      copy.whole = true;
      copy.urgent = false;
      this.log().info("file_copied", { hub: copy.hub, session: copy.sessionId, name: copy.card.file.name, bytes: copy.got, ...(started !== undefined ? { ms: this.now() - started } : {}) });
      for (const waiter of copy.waiters.splice(0)) {
        waiter.resolve(path);
      }
    } else if (piece.bytes.length === 0) {
      // the hub has less than it says: left until an action
      this.failed(copy, new Error(`${copy.card.file.path} ended at ${copy.got} of ${expected.size} bytes`));
    } else {
      // more to come
    }
  }

  private failed(copy: Copy, error: unknown): void {
    copy.urgent = false;
    if (error instanceof RequestError && error.code === "not_found") {
      this.log().info("file_gone", { hub: copy.hub, name: copy.card.file.name });
      copy.drift = "gone";
      this.changed();
    } else {
      copy.failed = true;
      this.log().warn("file_copy_failed", { hub: copy.hub, name: copy.card.file.name, ...errorFields(error) });
    }
    for (const waiter of copy.waiters.splice(0)) {
      waiter.reject(error);
    }
  }

  /** The copies of sessions a hub's list dropped: gone with them. */
  private async drop(hub: string, sessions: readonly string[]): Promise<void> {
    const gone = new Set(sessions);
    for (const [key, copy] of this.copies) {
      if (copy.hub === hub && gone.has(copy.sessionId)) {
        this.copies.delete(key);
      } else {
        // another session's
      }
    }
    if (this.desk.kind === "paths") {
      for (const session of sessions) {
        try {
          await this.desk.copies.remove(`${this.desk.root}/${encodeURIComponent(hub)}/${session}`);
        } catch (error) {
          this.log().warn("files_remove_failed", { hub, session, ...errorFields(error) });
        }
      }
    } else {
      // no copies
    }
  }

  // ── actions ──────────────────────────────────────────────────────────────────

  /**
   * An action on a file of a session shown on `hub`; what it did, as the operator reads it. The
   * bytes' `open` is given its window at once (a browser opens one only in the click's own turn).
   */
  async act(hub: string, sessionId: string, card: ShownCard, action: FileAction): Promise<string | undefined> {
    this.log().info("file_action", { hub, action, name: card.file.name });
    const desk = this.desk;
    if (action === "hub path") {
      this.copyText(card.file.path);
      return "the hub path is copied";
    } else if (desk.kind === "bytes") {
      const bytes = this.bytes(hub, card);
      switch (action) {
        case "open":
          desk.open(bytes, card.file.name, card.file.type);
          await bytes;
          return undefined;
        case "save":
          desk.save(await bytes, card.file.name, card.file.type);
          return undefined;
        case "folder":
        case "copy":
        case "copy path":
          throw new Error(`this client cannot ${action}`);
        default:
          throw new Error(`unknown action: ${String(action satisfies never)}`);
      }
    } else {
      const path = await this.taken(hub, sessionId, card);
      switch (action) {
        case "open":
          await desk.open(path);
          return undefined;
        case "save":
          return `saved to ${await desk.save(path, card.file.name)}`;
        case "folder":
          await desk.reveal(path);
          return undefined;
        case "copy":
          await desk.copyFile(path);
          return "the file is copied";
        case "copy path":
          this.copyText(path);
          return "the path is copied";
        default:
          throw new Error(`unknown action: ${String(action satisfies never)}`);
      }
    }
  }

  /** The file whole in memory (the web, the app): a file changed since shown is told on its row, its bytes as they are now. */
  private async bytes(hub: string, card: ShownCard): Promise<Uint8Array> {
    const key = keyOf(hub, card);
    try {
      const whole = await readWhole(this.connection(hub), card.file.path);
      const drift = card.file.modified !== undefined && (whole.size !== card.file.size || whole.modified !== card.file.modified) ? "changed" : undefined;
      this.mark(key, hub, card, drift);
      return whole.bytes;
    } catch (error) {
      if (error instanceof RequestError && error.code === "not_found") {
        this.mark(key, hub, card, "gone");
        throw new Error(`${card.file.name} is not on the hub`);
      } else {
        throw error;
      }
    }
  }

  private mark(key: string, hub: string, card: ShownCard, drift: FileDrift | undefined): void {
    const copy = this.copies.get(key);
    if (copy !== undefined && copy.drift !== drift && drift !== undefined) {
      copy.drift = drift;
      this.changed();
    } else if (copy === undefined && drift !== undefined) {
      this.copies.set(key, { key, hub, sessionId: "", card, n: 0, expected: undefined, got: undefined, whole: false, drift, urgent: false, failed: false, waiters: [] });
      this.changed();
    } else {
      // as it was
    }
  }

  /** The path an action takes: the file of a hub on this machine, or the copy, made whole first (its rest P0). */
  private async taken(hub: string, sessionId: string, card: ShownCard): Promise<string> {
    const key = keyOf(hub, card);
    let copy = this.copies.get(key);
    if (copy === undefined) {
      // shown before it was found in the store
      this.found(hub, sessionId, Number.MAX_SAFE_INTEGER, card);
      copy = this.copies.get(key) as Copy;
    } else {
      // known
    }
    if (this.local(hub)) {
      if (copy.drift === "gone" || (await (this.desk as FileDesk & { kind: "paths" }).copies.stat(card.file.path)) === undefined) {
        throw new Error(`${card.file.name} is not on the hub`);
      } else {
        return card.file.path;
      }
    } else if (copy.drift === "gone") {
      throw new Error(`${card.file.name} is not on the hub`);
    } else {
      return this.whole(copy);
    }
  }

  /** A copy made whole: at once when it is, else its rest read in P0; a changed one taken again as the file is now. */
  private async whole(copy: Copy): Promise<string> {
    const desk = this.desk as FileDesk & { kind: "paths" };
    const path = this.copyPath(copy);
    if (copy.got === undefined) {
      await this.look(copy);
    } else {
      // looked at
    }
    if (copy.whole && copy.drift === "changed") {
      // the copy is the file as shown: still the hub's now?
      const now = await readPiece(this.connection(copy.hub), copy.card.file.path, 0);
      const made = await desk.copies.stat(path);
      if (made !== undefined && made.size === now.size && made.modified === now.modified) {
        return path;
      } else {
        copy.whole = false;
        copy.got = 0;
        copy.expected = undefined;
      }
    } else if (copy.drift === "changed") {
      copy.got = 0;
      copy.expected = undefined;
    } else {
      // as shown
    }
    if (copy.whole) {
      return path;
    } else {
      copy.failed = false;
      copy.urgent = true;
      const done = new Promise<string>((resolve, reject) => copy.waiters.push({ resolve, reject }));
      this.replan();
      return done;
    }
  }
}
