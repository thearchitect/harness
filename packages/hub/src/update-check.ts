// What is new for a running harness bundle, as a hub and a window each ask it of their own (the hub
// lives with its window or longer: as a service it is the one that runs for days). Asked at start and
// every UPDATE_CHECK_MS:
//
// - installed: another bundle is installed than the one running — the process runs the old one until
//   it starts again (a `nix profile upgrade`, a system rebuild);
// - commits: what the master branch has over the running revision — one GitHub API request
//   (compare): the number of new commits, when the latest landed, and the pin changes of the CI's
//   "Update bundle pins" commits (nix/update.sh writes one "<component> <old> -> <new>" line per
//   change into their body: the format is a contract between the two).
//
// HARNESS_UPDATE_CHECK=off asks nothing (machines without the network, the tests of the product).

import { realpath } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import type { Clock } from "#protocol/clock.ts";
import type { BundleNews } from "#protocol/hub.ts";

const REPOSITORY_API = "https://api.github.com/repos/thearchitect/harness";
const REQUEST_TIMEOUT_MS = 10_000;
/** How often a running process asks again. */
export const UPDATE_CHECK_MS = 60 * 60 * 1000;
const PIN_COMMIT_SUBJECT = "Update bundle pins";
const PIN_LINE = /^(\S+) (\S+) -> (\S+)$/;

/** A pinned component that changed between the running revision and master. */
export type PinChange = { component: string; from: string; to: string };

export type UpdateState =
  | { kind: "checking" }
  | { kind: "dev" }
  /** HARNESS_UPDATE_CHECK=off: not asked (machines without the network, tests of the product). */
  | { kind: "off" }
  | { kind: "current" }
  | { kind: "available"; count: number; latest: Date; changes: PinChange[] }
  | { kind: "failed"; reason: string };

type Commit = { commit: { message: string; committer: { date: string } } };

/**
 * What master has over the running revision. A revision that is not a
 * commit SHA (a dev or dirty build) is not checked.
 */
export async function checkUpdates(revision: string, fetchImpl: typeof fetch): Promise<UpdateState> {
  if (!/^[0-9a-f]{7,40}$/.test(revision)) {
    return { kind: "dev" };
  } else {
    try {
      const compare = (await getJson(fetchImpl, `compare/${revision}...master`)) as {
        ahead_by?: unknown;
        commits?: unknown;
      };
      if (typeof compare.ahead_by !== "number" || !Array.isArray(compare.commits)) {
        throw new Error("unexpected compare response");
      } else if (compare.ahead_by === 0) {
        return { kind: "current" };
      } else {
        const commits = compare.commits as Commit[];
        // GitHub lists at most 250 commits: past that, the latest is asked for separately.
        const head = commits.length >= compare.ahead_by ? commits.at(-1) : ((await getJson(fetchImpl, "commits/master")) as Commit);
        const latest = new Date(head?.commit.committer.date ?? Number.NaN);
        if (Number.isNaN(latest.getTime())) {
          throw new Error("unexpected commit response");
        } else {
          return {
            kind: "available",
            count: compare.ahead_by,
            latest,
            changes: pinChanges(commits.map((entry) => entry.commit.message)),
          };
        }
      }
    } catch (error) {
      return { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
    }
  }
}

async function getJson(fetchImpl: typeof fetch, endpoint: string): Promise<unknown> {
  const response = await fetchImpl(`${REPOSITORY_API}/${endpoint}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "harness" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.ok) {
    return response.json();
  } else if (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") {
    throw new Error("GitHub rate limit");
  } else if (response.status === 404) {
    throw new Error("revision not found on GitHub");
  } else {
    throw new Error(`HTTP ${response.status}`);
  }
}

/**
 * The pin changes of "Update bundle pins" commits, oldest first: each
 * component from its first old version to its last new one; a component back
 * at its old version did not change.
 */
export function pinChanges(messages: readonly string[]): PinChange[] {
  const changes = new Map<string, PinChange>();
  for (const message of messages) {
    const [subject = "", ...body] = message.split("\n");
    if (subject.trim() === PIN_COMMIT_SUBJECT) {
      for (const line of body) {
        const match = PIN_LINE.exec(line.trim());
        if (match === null) {
          // not a pin line (blank, or prose)
        } else {
          const [, component = "", from = "", to = ""] = match;
          const known = changes.get(component);
          changes.set(component, { component, from: known?.from ?? from, to });
        }
      }
    } else {
      // only CI's pin commits list changes
    }
  }
  return [...changes.values()]
    .filter((change) => change.from !== change.to)
    .sort((a, b) => a.component.localeCompare(b.component));
}

/**
 * The places a user's installed `harness` is found, in order: the PATH, then the Nix profiles a
 * service's PATH may lack (the user's profile, home-manager's per-user one, the system's).
 */
export function installedPlaces(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME ?? "";
  const user = env.USER ?? env.LOGNAME ?? "";
  const dirs = [
    ...(env.PATH ?? "").split(delimiter).filter((dir) => dir !== ""),
    ...(home !== "" ? [join(home, ".nix-profile/bin"), join(home, ".local/state/nix/profile/bin")] : []),
    ...(user !== "" ? [`/etc/profiles/per-user/${user}/bin`] : []),
    "/run/current-system/sw/bin",
  ];
  return [...new Set(dirs)].map((dir) => join(dir, "harness"));
}

/**
 * Whether another bundle is installed than the running one (`manifest`: the running bundle's,
 * HARNESS_MANIFEST): the first installed `harness` belongs to a bundle whose manifest
 * (`<bundle>/share/harness/manifest.json`) is another. A `harness` with no manifest beside it is no
 * bundle's (another program of that name, in any letter case: a window's PATH may start with a
 * directory of an app's executables) and the search goes on. None installed (a dev checkout, a
 * stand): no.
 */
export async function installedAnew(manifest: string, places: readonly string[]): Promise<boolean> {
  const running = await realpath(manifest).catch(() => undefined);
  for (const place of places) {
    const found = await realpath(place).catch(() => undefined);
    const theirs = found !== undefined ? await realpath(join(dirname(dirname(found)), "share/harness/manifest.json")).catch(() => undefined) : undefined;
    if (theirs !== undefined) {
      return running !== undefined && theirs !== running;
    } else {
      // not installed there, or no bundle's
    }
  }
  return false;
}

export type UpdateWatchOptions = {
  /** The running revision (`harnessVersion`). */
  revision: string;
  /** The running bundle's manifest (HARNESS_MANIFEST); undefined: not a bundle (a dev checkout). */
  manifest: string | undefined;
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  clock: Clock;
  /** Told after every check whose news differ from the last. */
  changed: () => void;
  log: (event: UpdateCheckEvent) => void;
};

/** A check's record in the log of the process that made it. */
export type UpdateCheckEvent = { event: "update_check"; state: UpdateState["kind"]; installed: boolean; commits?: number; reason?: string };

/** A running process's news: asked at start, then every UPDATE_CHECK_MS, until stopped. */
export class UpdateWatch {
  state: UpdateState = { kind: "checking" };
  installed = false;
  private timer: unknown;
  private stopped = false;
  private readonly options: UpdateWatchOptions;

  constructor(options: UpdateWatchOptions) {
    this.options = options;
    if (options.env.HARNESS_UPDATE_CHECK === "off") {
      this.state = { kind: "off" };
    } else if (options.manifest === undefined) {
      this.state = { kind: "dev" };
    } else {
      void this.check();
    }
  }

  /** What clients are told (none while nothing is new). */
  news(): BundleNews | undefined {
    const commits = this.state.kind === "available" ? this.state.count : 0;
    return this.installed || commits > 0 ? { installed: this.installed, commits } : undefined;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) {
      this.options.clock.clearTimeout(this.timer);
      this.timer = undefined;
    } else {
      // no check due
    }
  }

  private async check(): Promise<void> {
    const before = JSON.stringify(this.news());
    const [state, installed] = await Promise.all([
      checkUpdates(this.options.revision, this.options.fetch),
      installedAnew(this.options.manifest ?? "", installedPlaces(this.options.env)),
    ]);
    if (this.stopped) {
      return; // stopped while it asked
    } else {
      this.state = state;
      this.installed = installed;
      this.options.log({ event: "update_check", state: state.kind, installed, ...(state.kind === "available" ? { commits: state.count } : {}), ...(state.kind === "failed" ? { reason: state.reason } : {}) });
      if (JSON.stringify(this.news()) !== before) {
        this.options.changed();
      } else {
        // the same news
      }
      this.timer = this.options.clock.setTimeout(() => {
        this.timer = undefined;
        void this.check();
      }, UPDATE_CHECK_MS);
    }
  }
}
