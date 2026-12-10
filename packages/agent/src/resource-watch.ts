// What changed of what the session loaded (pi reads them when a session starts and at /reload, never
// in between): the instruction files (AGENTS.md, CLAUDE.md along the directories up from the cwd, and
// the agent directory's), the skills, prompt templates and extensions it loaded, the settings. The
// operator sees the list above the editor until a reload; a reload during a run sends the changed
// instructions to the model at once and reloads the rest when the run ends (extension/index.ts).
//
// A file counts as changed when its content differs from what it was when loaded (its absence a
// content too: an AGENTS.md that appears or goes counts); a write that leaves it as it was does not.
// A changed file written again is told again (the list as it was): the session reloads by every
// change, and during a run its instructions' new text reaches the model.
//
// The instruction files are those pi reads along the directories, and every one the session loaded
// (those referenced too: referenced-instructions.ts).
//
// A system's watch is a hint, not the record: it starts late (what changed before it runs is not
// told) and may name either file of a rename or none. So the files are compared when the watch
// starts and at every run's start (`recheck`, the agent's), besides at each event.

import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { existsSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { ChangedResource, ResourceKind } from "#protocol/state.ts";

/** The names pi reads as a directory's instructions (its resource loader's candidates). */
const INSTRUCTION_NAMES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

type Watched = { kind: ResourceKind; content: string | undefined };

/**
 * A file's content, undefined when there is no file of exactly that name: on a case-insensitive
 * filesystem AGENTS.MD opens AGENTS.md, which is one file, not two.
 */
function contentOf(path: string): string | undefined {
  try {
    const named = existsSync(path) && readdirSync(dirname(path)).includes(basename(path));
    return named && statSync(path).isFile() ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined; // unreadable: as if absent
  }
}

/** How a directory is watched: node's `fs.watch` (a test gives its own, to set the events' order). */
export type WatchDirectory = (dir: string, listener: () => void) => { close(): void };

export class ResourceWatch {
  private readonly onChange: (changed: ChangedResource[]) => void;
  private readonly watchDirectory: WatchDirectory;
  private watched = new Map<string, Watched>();
  private watchers: { close(): void }[] = [];
  private changed: ChangedResource[] = [];
  /** The content each changed file had when the list was last told. */
  private toldContent = new Map<string, string | undefined>();
  private cwd = "";

  constructor(onChange: (changed: ChangedResource[]) => void, watchDirectory: WatchDirectory = (dir, listener) => watch(dir, listener)) {
    this.onChange = onChange;
    this.watchDirectory = watchDirectory;
  }

  /** Every watched file compared again (a run's start): a change no event told is found here. */
  recheck(): void {
    this.check([...this.watched.keys()]);
  }

  /** What the session has loaded now: watched from here, nothing changed yet. */
  reset(session: AgentSession, agentDir: string): void {
    this.close();
    this.cwd = session.sessionManager.getCwd();
    const loader = session.resourceLoader;
    const watched = new Map<string, Watched>();
    const add = (path: string, kind: ResourceKind): void => {
      watched.set(path, { kind, content: contentOf(path) });
    };
    // every directory whose instructions pi reads: up from the cwd, and the agent directory
    const directories: string[] = [agentDir];
    for (let dir = this.cwd; ; dir = dirname(dir)) {
      directories.push(dir);
      if (dirname(dir) === dir) {
        break;
      } else {
        // its parent next
      }
    }
    for (const dir of directories) {
      for (const name of INSTRUCTION_NAMES) {
        add(join(dir, name), "instructions");
      }
    }
    for (const file of loader.getAgentsFiles().agentsFiles) {
      add(file.path, "instructions");
    }
    for (const skill of loader.getSkills().skills) {
      add(skill.filePath, "skill");
    }
    for (const prompt of loader.getPrompts().prompts) {
      add(prompt.filePath, "prompt");
    }
    for (const extension of loader.getExtensions().extensions) {
      if (contentOf(extension.resolvedPath) !== undefined) {
        add(extension.resolvedPath, "extension");
      } else {
        // a built-in one, or a directory's: nothing of it to read as one file
      }
    }
    add(join(agentDir, "settings.json"), "settings");
    add(join(this.cwd, ".harness", "settings.json"), "settings");
    this.watched = watched;
    this.changed = [];
    this.toldContent = new Map();
    this.onChange([]);

    // a directory's watch tells changes of its files (a file replaced by a rename too)
    const byDirectory = new Map<string, string[]>();
    for (const path of watched.keys()) {
      byDirectory.set(dirname(path), [...(byDirectory.get(dirname(path)) ?? []), path]);
    }
    for (const [dir, paths] of byDirectory) {
      if (existsSync(dir)) {
        try {
          this.watchers.push(
            this.watchDirectory(dir, () => {
              // a system names either file of a rename (the temporary one written, or the one replaced) or none
              // (macOS coalesces): every event reads the directory's watched files again, by their content
              this.check(paths);
            }),
          );
        } catch {
          // a directory that cannot be watched (permissions): its changes go unseen until a reload
        }
      } else {
        // no such directory: nothing in it to change
      }
    }
    // what changed between the files' reading and the watches' start: no event tells it
    this.recheck();
  }

  /** The files' contents against what was loaded: the list of changed ones, told when it differs. */
  private check(paths: string[]): void {
    let changed = this.changed;
    let rewritten = false;
    for (const path of paths) {
      const watched = this.watched.get(path);
      if (watched !== undefined) {
        const content = contentOf(path);
        const differs = content !== watched.content;
        const shown = path.startsWith(`${this.cwd}/`) ? relative(this.cwd, path) : path;
        const listed = changed.some((resource) => resource.path === shown);
        if (differs && !listed) {
          changed = [...changed, { path: shown, absolute: path, kind: watched.kind }];
          this.toldContent.set(path, content);
        } else if (!differs && listed) {
          changed = changed.filter((resource) => resource.path !== shown);
          this.toldContent.delete(path);
        } else if (differs && this.toldContent.get(path) !== content) {
          // changed again since it was told: the same list, told again
          rewritten = true;
          this.toldContent.set(path, content);
        } else {
          // as it was told
        }
      } else {
        // not one of the session's
      }
    }
    if (changed !== this.changed || rewritten) {
      this.changed = changed === this.changed ? [...changed] : changed;
      this.onChange(this.changed);
    } else {
      // nothing new
    }
  }

  close(): void {
    for (const watcher of this.watchers) {
      watcher.close();
    }
    this.watchers = [];
  }
}
