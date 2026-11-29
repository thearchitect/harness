// The order of names harness lists (a folder's folders, completed files): by code point, as `ls`
// sorts in the C locale — dot first, then digits, capitals, `_`, small letters.

export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
