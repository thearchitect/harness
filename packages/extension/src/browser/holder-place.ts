/**
 * harness - where the machine's browser's holder (holder.ts, nix/browser-holder.c) keeps its files in
 * a user's run directory: paths only, read without the holder's code (the testkit's ends of a
 * stand's browser read its pid).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { layoutOf } from "#protocol/layout.ts";

export type HolderPlace = {
  dir: string;
  socket: string;
  holderPid: string;
  chromePid: string;
  version: string;
  proxyCommand: string;
  ports: string;
  hubSession: string;
  modelTabs: string;
  /** The holder's log (protocol/log.ts, source `browser-holder`): a file a day. */
  log: string;
};

export function holderPlace(home: string): HolderPlace {
  const layout = layoutOf(home);
  const dir = layout.browserRun;
  return {
    dir,
    socket: join(dir, "holder.sock"),
    holderPid: join(dir, "holder.pid"),
    chromePid: join(dir, "chrome.pid"),
    version: join(dir, "holder.version"),
    proxyCommand: join(dir, "proxy-command"),
    ports: join(dir, "ports"),
    hubSession: join(dir, "hub-session"),
    modelTabs: join(dir, "model-tabs"),
    log: join(layout.log, "browser-holder"),
  };
}

/** A number of a file of the run directory, or undefined. */
export function readPid(path: string): number | undefined {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}
