import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { matcherOf } from "#client/workbench/search.ts";
import { paintLine, visibleText, type SearchColors } from "./search-paint.ts";

const colors: SearchColors = { lineBg: "\x1b[48;2;58;48;85m", occurrence: "\x1b[48;2;167;152;215m\x1b[38;2;58;48;85m\x1b[1m", bar: "\x1b[38;2;167;152;215m" };

describe("a search's marks on a drawn line", () => {
  test("a line without the query stays as it is; with it, its text is the same and its width is the line's", () => {
    assert.equal(paintLine(" nothing here", 20, matcherOf("needle"), colors, false), undefined);
    const painted = paintLine(" a \x1b[31mneedle\x1b[39m in it", 24, matcherOf("needle"), colors, false) ?? "";
    assert.equal(visibleText(painted).trimEnd(), " a needle in it");
    assert.equal(visibleWidth(painted), 24);
    assert.ok(painted.startsWith(colors.lineBg), "the line on the violet");
    assert.ok(painted.includes(`${colors.occurrence}needle`), "the query in accent");
  });

  test("a block's own background gives way to the violet; its text's colors stay", () => {
    const painted = paintLine("\x1b[48;2;37;65;49m\x1b[32m found NEEDLE\x1b[49m", 20, matcherOf("needle"), colors, false) ?? "";
    assert.ok(!painted.includes("48;2;37;65;49"), painted);
    assert.ok(painted.includes("\x1b[32m"), "the text's color kept");
  });

  test("the current block's bar takes the line's first column", () => {
    const painted = paintLine(" line of the current block", 30, matcherOf("zzz"), colors, true) ?? "";
    assert.equal(visibleText(painted)[0], "\u258c");
    assert.equal(visibleWidth(painted), 30);
  });
});
