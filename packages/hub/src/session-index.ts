// The hub's index of the user's session files: the one owner of what the hub read of them. Per file
// it keeps what the session list shows (its summary) and, once read, its current branch, both by the
// file's modification time and size: a file is read again only when it changed (pi appends to a
// session file entry by entry, so a change is always visible to both). sessions_list and
// session_read go through it; an agent keeps its own (another process).

import { parseSessionEntries, SessionManager, type SessionHeader } from "@earendil-works/pi-coding-agent";
import { readFileSync, statSync, type Stats } from "node:fs";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ownSubagentMark } from "#protocol/entry-types.ts";
import type { SessionListItem } from "#protocol/hub.ts";

export type SessionSummary = Omit<SessionListItem, "agent">;

/** A file's identity for the index: it changed when one of them did. */
type Version = { mtime: number; size: number };

type Indexed = Version & {
  /** Undefined: not a session file (no session header first). */
  summary: SessionSummary | undefined;
  /** Its current branch, read when first asked for. */
  branch?: { id: string }[];
};

/** What the index read from disk, for its log and its tests. */
export type IndexRead = { path: string; what: "summary" | "branch" };

type Message = { role?: unknown; content?: unknown; timestamp?: unknown };
type RawEntry = { type?: unknown; timestamp?: unknown; name?: unknown; message?: Message };

/** A message's text, as pi's session list takes it: a string, or its text blocks joined. */
function textOf(message: Message): string {
  if (typeof message.content === "string") {
    return message.content;
  } else if (Array.isArray(message.content)) {
    return (message.content as { type?: unknown; text?: unknown }[])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join(" ");
  } else {
    return ""; // no content
  }
}

/**
 * A session file's summary, as pi's session list makes it (SessionManager.list: its header, the last
 * name given, the count of messages on every branch, the first user message with text, its last
 * activity); undefined for a file whose first entry is no session header. session-index.test.ts
 * holds it to pi's own list. A subagent's session (its own harness-subagent entry) says so.
 */
export function summarize(path: string, content: string, stats: Stats): SessionSummary | undefined {
  const [first, ...entries] = parseSessionEntries(content) as RawEntry[];
  if (first === undefined || first.type !== "session") {
    return undefined;
  } else {
    const header = first as unknown as SessionHeader;
    let name: string | undefined;
    let messageCount = 0;
    let firstMessage = "";
    let lastActivity: number | undefined;
    let subagent = false;
    for (const entry of entries) {
      if (entry.type === "session_info") {
        name = typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : undefined;
      } else if (entry.type === "message" && entry.message !== undefined) {
        messageCount += 1;
        const message = entry.message;
        const spoken = typeof message.role === "string" && "content" in message && (message.role === "user" || message.role === "assistant");
        if (spoken) {
          const at = typeof message.timestamp === "number" ? message.timestamp : new Date(String(entry.timestamp)).getTime();
          lastActivity = Number.isNaN(at) ? lastActivity : Math.max(lastActivity ?? 0, at);
          const text = textOf(message);
          firstMessage = firstMessage === "" && message.role === "user" ? text : firstMessage;
        } else {
          // a tool result or a custom message: counted, not spoken
        }
      } else if (ownSubagentMark(entry as { type: string }, header.id) !== undefined) {
        subagent = true;
      } else {
        // another kind of entry
      }
    }
    const created = new Date(header.timestamp).getTime();
    const modified = lastActivity !== undefined && lastActivity > 0 ? lastActivity : !Number.isNaN(created) ? created : stats.mtimeMs;
    return {
      id: header.id,
      path,
      cwd: typeof header.cwd === "string" ? header.cwd : "",
      ...(name !== undefined ? { name } : {}),
      created,
      modified,
      mtime: stats.mtimeMs,
      messageCount,
      firstMessage: firstMessage !== "" ? firstMessage : "(no messages)",
      ...(subagent ? { subagent: true as const } : {}),
    };
  }
}

export class SessionIndex {
  private readonly files = new Map<string, Indexed>();
  private readonly root: string;
  private readonly onRead: (read: IndexRead) => void;

  /** `root`: the sessions directory (one directory of session files per cwd); `onRead`: each file read. */
  constructor(root: string, onRead: (read: IndexRead) => void = () => undefined) {
    this.root = root;
    this.onRead = onRead;
  }

  /** The sessions of one cwd's directory, or of all; the latest first. */
  async list(cwdDir?: { dir: string; cwd: string }): Promise<SessionSummary[]> {
    const dirs = cwdDir !== undefined ? [cwdDir.dir] : await this.dirs();
    const paths = (await Promise.all(dirs.map((dir) => this.filesOf(dir)))).flat();
    const listed = new Set(paths);
    for (const known of [...this.files.keys()]) {
      if (!listed.has(known) && (cwdDir === undefined || known.startsWith(`${cwdDir.dir}/`))) {
        this.files.delete(known); // gone
      } else {
        // still there, or outside what was listed
      }
    }
    const wanted = cwdDir !== undefined ? resolve(cwdDir.cwd) : undefined;
    return paths
      .flatMap((path) => {
        const summary = this.indexed(path)?.summary;
        // a directory given lists the sessions of its cwd (pi's list of a directory of its own)
        return summary !== undefined && (wanted === undefined || (summary.cwd !== "" && resolve(summary.cwd) === wanted)) ? [summary] : [];
      })
      .sort((a, b) => b.modified - a.modified);
  }

  /** A session file's current branch; undefined when the file is gone or is no session. */
  branch(path: string): { id: string }[] | undefined {
    const indexed = this.indexed(path);
    if (indexed === undefined || indexed.summary === undefined) {
      return undefined;
    } else if (indexed.branch !== undefined) {
      return indexed.branch;
    } else {
      this.onRead({ path, what: "branch" });
      indexed.branch = SessionManager.open(path).getBranch();
      return indexed.branch;
    }
  }

  /** The file's version now, its entry read again when it changed; undefined when it is gone. */
  private indexed(path: string): Indexed | undefined {
    let stats: Stats;
    try {
      stats = statSync(path);
    } catch {
      this.files.delete(path);
      return undefined; // gone
    }
    const known = this.files.get(path);
    if (known !== undefined && known.mtime === stats.mtimeMs && known.size === stats.size) {
      return known;
    } else {
      this.onRead({ path, what: "summary" });
      let summary: SessionSummary | undefined;
      try {
        summary = summarize(path, readFileSync(path, "utf8"), stats);
      } catch {
        summary = undefined; // unreadable: listed as no session, read again when it changes
      }
      const indexed: Indexed = { mtime: stats.mtimeMs, size: stats.size, summary };
      this.files.set(path, indexed);
      return indexed;
    }
  }

  private async dirs(): Promise<string[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => []);
    return entries.filter((entry) => entry.isDirectory() || entry.isSymbolicLink()).map((entry) => join(this.root, entry.name));
  }

  private async filesOf(dir: string): Promise<string[]> {
    const names = await readdir(dir).catch(() => []);
    return names.filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
  }
}
