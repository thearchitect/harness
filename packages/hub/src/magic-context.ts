// harness's own magic-context lives in its home (~/.harness/magic-context: its data and its user
// configuration, the agent sets its variables). Its first start finds what magic-context kept
// before, shared with every other magic-context of the machine (pi's, OpenCode's), and takes a copy
// of it once: the hub copies its data and its user configuration there when the directory is
// missing, the originals untouched (theirs). Idempotent where the hub starts, so an older harness
// beside a newer one breaks nothing: no layout step of the home.

import { constants, copyFileSync, cpSync, chmodSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { layoutOf } from "#protocol/layout.ts";
import { withFileLock } from "#store/lock.ts";

/** Where magic-context kept its data and its user configuration before harness had its own. */
export type MagicContextSources = { data: string; config: string };

/**
 * magic-context's own places, as it finds them (its getMagicContextStorageResolution and its
 * configHome): the data under $XDG_DATA_HOME or ~/.local/share, the configuration under an
 * absolute $XDG_CONFIG_HOME or ~/.config.
 */
export function magicContextSources(env: NodeJS.ProcessEnv, home: string = homedir()): MagicContextSources {
  const dataHome = env.XDG_DATA_HOME?.trim();
  const configHome = env.XDG_CONFIG_HOME;
  return {
    data: join(dataHome !== undefined && dataHome !== "" ? dataHome : join(home, ".local", "share"), "cortexkit", "magic-context"),
    config: join(configHome !== undefined && isAbsolute(configHome) ? configHome : join(home, ".config"), "cortexkit", "magic-context.jsonc"),
  };
}

/**
 * The copy, once: nothing when `<home>/magic-context` is there; else the data's directory and the
 * configuration's file copied into it (cloned where the filesystem can, APFS), an absent source
 * none of it (an empty directory). Made beside it and renamed whole, under a lock: a copy cut short
 * leaves no directory that would count as made. Returns what it copied; undefined: it was there.
 */
export function copyMagicContext(home: string, from: MagicContextSources): { data?: string; config?: string } | undefined {
  const layout = layoutOf(home);
  const target = layout.magicContext;
  mkdirSync(layout.run, { recursive: true, mode: 0o700 });
  return withFileLock(join(layout.run, "magic-context-copy.lock"), () => {
    if (existsSync(target)) {
      return undefined;
    } else {
      const made = `${target}.copying`;
      rmSync(made, { recursive: true, force: true });
      const data = existsSync(from.data);
      if (data) {
        cpSync(from.data, made, { recursive: true, mode: constants.COPYFILE_FICLONE });
      } else {
        mkdirSync(made);
      }
      // a copy keeps no mode of its top directory: private, as magic-context keeps its own
      chmodSync(made, 0o700);
      const config = existsSync(from.config);
      if (config) {
        copyFileSync(from.config, join(made, "magic-context.jsonc"), constants.COPYFILE_FICLONE);
      } else {
        // no configuration of magic-context's: harness's starts empty
      }
      renameSync(made, target);
      return { ...(data ? { data: from.data } : {}), ...(config ? { config: from.config } : {}) };
    }
  });
}
