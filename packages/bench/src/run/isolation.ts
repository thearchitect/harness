// What the bench promises the operator, checked rather than assumed: its hub and everything it starts
// end with it (no process of the bench's home outlives a command), and nothing of its sessions
// reaches the operator's own data (their hub's sessions, magic-context's store). A breach fails the
// command that saw it, naming what it found.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type BenchProcess = { pid: number; ppid: number; command: string };

/** The processes whose environment names `home` as their harness home: the bench hub's own, and all it started. */
export function homeProcesses(home: string): BenchProcess[] {
  const marker = `HARNESS_HOME=${home}`;
  const names = (environment: string[]): boolean => environment.includes(marker);
  switch (process.platform) {
    case "linux": {
      const found: BenchProcess[] = [];
      for (const entry of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
        const environment = readIfExists(join("/proc", entry, "environ"))?.split("\0");
        if (environment !== undefined && names(environment)) {
          const stat = readIfExists(join("/proc", entry, "stat")) ?? "";
          const ppid = Number(/\) \S+ (\d+)/.exec(stat)?.[1] ?? 0);
          const command = (readIfExists(join("/proc", entry, "cmdline")) ?? "").split("\0").join(" ").trim();
          found.push({ pid: Number(entry), ppid, command });
        } else {
          // another's, or gone, or not readable (another user's)
        }
      }
      return found;
    }
    case "darwin": {
      // ps -E appends a process's environment to its command line (the user's own processes)
      const table = execFileSync("ps", ["-A", "-E", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      return table
        .split("\n")
        .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
        .filter((match): match is RegExpExecArray => match !== null && names((match[3] ?? "").split(" ")))
        .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), command: (match[3] ?? "").split(` ${marker}`)[0] ?? "" }));
    }
    default:
      throw new Error(`the bench runs on Linux and macOS, not ${process.platform}`);
  }
}

/** A process as a line of a report. */
export function told(entry: BenchProcess): string {
  return `${entry.pid} (parent ${entry.ppid}): ${entry.command.slice(0, 300)}`;
}

/** The ids of the bench hub's sessions: the uuid that ends each session file's name. */
export function benchSessionIds(home: string): string[] {
  const ids: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of existsSync(dir) ? readdirSync(dir) : []) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else {
        const id = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(entry)?.[1];
        if (id !== undefined) {
          ids.push(id);
        } else {
          // not a session
        }
      }
    }
  };
  walk(join(home, "hub", "sessions"));
  return ids;
}

/**
 * Where the bench's sessions showed in the operator's own data: a session file of theirs with a
 * bench session's id, a session of magic-context's store with one. Only the sessions not in `before`
 * (those a command made): the bench's home keeps the sessions of earlier runs, some made before it
 * kept magic-context out, which are history, not this command's doing. None: an empty list.
 */
export async function operatorTraces(home: string, operatorHome: string, before: ReadonlySet<string> = new Set()): Promise<string[]> {
  const ids = new Set(benchSessionIds(home).filter((id) => !before.has(id)));
  const found: string[] = [];
  if (ids.size === 0) {
    return found;
  } else {
    const walk = (dir: string): void => {
      for (const entry of existsSync(dir) ? readdirSync(dir) : []) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          walk(path);
        } else if ([...ids].some((id) => basename(entry).includes(id))) {
          found.push(`a bench session in the operator's sessions: ${path}`);
        } else {
          // the operator's own
        }
      }
    };
    walk(join(operatorHome, "hub", "sessions"));

    const store = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "cortexkit", "magic-context", "context.db");
    if (existsSync(store)) {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(store, { readOnly: true });
      try {
        const list = [...ids];
        const rows = db.prepare(`SELECT session_id FROM session_meta WHERE session_id IN (${list.map(() => "?").join(",")})`).all(...list) as { session_id: string }[];
        for (const row of rows) {
          found.push(`a bench session in magic-context's store (${store}): ${row.session_id}`);
        }
      } finally {
        db.close();
      }
    } else {
      // no magic-context here
    }
    return found;
  }
}

function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}
