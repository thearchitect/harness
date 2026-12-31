// The review of a change's screens (`harness-test screens --review [--base <rev>]`): the product's
// screens (tests/smoke/screens.test.ts) drawn twice on this machine — by the base revision (its
// bundle and its sources) and by the working tree — and every screen that differs, in its pixels
// or in its snapshot, laid out for looking at: before and after, the difference marked, its parts
// cut out and enlarged, the snapshots' diff. Drawn on one machine, the pixels compare exactly. It
// decides nothing: the screens test does; this shows what a change did to the screens.
//
// The same sources draw the same screens on one machine: a whole run (its marker, `complete`: the
// run ended by itself and each theme's sheet was written) is kept by the git tree of the sources it
// was drawn from, without the baselines (tests/fixtures/screens: the screens are drawn without
// them, and a change accepts its baselines after its review, in its commit) — the base's, and the
// working tree's when the flake takes all of its files (no untracked ones) — and a later review
// whose base has that tree takes it instead of drawing it, in any worktree of the repository: a
// change's reviewed tree is what becomes master when it is merged. A run cut short is drawn again.
//
//   .test-reports/<run>/review/review.md                      the list, with the snapshots' diffs
//   .test-reports/<run>/review/<theme>/<screen>/before.png    after.png, diff.png, crop-N.png, snapshot.diff
//   .test-reports/<run>/review/base/, head/                   the base's and the working tree's runs: their reports and logs
//   <main worktree>/.test-reports/review-base/tree-<id>/      a whole run kept by its sources' tree ($HARNESS_TEST_REPORTS/review-base when set)

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { reportsRoot } from "../report/report.ts";

/** A channel off by more than this is a different pixel. */
const PIXEL_TOLERANCE = 24;
/** Differences are gathered by tiles of this size, cut out with this margin, enlarged this much. */
const TILE = 16;
const MARGIN = 24;
const SCALE = 2;
/** At most this many parts of a screen cut out, the largest first. */
const MAX_CROPS = 8;

type Box = { x: number; y: number; width: number; height: number };

/** The pixels of two screens: how many differ, the after-picture with them marked, the boxes around them. */
export function comparePng(before: PNG, after: PNG): { differ: number; diff: PNG; boxes: Box[] } | undefined {
  if (before.width !== after.width || before.height !== after.height) {
    return undefined;
  } else {
    const { width, height } = after;
    const diff = new PNG({ width, height });
    const columns = Math.ceil(width / TILE);
    const tiles = new Set<number>();
    let differ = 0;
    for (let index = 0; index < after.data.length; index += 4) {
      const off = Math.max(...[0, 1, 2].map((channel) => Math.abs((before.data[index + channel] ?? 0) - (after.data[index + channel] ?? 0))));
      const different = off > PIXEL_TOLERANCE;
      if (different) {
        const pixel = index / 4;
        differ += 1;
        tiles.add(Math.floor((pixel % width) / TILE) + Math.floor(Math.floor(pixel / width) / TILE) * columns);
      } else {
        // the same
      }
      diff.data[index] = different ? 255 : Math.round((after.data[index] ?? 0) / 3);
      diff.data[index + 1] = different ? 0 : Math.round((after.data[index + 1] ?? 0) / 3);
      diff.data[index + 2] = different ? 0 : Math.round((after.data[index + 2] ?? 0) / 3);
      diff.data[index + 3] = 255;
    }
    return { differ, diff, boxes: boxesOf(tiles, columns, width, height) };
  }
}

/** The tiles with differences gathered into connected boxes, with their margin, the largest first. */
function boxesOf(tiles: Set<number>, columns: number, width: number, height: number): Box[] {
  const boxes: Box[] = [];
  const seen = new Set<number>();
  for (const start of tiles) {
    if (seen.has(start)) {
      continue; // in a box already
    } else {
      let [left, top, right, bottom] = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 0, 0];
      const queue = [start];
      seen.add(start);
      while (queue.length > 0) {
        const tile = queue.pop() ?? start;
        const [column, row] = [tile % columns, Math.floor(tile / columns)];
        [left, top, right, bottom] = [Math.min(left, column), Math.min(top, row), Math.max(right, column), Math.max(bottom, row)];
        const neighbours = [column > 0 ? tile - 1 : -1, column < columns - 1 ? tile + 1 : -1, tile - columns, tile + columns];
        for (const neighbour of neighbours) {
          if (tiles.has(neighbour) && !seen.has(neighbour)) {
            seen.add(neighbour);
            queue.push(neighbour);
          } else {
            // not a difference, or gathered already
          }
        }
      }
      const x = Math.max(0, left * TILE - MARGIN);
      const y = Math.max(0, top * TILE - MARGIN);
      boxes.push({ x, y, width: Math.min(width, (right + 1) * TILE + MARGIN) - x, height: Math.min(height, (bottom + 1) * TILE + MARGIN) - y });
    }
  }
  return boxes.sort((a, b) => b.width * b.height - a.width * a.height);
}

/** One part of both screens, before on the left and after on the right, enlarged. */
function crop(before: PNG, after: PNG, box: Box): PNG {
  const gap = 8;
  const out = new PNG({ width: box.width * SCALE * 2 + gap, height: box.height * SCALE });
  out.data.fill(128);
  [before, after].forEach((picture, side) => {
    const offset = side * (box.width * SCALE + gap);
    for (let y = 0; y < box.height * SCALE; y += 1) {
      for (let x = 0; x < box.width * SCALE; x += 1) {
        const from = ((box.y + Math.floor(y / SCALE)) * picture.width + box.x + Math.floor(x / SCALE)) * 4;
        const to = (y * out.width + offset + x) * 4;
        for (let channel = 0; channel < 4; channel += 1) {
          out.data[to + channel] = picture.data[from + channel] ?? 0;
        }
      }
    }
  });
  return out;
}

type Build = { bundle: string; npmTools: string; appModules: string; appWeb: string };

const ATTRIBUTES = ["default", "default.npmTools", "default.appModules", "default.appWeb"];

/**
 * The bundles of flakes and what their tests need of them, in their order: one `nix build` of them
 * all, which builds their shared and their own derivations at once, then each flake's paths.
 */
function build(flakes: string[]): Build[] {
  const installables = flakes.flatMap((flake) => ATTRIBUTES.map((attribute) => `${flake}#${attribute}`));
  const result = spawnSync("nix", ["build", "--no-link", ...installables], { stdio: ["ignore", "inherit", "inherit"] });
  if (result.status !== 0) {
    throw new Error(`nix build ${flakes.map((flake) => `${flake}#{${ATTRIBUTES.join(",")}}`).join(" ")} failed`);
  } else {
    // taken flake by flake: `--json` of installables that share a derivation lists it once for each
    // installable that shares it (Nix 2.35), so the results of several flakes are not one per
    // installable; built already, each flake's evaluation comes from the evaluation cache
    return flakes.map(builtPaths);
  }
}

/** The paths of a flake's bundle and of what its tests need, built already: one result for each of its installables, in their order. */
function builtPaths(flake: string): Build {
  const result = spawnSync("nix", ["build", "--no-link", "--json", ...ATTRIBUTES.map((attribute) => `${flake}#${attribute}`)], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (result.status !== 0) {
    throw new Error(`nix build ${flake}#{${ATTRIBUTES.join(",")}} failed`);
  } else {
    const paths = (JSON.parse(result.stdout) as { outputs: { out: string } }[]).map((built) => built.outputs.out);
    const [bundle, npmTools, appModules, appWeb] = paths;
    if (paths.length !== ATTRIBUTES.length || bundle === undefined || npmTools === undefined || appModules === undefined || appWeb === undefined) {
      throw new Error(`nix build ${flake}: ${paths.length} results for ${ATTRIBUTES.length} attributes`);
    } else {
      return { bundle, npmTools, appModules, appWeb };
    }
  }
}

/** The baselines: the screens are drawn without them, and a change accepts its own after its review. */
const BASELINES = "tests/fixtures/screens";

/**
 * The git tree of the sources a run draws from, without the baselines: a commit's, or the working
 * tree's files as the flake takes them and `git add -A` would stage them — through an index of its
 * own in `scratch`, the repository's index untouched.
 */
export function sourcesTree(root: string, sources: { rev: string } | "working tree", scratch: string): string {
  const index = join(scratch, `index-${process.pid}-${Date.now()}`);
  const git = (args: string[]) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", env: { ...process.env, GIT_INDEX_FILE: index } });
  try {
    let staged: ReturnType<typeof git>;
    if (sources === "working tree") {
      // the repository's index copied first: its stat cache spares hashing the unchanged files
      const own = spawnSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-path", "index"], { encoding: "utf8" });
      if (own.status === 0 && existsSync(own.stdout.trim())) {
        copyFileSync(own.stdout.trim(), index);
      } else {
        // no index yet: everything is staged from the files
      }
      staged = git(["add", "-A"]);
    } else {
      staged = git(["read-tree", sources.rev]);
    }
    if (staged.status !== 0) {
      throw new Error(`git: staging the sources failed: ${staged.stderr.trim()}`);
    } else {
      const removed = git(["rm", "-r", "--cached", "--quiet", "--ignore-unmatch", "--", BASELINES]);
      if (removed.status !== 0) {
        throw new Error(`git rm --cached ${BASELINES} failed: ${removed.stderr.trim()}`);
      } else {
        const written = git(["write-tree"]);
        if (written.status !== 0) {
          throw new Error(`git write-tree failed: ${written.stderr.trim()}`);
        } else {
          return written.stdout.trim();
        }
      }
    }
  } finally {
    rmSync(index, { force: true });
  }
}

/** The working tree's files the flake does not take (untracked, not ignored). */
export function untrackedFiles(root: string): string[] {
  const listed = spawnSync("git", ["-C", root, "ls-files", "--others", "--exclude-standard", "-z"], { encoding: "utf8" });
  if (listed.status !== 0) {
    throw new Error(`git ls-files --others failed: ${listed.stderr.trim()}`);
  } else {
    return listed.stdout.split("\0").filter((file) => file !== "");
  }
}

/** Where whole runs are kept by their tree: one place for every worktree of the repository. */
function keptRoot(root: string): string {
  const given = process.env.HARNESS_TEST_REPORTS;
  if (given !== undefined && given !== "") {
    return join(given, "review-base");
  } else {
    const listed = spawnSync("git", ["-C", root, "worktree", "list", "--porcelain"], { encoding: "utf8" });
    const main = listed.status === 0 ? /^worktree (.+)$/m.exec(listed.stdout)?.[1] : undefined;
    if (main === undefined) {
      throw new Error(`git worktree list failed: ${listed.stderr.trim()}`);
    } else {
      return join(main, ".test-reports", "review-base");
    }
  }
}

/**
 * A whole run kept as `tree-<id>`: copied beside it and renamed into place, so a review never takes
 * a half-copied one; a run kept meanwhile by another review stays, the copy dropped.
 */
function keep(run: string, kept: string, tree: string): void {
  const place = join(kept, `tree-${tree}`);
  if (existsSync(join(place, "complete"))) {
    return; // kept already
  } else {
    const copy = join(kept, `.tree-${tree}.${process.pid}`);
    rmSync(copy, { recursive: true, force: true });
    cpSync(run, copy, { recursive: true });
    writeFileSync(join(copy, "complete"), `${tree}\n`);
    try {
      renameSync(copy, place);
    } catch {
      // another review kept it meanwhile: its copy stays
      rmSync(copy, { recursive: true, force: true });
    }
  }
}

/** A whole run of the screens under `reports`: it ended by itself and wrote each theme's sheet. */
function wholeRun(reports: string, ended: boolean): boolean {
  const themes = screensOf(reports);
  return ended && themes.size > 0 && [...themes.keys()].every((theme) => existsSync(join(reports, "run", "screens", theme, "index.html")));
}

/** The screens test of `sources` run with `bundle`: its report under `reports`, its output in `reports/log.txt`; whether it ended by itself. */
function drawScreens(sources: string, bundle: Build, reports: string): boolean {
  mkdirSync(reports, { recursive: true });
  const env: Record<string, string | undefined> = {
    ...process.env,
    HARNESS_BUNDLE: bundle.bundle,
    HARNESS_MANIFEST: join(bundle.bundle, "share/harness/manifest.json"),
    HARNESS_APP_WEB: bundle.appWeb,
    HARNESS_TEST_REPORTS: reports,
    HARNESS_TEST_RUN: "run",
  };
  delete env.HARNESS_UPDATE_SCREENS;
  const log = openSync(join(reports, "log.txt"), "w");
  try {
    // its verdict is the screens test's business: a mismatch with its baselines still draws every screen
    const result = spawnSync(process.execPath, ["--test", "tests/smoke/screens.test.ts"], { cwd: sources, env, stdio: ["ignore", log, log] });
    return result.status !== null;
  } finally {
    closeSync(log);
  }
}

/** The screens a run drew: theme → screen names (`answer.80x24.tui`). */
function screensOf(reports: string): Map<string, Set<string>> {
  const root = join(reports, "run", "screens");
  const themes = new Map<string, Set<string>>();
  for (const theme of existsSync(root) ? readdirSync(root) : []) {
    const names = readdirSync(join(root, theme)).filter((file) => file.endsWith(".png") && !file.endsWith(".diff.png"));
    themes.set(theme, new Set(names.map((file) => file.slice(0, -".png".length))));
  }
  return themes;
}

/** The snapshots' diff of a screen: the base run's snapshot, else the base's baseline, against the working tree's. */
function snapshotDiff(root: string, sha: string, theme: string, screen: string, base: string, head: string, scratch: string): string {
  const after = join(head, "run", "screens", theme, `${screen}.json`);
  let before = join(base, "run", "screens", theme, `${screen}.json`);
  if (!existsSync(before)) {
    const shown = spawnSync("git", ["-C", root, "show", `${sha}:tests/fixtures/screens/${theme}/${screen}.json`], { encoding: "utf8" });
    before = join(scratch, `${theme}.${screen}.before.json`);
    writeFileSync(before, shown.status === 0 ? shown.stdout : "");
  } else {
    // the base drew it itself
  }
  if (!existsSync(after)) {
    return "";
  } else {
    // exit 1 is "they differ"
    return spawnSync("git", ["diff", "--no-index", "--no-color", "--", before, after], { encoding: "utf8" }).stdout;
  }
}

/** Every screen that the working tree draws otherwise than `base`, laid out in the report. */
export function reviewScreens(root: string, base: string): { report: string; changed: number } {
  const resolved = spawnSync("git", ["-C", root, "rev-parse", "--verify", `${base}^{commit}`], { encoding: "utf8" });
  if (resolved.status !== 0) {
    throw new Error(`no revision ${base}`);
  } else {
    const sha = resolved.stdout.trim();
    const review = join(reportsRoot(), new Date().toISOString().replace(/[:.]/g, "-"), "review");
    const headReports = join(review, "head");
    const scratch = mkdtempSync(join(tmpdir(), "screens-review-"));
    try {
      const keptRuns = keptRoot(root);
      mkdirSync(keptRuns, { recursive: true });
      const [baseTree, headTree] = [sourcesTree(root, { rev: sha }, scratch), sourcesTree(root, "working tree", scratch)];
      const keptBase = join(keptRuns, `tree-${baseTree}`);

      // the base: its run kept by its tree, else its bundle and its sources with that bundle's modules,
      // built with the working tree's in one call
      const kept = existsSync(join(keptBase, "complete"));
      let baseReports: string;
      let headBuild: Build;
      if (kept) {
        // drawn by an earlier review of these sources
        baseReports = keptBase;
        [headBuild] = build([root]) as [Build];
      } else {
        baseReports = join(review, "base");
        const [baseBuild, built] = build([`git+file://${root}?rev=${sha}`, root]) as [Build, Build];
        headBuild = built;
        const sources = join(scratch, "base");
        mkdirSync(sources);
        const archived = spawnSync("sh", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "sh", root, sha, sources], { stdio: ["ignore", "inherit", "inherit"] });
        if (archived.status !== 0) {
          throw new Error(`git archive ${sha} failed`);
        } else {
          symlinkSync(join(baseBuild.npmTools, "node_modules"), join(sources, "node_modules"));
          symlinkSync(join(baseBuild.appModules, "node_modules"), join(sources, "packages/app/node_modules"));
          if (wholeRun(baseReports, drawScreens(sources, baseBuild, baseReports))) {
            keep(baseReports, keptRuns, baseTree);
          } else {
            // cut short: the next review draws it again
          }
        }
      }

      // the working tree, as the checks run it: kept as a later review's base when the flake took all its files
      const headEnded = drawScreens(root, headBuild, headReports);
      const untracked = untrackedFiles(root);
      let headKept: string;
      if (untracked.length > 0) {
        headKept = `not kept: ${untracked.length} untracked file(s), which the bundle lacks (git add them)`;
      } else if (!wholeRun(headReports, headEnded)) {
        headKept = "not kept: its run was cut short";
      } else {
        keep(headReports, keptRuns, headTree);
        headKept = `kept as the base of its tree ${headTree.slice(0, 7)}`;
      }

      const [before, after] = [screensOf(baseReports), screensOf(headReports)];
      const against = base === sha ? sha.slice(0, 7) : `${base} (${sha.slice(0, 7)})`;
      const lines: string[] = [`# Screens: the working tree against ${against}`, ""];
      let changed = 0;
      for (const theme of [...new Set([...before.keys(), ...after.keys()])].sort()) {
        const names = [...new Set([...(before.get(theme) ?? []), ...(after.get(theme) ?? [])])].sort();
        for (const screen of names) {
          const dir = join(review, theme, screen);
          const [was, is] = [join(baseReports, "run", "screens", theme, `${screen}.png`), join(headReports, "run", "screens", theme, `${screen}.png`)];
          const diff = snapshotDiff(root, sha, theme, screen, baseReports, headReports, scratch);
          if (!existsSync(was) || !existsSync(is)) {
            changed += 1;
            mkdirSync(dir, { recursive: true });
            copyFileSync(existsSync(is) ? is : was, join(dir, existsSync(is) ? "after.png" : "before.png"));
            lines.push(`## ${theme}/${screen}: ${existsSync(is) ? "new" : "removed"}`, "", `- ${dir}`, "");
          } else {
            const [pictureBefore, pictureAfter] = [PNG.sync.read(readFileSync(was)), PNG.sync.read(readFileSync(is))];
            const pixels = comparePng(pictureBefore, pictureAfter);
            if (pixels !== undefined && pixels.differ === 0 && diff === "") {
              continue; // as the base draws it
            } else {
              changed += 1;
              mkdirSync(dir, { recursive: true });
              copyFileSync(was, join(dir, "before.png"));
              copyFileSync(is, join(dir, "after.png"));
              const parts: string[] = [];
              if (pixels === undefined) {
                parts.push(`- its size changed: ${pictureBefore.width}×${pictureBefore.height} → ${pictureAfter.width}×${pictureAfter.height}`);
              } else if (pixels.differ === 0) {
                parts.push("- its pixels are the same: only its snapshot changed");
              } else {
                writeFileSync(join(dir, "diff.png"), PNG.sync.write(pixels.diff));
                const crops = pixels.boxes.slice(0, MAX_CROPS);
                crops.forEach((box, index) => writeFileSync(join(dir, `crop-${index + 1}.png`), PNG.sync.write(crop(pictureBefore, pictureAfter, box))));
                parts.push(`- ${pixels.differ} pixels differ in ${pixels.boxes.length} part(s)${pixels.boxes.length > MAX_CROPS ? `, the ${MAX_CROPS} largest cut out` : ""}: crop-N.png (before | after, ×${SCALE}), diff.png`);
              }
              if (diff !== "") {
                writeFileSync(join(dir, "snapshot.diff"), diff);
                parts.push("", "```diff", diff.trimEnd(), "```");
              } else {
                parts.push("- its snapshot is the same");
              }
              lines.push(`## ${theme}/${screen}: changed`, "", `- ${dir}`, ...parts, "");
            }
          }
        }
      }
      lines.splice(1, 0, "", `${changed} screen(s) differ. Each run's report and log: ${baseReports}${kept ? " (kept from an earlier review)" : ""}, ${headReports}; the working tree's screens ${headKept}.`);
      const report = join(review, "review.md");
      writeFileSync(report, `${lines.join("\n")}\n`);
      return { report, changed };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}
