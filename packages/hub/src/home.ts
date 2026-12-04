// The user's harness directory: $HARNESS_HOME, else ~/.harness, in its layout (protocol/layout.ts).
// Created on first use with a `.gitignore` that ignores everything (it holds credentials and
// sessions) and private directories. Its layout's version and the moves between layouts are
// store/home.ts's; each file's format, its document's (protocol/documents).

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { layoutOf } from "#protocol/layout.ts";

export function harnessHome(): string {
  const configured = process.env.HARNESS_HOME;
  return configured !== undefined && configured !== "" ? configured : join(homedir(), ".harness");
}

/** The home ready for use: its directories made. */
export function ensureHome(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) {
    writeFileSync(ignore, "*\n");
  } else {
    // there already
  }
  const layout = layoutOf(dir);
  for (const sub of [layout.agent, layout.hub, layout.sessions, layout.client, layout.run, layout.locks, layout.log]) {
    mkdirSync(sub, { recursive: true, mode: 0o700 });
  }
}
