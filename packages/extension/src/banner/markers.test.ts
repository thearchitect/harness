// Banners on a file's lines, with a drawer of its own (draw.test.ts draws with the real programs):
// markers in several languages keep their indent and prefix; Markdown gets a ```text block under an
// HTML comment and leaves its fenced blocks alone; a source line draws its banner again or removes
// it, only over lines of its banner's shape; the limits; nothing changes on a refusal.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { BannerSpec, Drawing, Shape } from "./draw.ts";
import { BANNER_MAX_COLUMNS, changeBanner, findMarkers, parseSourceLine, parseSpec, placeMarkers, sourceLine, type Drawer } from "./markers.ts";

/** small: 3 rows, 4 columns of █ a character; big: 5 rows, 5 columns of ▓; a frame of + - | around. */
const drawer: Drawer = {
  async draw(spec: BannerSpec): Promise<Drawing> {
    const big = spec.size === "big" || spec.font === "ansiregular";
    if (spec.font !== undefined && !["compact", "ansiregular", "bloody"].includes(spec.font)) {
      throw new Error(`no font ${spec.font}: one of compact, ansiregular, bloody`);
    } else {
      const body = Array<string>(big ? 5 : 3).fill((big ? "▓" : "█").repeat(spec.text.length * (big ? 5 : 4)));
      const rows = spec.box === undefined ? body : [`+${"-".repeat(body[0]!.length)}+`, ...body.map((row) => `|${row}|`), `+${"-".repeat(body[0]!.length)}+`];
      return { rows, columns: rows[0]!.length, font: { name: big ? "ansiregular" : "compact", path: "", kind: "flf" }, label: spec.size ?? spec.font ?? "small" };
    }
  },
  async *shapes(spec: BannerSpec): AsyncGenerator<Shape> {
    const big = spec.size === "big" || spec.font === "ansiregular";
    const height = big ? 5 : 3;
    const chars = new Set([big ? "▓" : "█"]);
    const framed: Shape = { rows: height + 2, chars: new Set([...chars, "+", "-", "|"]) };
    if (spec.box !== undefined) {
      yield framed;
    } else {
      // bare next
    }
    yield { rows: height, chars };
    yield framed;
  },
};

const lines = (text: string): string[] => text.split("\n");

describe("markers", () => {
  test("a marker's text and options: the last words key=value, each once", () => {
    assert.deepEqual(parseSpec("Planner"), { text: "Planner" });
    assert.deepEqual(parseSpec("Sessions on disk size=big box=stone"), { text: "Sessions on disk", size: "big", box: "stone" });
    assert.deepEqual(parseSpec("a=b font=bloody"), { text: "a=b", font: "bloody" });
    assert.throws(() => parseSpec("X size=big size=small"), /size is given twice/);
    assert.throws(() => parseSpec("size=big"), /needs its text/);
  });

  test("markers in several languages: indent and comment prefix kept", async () => {
    const source = lines(["export class A {", "  // @banner Planner", "  run() {}", "}"].join("\n"));
    const placed = await placeMarkers(source, "src/planner.ts", drawer);
    assert.deepEqual(placed.lines, ["export class A {", "  // banner: Planner · size=small", "  // ████████████████████████████", "  // ████████████████████████████", "  // ████████████████████████████", "  run() {}", "}"]);
    assert.deepEqual(placed.answer, { path: "src/planner.ts", drawn: [{ text: "Planner", drawn_in: "small", row_count: 3, column_count: 28, first_line: 2, last_line: 5 }] });
    assert.deepEqual(placed.gate, ["banner: src/planner.ts", '"Planner" (small) at line 2']);

    for (const [path, marker, prefix] of [
      ["a.py", "# @banner Db", "# "],
      ["a.sql", "-- @banner Db", "-- "],
      ["a.el", ";; @banner Db", ";; "],
      ["a.yaml", "    #@banner Db", "    #"],
      ["a.ts", " * @banner Db", " * "],
    ] as const) {
      const placed = await placeMarkers([marker], path, drawer);
      assert.equal(placed.lines[0], `${prefix}banner: Db · size=small`, path);
      assert.equal(placed.lines[1], `${prefix}████████`, path);
      assert.equal(placed.lines.length, 4, path);
    }
  });

  test("several markers: each in its place, the answer a line each with its lines in the new file", async () => {
    const placed = await placeMarkers(["# @banner A", "x = 1", "# @banner B size=big box=stone"], "a.py", drawer);
    assert.equal(placed.lines.length, 1 + 3 + 1 + 1 + 7);
    assert.equal(placed.lines[5], "# banner: B · size=big · box=stone");
    assert.equal(placed.lines[6], "# +-----+");
    assert.deepEqual(placed.answer, {
      path: "a.py",
      drawn: [
        { text: "A", drawn_in: "small", row_count: 3, column_count: 4, first_line: 1, last_line: 4 },
        { text: "B", drawn_in: "big", box: "stone", row_count: 7, column_count: 7, first_line: 6, last_line: 13 },
      ],
    });
  });

  test("Markdown: a ```text block under an HTML comment; markers in its fenced blocks are text", async () => {
    const source = ["# Title", "", "@banner Hi font=bloody", "", "```md", "@banner Not me", "```"];
    const placed = await placeMarkers(source, "README.md", drawer);
    assert.deepEqual(placed.lines.slice(2, 8), ["<!-- banner: Hi · font=bloody -->", "```text", "████████", "████████", "████████", "```"]);
    assert.deepEqual(placed.lines.slice(9), ["```md", "@banner Not me", "```"]);
    assert.equal(findMarkers(placed.lines, true).length, 0, "its own block is no marker");
    // a prefixed marker in Markdown is a prefixed banner
    assert.equal((await placeMarkers(["> @banner Hi"], "a.md", drawer)).lines[1], "> ████████");
  });

  test("a source line written and read back", () => {
    for (const [place, spec] of [
      [{ indent: "  ", prefix: "// ", fenced: false }, { text: "Planner", size: "small" }],
      [{ indent: "", prefix: "# ", fenced: false }, { text: "Db x", font: "bloody", box: "stone" }],
      [{ indent: "", prefix: "", fenced: true }, { text: "Hi", size: "big" }],
    ] as const) {
      assert.deepEqual(parseSourceLine(sourceLine(place, spec)), { place, spec });
    }
    assert.equal(sourceLine({ indent: "", prefix: "# ", fenced: false }, { text: "A" }), "# banner: A · size=small");
    assert.equal(parseSourceLine("const banner = 1;"), undefined);
    assert.equal(parseSourceLine("// banner: A · color=red"), undefined);
  });

  test("render: drawn again from its source line — a new text, a new frame; remove: gone with its source line", async () => {
    const placed = (await placeMarkers(["a()", "// @banner Ab", "b()"], "a.ts", drawer)).lines;

    const edited = placed.map((line) => (line === "// banner: Ab · size=small" ? "// banner: Abc · size=small" : line));
    const rendered = await changeBanner(edited, "a.ts", 2, "render", drawer);
    assert.deepEqual(rendered.lines, ["a()", "// banner: Abc · size=small", ...Array<string>(3).fill(`// ${"█".repeat(12)}`), "b()"]);
    assert.deepEqual(rendered.answer, { path: "a.ts", drawn: [{ text: "Abc", drawn_in: "small", row_count: 3, column_count: 12, first_line: 2, last_line: 5 }] });

    const framed = await changeBanner(rendered.lines.map((line) => (line.startsWith("// banner:") ? "// banner: Abc · size=small · box=stone" : line)), "a.ts", 2, "render", drawer);
    assert.equal(framed.lines.length, 1 + 1 + 5 + 1, "the old banner's lines found without the frame its source line now names");
    const unframed = await changeBanner(framed.lines.map((line) => (line.startsWith("// banner:") ? "// banner: Abc · size=small" : line)), "a.ts", 2, "render", drawer);
    assert.deepEqual(unframed.lines, rendered.lines, "and the frame taken off again");

    const removed = await changeBanner(rendered.lines, "a.ts", 2, "remove", drawer);
    assert.deepEqual(removed.lines, ["a()", "b()"]);
    assert.deepEqual(removed.answer, { path: "a.ts", removed: { text: "Abc", first_line: 2, last_line: 5 } });

    const markdown = (await placeMarkers(["@banner Hi"], "a.md", drawer)).lines;
    assert.deepEqual((await changeBanner([...markdown, "text"], "a.md", 1, "remove", drawer)).lines, ["text"]);
  });

  test("refused: a line that is no source line, lines that are not its banner, a size or font changed", async () => {
    const placed = (await placeMarkers(["// @banner Ab", "code()"], "a.ts", drawer)).lines;
    await assert.rejects(changeBanner(placed, "a.ts", 2, "render", drawer), /line 2 of a\.ts is not a banner's source line/);

    const touched = placed.map((line, index) => (index === 2 ? "// hand-made" : line));
    await assert.rejects(changeBanner(touched, "a.ts", 1, "remove", drawer), /the lines under line 1 of a\.ts are not its banner \(line 3 differs/);

    const bigger = placed.map((line, index) => (index === 0 ? "// banner: Ab · size=big" : line));
    await assert.rejects(changeBanner(bigger, "a.ts", 1, "render", drawer), /not its banner/);

    const short = placed.slice(0, 3);
    await assert.rejects(changeBanner(short, "a.ts", 1, "remove", drawer), /not its banner \(line 4 differs/);
  });

  test("the limits: 24 characters of printable ASCII, 100 columns; no marker; a font not known", async () => {
    await assert.rejects(placeMarkers(["// @banner A very long banner text here!"], "a.ts", drawer), /line 1 of a\.ts: .* is 29 characters: a banner's text is at most 24/);
    await assert.rejects(placeMarkers(["// @banner Привет"], "a.ts", drawer), /printable ASCII only/);
    await assert.rejects(placeMarkers(["// @banner Twenty one characters size=big"], "a.ts", drawer), new RegExp(`is 105 columns wide: at most ${BANNER_MAX_COLUMNS}`));
    await assert.rejects(placeMarkers(["const a = 1;"], "a.ts", drawer), /a\.ts has no @banner marker/);
    await assert.rejects(placeMarkers(["// @banner A font=nope"], "a.ts", drawer), /no font nope: one of compact, ansiregular, bloody/);
  });
});
