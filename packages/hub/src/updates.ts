// The hub's side of an update of harness in its configuration (protocol/update-run.ts): it starts
// `harness update` — the mechanics, cli/src/update/ — as its own children, apart from itself (their
// process group, no terminal), and follows the update's state document, whoever writes it (a
// terminal's `harness update` too), telling its clients by its status. It never writes the state, but
// for one thing: a run harness was updated past another way (bumped from another revision than the
// one the hub runs, waiting) is removed when the hub starts — its switch would take harness back
// (`update_superseded`).
//
// The recipe is the running bundle's: its manifest's `update` (nix/package.nix, the package's
// `update`); without one the configuration updates harness its own way and the hub offers nothing.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { entry } from "#protocol/app-root.ts";
import { UPDATE_RUN } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { updateSuperseded, type UpdateRecipe, type UpdateRun } from "#protocol/update-run.ts";
import { DocumentFile } from "#store/document-file.ts";

/** The recipe of a bundle's manifest (HARNESS_MANIFEST), or undefined: its configuration declares none. */
export function readRecipe(manifest: string | undefined): UpdateRecipe | undefined {
  if (manifest === undefined || manifest === "" || !existsSync(manifest)) {
    return undefined;
  } else {
    const update = (JSON.parse(readFileSync(manifest, "utf8")) as { update?: Partial<UpdateRecipe> | null }).update;
    const complete = update !== undefined && update !== null && typeof update.dir === "string" && typeof update.bump === "string" && typeof update.build === "string" && typeof update.switch === "string";
    return complete ? (update as UpdateRecipe) : undefined;
  }
}

/** What an update's process is asked to do: `harness update <what>`. */
export type UpdateCommand = "prepare" | "build" | "cancel" | "switch" | "rollback";

export type HubUpdateEvent =
  | { event: "update_command"; what: UpdateCommand; pid?: number }
  | { event: "update_command_failed"; what: UpdateCommand; code: number | null }
  | { event: "update_superseded"; from: string; running: string };

export type HubUpdatesOptions = {
  home: string;
  /** The running bundle's manifest (its recipe). */
  manifest: string | undefined;
  /** The revision the hub runs (its harness version). */
  revision: string;
  env: NodeJS.ProcessEnv;
  /** How `harness update` is started (default: this bundle's cli entry, by this Node). */
  command?: (args: string[]) => [string, ...string[]];
  log: (event: HubUpdateEvent) => void;
  /** The update's state changed (the hub tells its clients). */
  changed: () => void;
};

export class HubUpdates {
  private readonly options: HubUpdatesOptions;
  private readonly file: DocumentFile<typeof UPDATE_RUN.schema>;
  private readonly recipe: UpdateRecipe | undefined;
  private watcher: FSWatcher | undefined;
  private last = "";

  constructor(options: HubUpdatesOptions) {
    this.options = options;
    this.recipe = readRecipe(options.manifest);
    const layout = layoutOf(options.home);
    this.file = new DocumentFile(UPDATE_RUN, layout.updateRun, { report: () => undefined, shared: true });
    const found = this.run();
    if (found.from !== undefined && updateSuperseded(found, options.revision)) {
      this.file.remove();
      options.log({ event: "update_superseded", from: found.from, running: options.revision });
    } else {
      // none, or one still the hub's: followed as it is
    }
    if (this.recipe !== undefined) {
      mkdirSync(layout.update, { recursive: true, mode: 0o700 });
      // the update's process writes the state by renames: the directory's events tell each
      this.watcher = watch(layout.update, () => this.follow());
      this.last = JSON.stringify(this.run());
    } else {
      // no recipe: nothing to follow
    }
  }

  /** What clients are told (none: the configuration declares no recipe and no update was ever run). */
  status(): { recipe: boolean; run: UpdateRun; revision: string } {
    return { recipe: this.recipe !== undefined, run: this.run(), revision: this.options.revision };
  }

  run(): UpdateRun {
    return this.file.read() as UpdateRun;
  }

  /** `harness update <what>` apart from the hub: its own process group, no terminal; its output in update/<phase>.log. */
  start(what: UpdateCommand): Promise<void> {
    if (this.recipe === undefined) {
      return Promise.reject(new Error("this hub's configuration declares no update: it updates harness its own way (docs/operations/install.md)"));
    } else {
      const [program, ...args] = this.options.command?.(["update", what]) ?? [process.execPath, entry("cli"), "update", what];
      return new Promise((resolve, reject) => {
        const child = spawn(program, args, { env: this.options.env, stdio: "ignore", detached: true });
        child.on("error", reject);
        child.on("spawn", () => {
          this.options.log({ event: "update_command", what, ...(child.pid !== undefined ? { pid: child.pid } : {}) });
          resolve();
        });
        child.on("exit", (code) => {
          if (code === 0) {
            // done: its state says so
          } else {
            this.options.log({ event: "update_command_failed", what, code });
          }
          this.follow();
        });
        child.unref();
      });
    }
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = undefined;
  }

  private follow(): void {
    const now = JSON.stringify(this.run());
    if (now !== this.last) {
      this.last = now;
      this.options.changed();
    } else {
      // the same state (another file of the directory changed: a phase's log)
    }
  }
}
