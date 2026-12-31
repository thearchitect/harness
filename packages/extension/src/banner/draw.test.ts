// Banners drawn by the bundle's own figlet, toilet and boxes (the development shell's manifest):
// every font at its one height, the dead rows gone; a frame; wrapping; what is not known refused with
// the allowed list; the shapes find a banner on a file's lines in its frame or another.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readManifest } from "../manifest.ts";
import { Banners, bannerKitOf } from "./draw.ts";
import { changeBanner, placeMarkers } from "./markers.ts";

const bundle = bannerKitOf(readManifest());

describe("drawing banners", { skip: "problem" in bundle ? bundle.problem : false }, () => {
  const banners = new Banners("kit" in bundle ? bundle.kit : ({} as never));

  test("the fonts: the sizes' first, toilet's by their whole names; kompaktblk and mono9.flf are none of them", () => {
    const names = banners.fonts().map((font) => font.name);
    assert.deepEqual(names, ["compact", "ansiregular", "bloody", "dosrebel", "dosrebel.msdos", "halfiwi", "maxiwi", "miniwi", "mono12.tlf", "mono9.tlf", "termfig"]);
  });

  test("each font draws one height whatever the text: small 3 rows, big 6 (ansiregular's last blank row dropped, Q's tail kept)", async () => {
    assert.equal((await banners.draw({ text: "Ag", size: "small" }, 10_000)).rows.length, 3);
    assert.equal((await banners.draw({ text: "Ag", size: "big" }, 10_000)).rows.length, 6);
    assert.equal((await banners.draw({ text: "Q", size: "big" }, 10_000)).rows.length, 6);
    for (const font of banners.fonts()) {
      const heights = new Set<number>();
      for (const text of ["a", "A", "_", "gyp", "Planner 42"]) {
        const drawing = await banners.draw({ text, font: font.name }, 10_000);
        heights.add(drawing.rows.length);
        assert.ok(drawing.rows.every((row) => row === row.trimEnd()), `${font.name}: rows trimmed`);
      }
      assert.equal(heights.size, 1, `${font.name}: ${[...heights].join(", ")}`);
    }
  });

  test("a frame around it; wrapping at a width puts the words on bands of the font's height", async () => {
    const framed = await banners.draw({ text: "Hi", box: "stone" }, 10_000);
    assert.equal(framed.rows.length, 3 + 2);
    assert.match(framed.rows[0] ?? "", /^\+-+\+$/);
    assert.equal(framed.columns, Math.max(...framed.rows.map((row) => [...row].length)));
    const wrapped = await banners.draw({ text: "one two three", size: "big" }, 40);
    assert.equal(wrapped.rows.length % 6, 0);
    assert.ok(wrapped.rows.length >= 12, "more than one band");
  });

  test("without a locale (a service, a build's sandbox) a banner draws the same, its frame too", async () => {
    const framed = { text: "Hi", box: "stone" };
    const withLocale = await new Banners(banners.kit).draw(framed, 10_000);
    const names = ["LANG", "LC_ALL", "LC_CTYPE"] as const;
    const saved = names.map((name) => [name, process.env[name]] as const);
    for (const name of names) {
      delete process.env[name];
    }
    try {
      const without = await new Banners(banners.kit).draw(framed, 10_000);
      assert.deepEqual(without.rows, withLocale.rows);
      assert.ok(!without.rows.join("").includes("?"), "no byte of a block written as ?");
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
    }
  });

  test("what is not known: the allowed list; a size and a font together", async () => {
    await assert.rejects(banners.draw({ text: "x", font: "kompaktblk" }, 80), /no font kompaktblk: one of compact, ansiregular, bloody/);
    await assert.rejects(banners.draw({ text: "x", size: "huge" }, 80), /no size huge: one of small, big/);
    await assert.rejects(banners.draw({ text: "x", box: "nope" }, 80), /no frame nope: one of .*\bstone\b/);
    await assert.rejects(banners.draw({ text: "x", size: "big", font: "bloody" }, 80), /a size and a font are not given together/);
  });

  test("on a file: put in, its frame changed and drawn again, removed", async () => {
    const placed = await placeMarkers(["def f():", "    # @banner Banner box=stone", "    pass"], "a.py", banners);
    assert.equal(placed.lines.length, 2 + 1 + 5);
    const unframed = placed.lines.map((line) => (line.includes("banner: ") ? "    # banner: Banners · size=small" : line));
    const rendered = await changeBanner(unframed, "a.py", 2, "render", banners);
    assert.equal(rendered.lines.length, 2 + 1 + 3, "the frame's lines found by its design, gone");
    assert.deepEqual((await changeBanner(rendered.lines, "a.py", 2, "remove", banners)).lines, ["def f():", "    pass"]);
  });
});
