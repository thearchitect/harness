// The identifiers a test's or a stand's copies of Harness.app and Harness Browser carry: never the
// real ones, which macOS keeps the operator's grants by and only the copies `harness __apps` places
// for the operator carry (hub/macos-signing.ts). Every stand's environment and every macOS smoke
// sets them through here; a test checks a copy with refuseRealIdentifier before it runs it.

import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { APP_ID_ENV, appIdentifier, BROWSER_ID_ENV, browserIdentifier, type AppIdentifiers } from "#hub/macos-signing.ts";

/** The test identifiers of Harness.app and Harness Browser. */
export const TEST_IDENTIFIERS: AppIdentifiers = {
  app: "io.github.thearchitect.harness.app.test",
  browser: "io.github.thearchitect.harness.browser.test",
};

/** The environment that makes a harness place its apps with the test identifiers. */
export const TEST_IDENTIFIERS_ENV: Record<string, string> = {
  [APP_ID_ENV]: TEST_IDENTIFIERS.app,
  [BROWSER_ID_ENV]: TEST_IDENTIFIERS.browser,
};

/**
 * Throws, before a test runs a copy of either app, when the copy carries a real identifier or none
 * can be read: a copy of a test never presents the identifier the operator's grants are kept by.
 */
export function refuseRealIdentifier(app: string): void {
  let identifier: string;
  try {
    identifier = execFileSync("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(app, "Contents", "Info.plist")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch (error) {
    throw new Error(`${app}: its identifier does not read, so it is not run: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (identifier === appIdentifier({}) || identifier === browserIdentifier({})) {
    throw new Error(`${app} carries the real identifier ${identifier}: a test never runs it`);
  } else {
    // a test's or the bundle's identifier
  }
}
