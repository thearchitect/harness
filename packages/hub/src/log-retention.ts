// Every log the hub's machine keeps for this user has an owner that removes it and a period
// (docs/operations/data.md, Logs). This is the hub's part, one pass at its start and every hour:
//
//   log/<source>/<day>.jsonl      days older than `log.retentionDays`
//   log/agents/<agent>.stderr     once that agent no longer runs and the file is older than that
//   log/browser-host/<day>.stderr the browser host's output (browsers.ts), days older than that
//   log/hub-service.log           launchd's file of the macOS service (its plist): what it holds
//                                 moved into log/hub-service/<day>.log, days older than that removed
//   update/<phase>.log            an update's phases, older than that
//   <session workspace>/{bash,tasks}/<time>-<call>/
//                                 a command's or task's logs, in sessions whose agent does not run
//                                 now, once their newest file is older than `commands.logRetentionDays`
//
// Nothing else of a session's workspace is touched (plans, notes, task files, worktrees), and a
// workspace is never removed whole. Each kind that removed anything is told once (logs_removed).

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, truncateSync } from "node:fs";
import { lstat, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { layoutOf, type Layout } from "#protocol/layout.ts";
import { LOG_SOURCES, logDay } from "#protocol/log.ts";
import { COMMAND_LOG_KINDS, isCommandLogDir, sessionWorkspaceRoot } from "#store/session-workspace.ts";
import { sweepLogDays, type Removed } from "./log-files.ts";

const DAY_MS = 24 * 3600 * 1000;

export type RetentionKind = "jsonl" | "agent-stderr" | "rotated" | "update-logs" | "command-logs";

export type LogRetentionEvent = { event: "logs_removed"; kind: RetentionKind; count: number; bytes: number };

/** A session as the hub's index knows it: enough to name its workspace (its header's cwd and time). */
export type RetentionSession = { id: string; cwd: string; created: number };

export type LogRetentionOptions = {
  /** The harness home. */
  home: string;
  now: () => number;
  /** The periods, read at each pass: a change counts from the next. */
  days: { logs(): number; commands(): number };
  /** Whether the agent of this id runs now. */
  runningAgent(id: string): boolean;
  /** Whether an agent of this session runs now. */
  runningSession(id: string): boolean;
  log(event: LogRetentionEvent): void;
};

export class LogRetention {
  private readonly options: LogRetentionOptions;
  private readonly layout: Layout;

  constructor(options: LogRetentionOptions) {
    this.options = options;
    this.layout = layoutOf(options.home);
  }

  /** One pass over every log the hub owns; `sessions`, the sessions of its index. */
  async pass(sessions: readonly RetentionSession[]): Promise<void> {
    const now = this.options.now();
    const logDays = this.options.days.logs();
    this.moveServiceLog();
    this.told("jsonl", sweepLogDays(LOG_SOURCES.map((source) => join(this.layout.log, source)), "jsonl", logDays, now));
    this.told("agent-stderr", await this.agentsStderr(now - logDays * DAY_MS));
    this.told("rotated", [...sweepLogDays([this.layout.browserHostLog], "stderr", logDays, now), ...sweepLogDays([this.layout.hubServiceDays], "log", logDays, now)]);
    this.told("update-logs", await this.updateLogs(now - logDays * DAY_MS));
    this.told("command-logs", await this.commandLogs(sessions, now - this.options.days.commands() * DAY_MS));
  }

  private told(kind: RetentionKind, removed: readonly Removed[]): void {
    if (removed.length > 0) {
      this.options.log({ event: "logs_removed", kind, count: removed.length, bytes: removed.reduce((sum, each) => sum + each.bytes, 0) });
    } else {
      // nothing of this kind was old
    }
  }

  /**
   * launchd's file of the service, which it opens to append (O_APPEND): what it holds goes to the day
   * of its last write, and the file is emptied in place, launchd's next line written at its new end.
   * The hub writes there only through its own stdout and stderr, never while this runs.
   */
  private moveServiceLog(): void {
    const live = this.layout.hubServiceLog;
    const held = existsSync(live) ? statSync(live) : undefined;
    if (held === undefined || held.size === 0) {
      // no service, or nothing written since the last pass
    } else {
      mkdirSync(this.layout.hubServiceDays, { recursive: true, mode: 0o700 });
      appendFileSync(join(this.layout.hubServiceDays, `${logDay(held.mtimeMs)}.log`), readFileSync(live), { mode: 0o600 });
      truncateSync(live, 0);
    }
  }

  /** Agents' stderr, of agents that ended, last written before `before`. */
  private async agentsStderr(before: number): Promise<Removed[]> {
    const removed: Removed[] = [];
    for (const entry of await entriesOf(this.layout.agentStderr)) {
      const agent = entry.isFile() && entry.name.endsWith(".stderr") ? entry.name.slice(0, -".stderr".length) : undefined;
      if (agent === undefined) {
        // no agent's stderr: not this pass's
      } else if (this.options.runningAgent(agent)) {
        // its agent runs: it may still write
      } else {
        removed.push(...(await removedIfOld(join(this.layout.agentStderr, entry.name), before)));
      }
    }
    return removed;
  }

  /** An update's phases' logs, last written before `before` (its state and lock are no logs). */
  private async updateLogs(before: number): Promise<Removed[]> {
    const removed: Removed[] = [];
    for (const entry of await entriesOf(this.layout.update)) {
      if (entry.isFile() && entry.name.endsWith(".log")) {
        removed.push(...(await removedIfOld(join(this.layout.update, entry.name), before)));
      } else {
        // the update's state, its lock: not logs
      }
    }
    return removed;
  }

  /**
   * The commands' and tasks' logs of the sessions whose agent does not run now (a background task
   * silent for a month keeps its log), each directory whose newest file was written before `before`.
   */
  private async commandLogs(sessions: readonly RetentionSession[], before: number): Promise<Removed[]> {
    const removed: Removed[] = [];
    for (const session of sessions) {
      if (this.options.runningSession(session.id)) {
        // its agent runs: its tasks may still write, or be read
      } else if (session.cwd === "" || !Number.isFinite(session.created)) {
        // a journal without a whole header names no workspace
      } else {
        const workspace = await sessionWorkspaceRoot(session.cwd, { id: session.id, timestamp: new Date(session.created).toISOString() });
        for (const kind of COMMAND_LOG_KINDS) {
          for (const entry of await entriesOf(join(workspace, kind))) {
            if (entry.isDirectory() && isCommandLogDir(entry.name)) {
              const dir = join(workspace, kind, entry.name);
              const tree = await treeOf(dir);
              if (tree.newest < before) {
                await rm(dir, { recursive: true, force: true });
                removed.push({ path: dir, bytes: tree.bytes });
              } else {
                // written lately
              }
            } else {
              // a task file, a plan, a folder of another's: never a log of this pass
            }
          }
        }
      }
    }
    return removed;
  }
}

/** A directory's entries; none when it is not there. */
async function entriesOf(dir: string): Promise<{ name: string; isFile(): boolean; isDirectory(): boolean }[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return [];
    } else {
      throw error;
    }
  }
}

/** The file removed when it was last written before `before`: what it held. */
async function removedIfOld(path: string, before: number): Promise<Removed[]> {
  const stats = await stat(path);
  if (stats.mtimeMs < before) {
    await rm(path, { force: true });
    return [{ path, bytes: stats.size }];
  } else {
    return [];
  }
}

/** The newest write in a directory (its own time when it holds no file) and the bytes of its files; links not followed. */
async function treeOf(dir: string): Promise<{ newest: number; bytes: number }> {
  let newest = (await lstat(dir)).mtimeMs;
  let bytes = 0;
  let files = 0;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isDirectory()) {
      // its files count, not its own time
    } else {
      const stats = await lstat(join(entry.parentPath, entry.name));
      newest = files === 0 ? stats.mtimeMs : Math.max(newest, stats.mtimeMs);
      bytes += stats.size;
      files += 1;
    }
  }
  return { newest, bytes };
}
