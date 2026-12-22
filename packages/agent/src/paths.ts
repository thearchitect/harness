// Where an agent finds its user's data and the bundle it runs from.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The user's harness directory: $HARNESS_HOME, else ~/.harness. */
export function dataDir(): string {
  const configured = process.env.HARNESS_HOME;
  return configured !== undefined && configured !== "" ? configured : join(homedir(), ".harness");
}

export type BundleLayout = {
  version: string;
  /** Entry points of the bundled pi packages, loaded after the harness extension. */
  extensionPaths: string[];
  skillPaths: string[];
  /** Bundled pi packages HARNESS_SKIP_PACKAGES left out, by name. */
  skipped: string[];
};

/** A bundled package's name from its directory (`…/node_modules/@scope/name`). */
function packageName(path: string): string {
  const at = path.lastIndexOf("/node_modules/");
  return at === -1 ? path : path.slice(at + "/node_modules/".length);
}

/**
 * The bundle as its manifest describes it (a checkout without one runs the harness extension
 * alone), plus HARNESS_EXTRA_EXTENSIONS: colon-separated extension paths loaded after the bundled
 * ones (a development extension, the test stand's scripted model), less HARNESS_SKIP_PACKAGES:
 * colon-separated names of bundled pi packages not loaded (the benchmark's agents run without
 * magic-context).
 */
export function bundleLayout(env: NodeJS.ProcessEnv = process.env): BundleLayout {
  const extra = (env.HARNESS_EXTRA_EXTENSIONS ?? "").split(":").filter((path) => path !== "");
  const skip = new Set((env.HARNESS_SKIP_PACKAGES ?? "").split(":").filter((name) => name !== ""));
  const path = env.HARNESS_MANIFEST;
  if (path === undefined || path === "") {
    return { version: "dev", extensionPaths: extra, skillPaths: [], skipped: [] };
  } else {
    const manifest = JSON.parse(readFileSync(path, "utf8")) as { harness: string; piExtensions?: string[] };
    const bundled = manifest.piExtensions ?? [];
    const kept = bundled.filter((entry) => !skip.has(packageName(entry)));
    const skipped = bundled.filter((entry) => skip.has(packageName(entry))).map(packageName);
    return { version: manifest.harness, extensionPaths: [...kept, ...extra], skillPaths: [], skipped };
  }
}
