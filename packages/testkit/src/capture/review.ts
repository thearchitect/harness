// The review of a change's screens (`harness-test screens --review [--base <rev>]`): the product's
// screens (tests/smoke/screens.test.ts) drawn twice on this machine — by the base revision (its
// bundle and its sources) and by the working tree — and every screen that differs, in its pixels
// or in its snapshot, laid out for looking at: before and after, the difference marked, its parts
// cut out and enlarged, the snapshots' diff. Drawn on one machine, the pixels compare exactly. It
// decides nothing: the screens test does; this shows what a change did to the screens.
//
// A commit draws the same screens on one machine: the base's are kept by its commit and taken again
// by the next review of the same base, once they are a whole run (its marker, `complete`: the run
// ended by itself and each theme's sheet was written); a run cut short is drawn again.
//
//   .test-reports/<run>/review/review.md                      the list, with the snapshots' diffs
//   .test-reports/<run>/review/<theme>/<screen>/before.png    after.png, diff.png, crop-N.png, snapshot.diff
//   .test-reports/<run>/review/head/                          the working tree's run: its report and log
//   .test-reports/review-base/<sha>/                          the base's run, kept by its commit

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

/** The bundle of a flake and what its tests need of it: one `nix build`, one evaluation of the flake. */
function build(flake: string): Build {
  const attributes = ["default", "default.npmTools", "default.appModules", "default.appWeb"];
  const result = spawnSync("nix", ["build", "--no-link", "--json", ...attributes.map((attribute) => `${flake}#${attribute}`)], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (result.status !== 0) {
    throw new Error(`nix build ${flake}#{${attributes.join(",")}} failed`);
  } else {
    // one result for each installable, in their order
    const paths = (JSON.parse(result.stdout) as { outputs: { out: string } }[]).map((built) => built.outputs.out);
    const [bundle, npmTools, appModules, appWeb] = paths;
    if (paths.length !== attributes.length || bundle === undefined || npmTools === undefined || appModules === undefined || appWeb === undefined) {
      throw new Error(`nix build ${flake}: ${paths.length} results for ${attributes.length} attributes`);
    } else {
      return { bundle, npmTools, appModules, appWeb };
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
    const [baseReports, headReports] = [join(reportsRoot(), "review-base", sha), join(review, "head")];
    const complete = join(baseReports, "complete");
    const scratch = mkdtempSync(join(tmpdir(), "screens-review-"));
    try {
      // the base: its run kept by its commit, else its bundle and its sources with that bundle's modules
      const kept = existsSync(complete);
      if (kept) {
        // drawn by an earlier review of this base
      } else {
        rmSync(baseReports, { recursive: true, force: true });
        const bundle = build(`git+file://${root}?rev=${sha}`);
        const sources = join(scratch, "base");
        mkdirSync(sources);
        const archived = spawnSync("sh", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "sh", root, sha, sources], { stdio: ["ignore", "inherit", "inherit"] });
        if (archived.status !== 0) {
          throw new Error(`git archive ${sha} failed`);
        } else {
          symlinkSync(join(bundle.npmTools, "node_modules"), join(sources, "node_modules"));
          symlinkSync(join(bundle.appModules, "node_modules"), join(sources, "packages/app/node_modules"));
          if (wholeRun(baseReports, drawScreens(sources, bundle, baseReports))) {
            writeFileSync(complete, `${sha}\n`);
          } else {
            // cut short: the next review draws it again
          }
        }
      }
      // the working tree, as the checks run it
      drawScreens(root, build(root), headReports);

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
      lines.splice(1, 0, "", `${changed} screen(s) differ. Each run's report and log: ${baseReports}${kept ? " (kept from an earlier review)" : ""}, ${headReports}.`);
      const report = join(review, "review.md");
      writeFileSync(report, `${lines.join("\n")}\n`);
      return { report, changed };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}
