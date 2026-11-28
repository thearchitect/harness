// pi-tui's word navigation (dist/word-navigation.js of @earendil-works/pi-tui, MIT), carried here
// because the client is isomorphic and the app's bundle has no pi-tui: the app's chat field moves
// and deletes by the same words as the TUI's editor. words.test.ts checks it against pi-tui's own
// on the same inputs. `atomic`: segments that count as one (the field's paste markers).

const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const PUNCTUATION = /[(){}[\]<>.,;:'"!?+\-=*/\\|&%^$#@~`]/;

const isWhitespace = (text: string): boolean => /\s/.test(text);

type Segment = { segment: string; isWordLike?: boolean };

/** Segments of `text`, each match of `atomic` one segment of its own. */
function segments(text: string, atomic: RegExp | undefined): Segment[] {
  if (atomic === undefined) {
    return [...wordSegmenter.segment(text)];
  } else {
    const out: Segment[] = [];
    let at = 0;
    for (const match of text.matchAll(new RegExp(atomic.source, "g"))) {
      out.push(...wordSegmenter.segment(text.slice(at, match.index)), { segment: match[0], isWordLike: false });
      at = match.index + match[0].length;
    }
    out.push(...wordSegmenter.segment(text.slice(at)));
    return out;
  }
}

/** The cursor one word back from `cursor` in `text`: trailing whitespace skipped, then to the word's or punctuation run's start. */
export function findWordBackward(text: string, cursor: number, atomic?: RegExp): number {
  if (cursor <= 0) {
    return 0;
  } else {
    const parts = segments(text.slice(0, cursor), atomic);
    const isAtomic = (part: Segment | undefined): boolean => atomic !== undefined && part !== undefined && new RegExp(`^(?:${atomic.source})$`).test(part.segment);
    let next = cursor;
    while (parts.length > 0 && !isAtomic(parts.at(-1)) && isWhitespace(parts.at(-1)?.segment ?? "")) {
      next -= parts.pop()?.segment.length ?? 0;
    }
    const last = parts.at(-1);
    if (last === undefined) {
      return next;
    } else if (isAtomic(last)) {
      return next - last.segment.length;
    } else if (last.isWordLike === true) {
      const matches = [...last.segment.matchAll(new RegExp(PUNCTUATION, "g"))];
      const end = matches.at(-1);
      return end === undefined ? next - last.segment.length : next - (last.segment.length - ((end.index ?? 0) + end[0].length));
    } else {
      while (parts.length > 0 && !isAtomic(parts.at(-1)) && parts.at(-1)?.isWordLike !== true && !isWhitespace(parts.at(-1)?.segment ?? "")) {
        next -= parts.pop()?.segment.length ?? 0;
      }
      return next;
    }
  }
}

/** The cursor one word on from `cursor` in `text`: leading whitespace skipped, then to the word's or punctuation run's end. */
export function findWordForward(text: string, cursor: number, atomic?: RegExp): number {
  if (cursor >= text.length) {
    return text.length;
  } else {
    const parts = segments(text.slice(cursor), atomic);
    const isAtomic = (part: Segment | undefined): boolean => atomic !== undefined && part !== undefined && new RegExp(`^(?:${atomic.source})$`).test(part.segment);
    let index = 0;
    let next = cursor;
    while (index < parts.length && !isAtomic(parts[index]) && isWhitespace(parts[index]?.segment ?? "")) {
      next += parts[index]?.segment.length ?? 0;
      index += 1;
    }
    const first = parts[index];
    if (first === undefined) {
      return next;
    } else if (isAtomic(first)) {
      return next + first.segment.length;
    } else if (first.isWordLike === true) {
      return next + (PUNCTUATION.exec(first.segment)?.index ?? first.segment.length);
    } else {
      while (index < parts.length && !isAtomic(parts[index]) && parts[index]?.isWordLike !== true && !isWhitespace(parts[index]?.segment ?? "")) {
        next += parts[index]?.segment.length ?? 0;
        index += 1;
      }
      return next;
    }
  }
}
