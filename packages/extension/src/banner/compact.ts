// The banner font `compact`, harness's own (MIT, as harness): each glyph a bitmap 5 pixels high
// (`#` set), drawn in 3 rows of half blocks, two pixel rows a cell (▀ ▄ █). Base width 4 columns
// (I, T, Y, 1: 3; M, V, W: 5), one blank column between glyphs; lowercase is drawn as uppercase,
// zero with a slash. These bitmaps are the font's source: fonts/compact.flf is generated from them
// (packages/testkit/src/fonts/write-compact-font.ts) and checked against them (compact.test.ts).

/** The glyphs of every printable ASCII character but the lowercase letters (drawn as uppercase). */
export const COMPACT_GLYPHS: Readonly<Record<string, readonly string[]>> = {
  A: [".##.", "#..#", "####", "#..#", "#..#"],
  B: ["###.", "#..#", "###.", "#..#", "###."],
  C: [".###", "#...", "#...", "#...", ".###"],
  D: ["###.", "#..#", "#..#", "#..#", "###."],
  E: ["####", "#...", "###.", "#...", "####"],
  F: ["####", "#...", "###.", "#...", "#..."],
  G: [".###", "#...", "#.##", "#..#", ".###"],
  H: ["#..#", "#..#", "####", "#..#", "#..#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  J: ["...#", "...#", "...#", "#..#", ".##."],
  K: ["#..#", "#.#.", "##..", "#.#.", "#..#"],
  L: ["#...", "#...", "#...", "#...", "####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"],
  N: ["#..#", "##.#", "#.##", "#..#", "#..#"],
  O: [".##.", "#..#", "#..#", "#..#", ".##."],
  P: ["###.", "#..#", "###.", "#...", "#..."],
  Q: [".##.", "#..#", "#..#", "#.#.", ".#.#"],
  R: ["###.", "#..#", "###.", "#.#.", "#..#"],
  S: [".###", "#...", ".##.", "...#", "###."],
  T: ["###", ".#.", ".#.", ".#.", ".#."],
  U: ["#..#", "#..#", "#..#", "#..#", ".##."],
  V: ["#...#", "#...#", ".#.#.", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"],
  X: ["#..#", "#..#", ".##.", "#..#", "#..#"],
  Y: ["#.#", "#.#", ".#.", ".#.", ".#."],
  Z: ["####", "...#", ".##.", "#...", "####"],
  "0": [".##.", "#..#", "#.##", "##.#", ".##."],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["###.", "...#", ".##.", "#...", "####"],
  "3": ["###.", "...#", ".##.", "...#", "###."],
  "4": ["#..#", "#..#", "####", "...#", "...#"],
  "5": ["####", "#...", "###.", "...#", "###."],
  "6": [".##.", "#...", "###.", "#..#", ".##."],
  "7": ["####", "...#", "..#.", ".#..", ".#.."],
  "8": [".##.", "#..#", ".##.", "#..#", ".##."],
  "9": [".##.", "#..#", ".###", "...#", ".##."],
  ".": [".", ".", ".", ".", "#"],
  ",": [".", ".", ".", ".", "#", "#"],
  "-": ["...", "...", "###", "...", "..."],
  "!": ["#", "#", "#", ".", "#"],
  "?": ["###.", "...#", ".##.", "....", ".#.."],
  ":": [".", "#", ".", "#", "."],
  "/": ["..#", "..#", ".#.", "#..", "#.."],
  _: ["....", "....", "....", "....", "####"],
  " ": ["..", "..", "..", "..", ".."],
  '"': ["#.#", "#.#", "...", "...", "..."],
  "#": [".#.#.", "#####", ".#.#.", "#####", ".#.#."],
  $: [".####", "#.#..", ".###.", "..#.#", "####."],
  "%": ["#..#", "...#", "..#.", ".#..", "#..#"],
  "&": [".#..", "#.#.", ".#.#", "#.#.", ".#.#"],
  "'": ["#", "#", ".", ".", "."],
  "(": [".#", "#.", "#.", "#.", ".#"],
  ")": ["#.", ".#", ".#", ".#", "#."],
  "*": ["...", "#.#", ".#.", "#.#", "..."],
  "+": ["...", ".#.", "###", ".#.", "..."],
  ";": [".", "#", ".", ".", "#", "#"],
  "<": ["..#", ".#.", "#..", ".#.", "..#"],
  "=": ["...", "###", "...", "###", "..."],
  ">": ["#..", ".#.", "..#", ".#.", "#.."],
  "@": [".##.", "#..#", "#.##", "#...", ".###"],
  "[": ["##", "#.", "#.", "#.", "##"],
  "\\": ["#..", "#..", ".#.", "..#", "..#"],
  "]": ["##", ".#", ".#", ".#", "##"],
  "^": [".#.", "#.#", "...", "...", "..."],
  "`": ["#.", ".#", "..", "..", ".."],
  "{": [".##", ".#.", "#..", ".#.", ".##"],
  "|": ["#", "#", "#", "#", "#"],
  "}": ["##.", ".#.", "..#", ".#.", "##."],
  "~": ["....", ".#.#", "#.#.", "....", "...."],
};

/** The printable ASCII characters, space to tilde: the 95 the font draws. */
export const PRINTABLE_ASCII: readonly string[] = Array.from({ length: 0x7e - 0x20 + 1 }, (_, index) => String.fromCharCode(0x20 + index));

/** The bitmap a character is drawn with (lowercase as uppercase), or undefined for one the font has not. */
export function compactGlyph(char: string): readonly string[] | undefined {
  return COMPACT_GLYPHS[char.toUpperCase()];
}

/** A glyph's 3 rows of half blocks, each with the blank column after it. */
export function compactRows(glyph: readonly string[]): string[] {
  const width = glyph[0]?.length ?? 0;
  const pixels = [...glyph, ...Array<string>(6 - glyph.length).fill(".".repeat(width))];
  return [0, 1, 2].map((row) => {
    let line = "";
    for (let column = 0; column < width; column += 1) {
      line += cell(pixels[row * 2]?.[column] === "#", pixels[row * 2 + 1]?.[column] === "#");
    }
    return `${line} `;
  });
}

function cell(top: boolean, bottom: boolean): string {
  if (top && bottom) {
    return "█";
  } else if (top) {
    return "▀";
  } else if (bottom) {
    return "▄";
  } else {
    return " ";
  }
}

/** The characters FIGfont 2 requires after the ASCII ones (Ä Ö Ü ä ö ü ß): drawn empty. */
const DEUTSCH = 7;

const COMMENT = [
  "compact: harness's own banner font (MIT, as harness: compact.flf.license).",
  "Generated from packages/extension/src/banner/compact.ts by",
  "packages/testkit/src/fonts/write-compact-font.ts: never edited by hand.",
];

/** The FIGfont of the glyphs: 3 rows a character, laid out at full width. */
export function compactFlf(): string {
  const characters = PRINTABLE_ASCII.map((char) => {
    const glyph = compactGlyph(char);
    if (glyph === undefined) {
      throw new Error(`compact: no glyph for ${JSON.stringify(char)}`);
    } else {
      return compactRows(glyph);
    }
  });
  const longest = Math.max(...characters.flatMap((rows) => rows.map((row) => row.length))) + 2;
  const lines = [
    `flf2a$ 3 3 ${longest} -1 ${COMMENT.length} 0 0 0`,
    ...COMMENT,
    ...characters.flatMap((rows) => rows.map((row, index) => (index === rows.length - 1 ? `${row}@@` : `${row}@`))),
    ...Array.from({ length: DEUTSCH }, () => ["@", "@", "@@"]).flat(),
  ];
  return `${lines.join("\n")}\n`;
}
