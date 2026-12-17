// Pasted text, as every client takes it: a small paste goes into the field as typed text; a large one
// (more than PASTE_LINES lines or PASTE_CHARS characters) goes to the session as a file among its
// attachments, its path into the field (Workbench.pasteFile) — the message stays one text, the same
// in the field, the hub's draft, the prompt editor and every device. Who wants a large text in the
// message itself writes it in the prompt editor.

/** More lines than this make a paste a file. */
export const PASTE_LINES = 10;
/** More characters than this make a paste a file. */
export const PASTE_CHARS = 1000;

/** Pasted text as a field takes it: line ends as `\n`. */
export function pastedText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** Whether pasted text goes to the session as a file. */
export function pastesAsFile(text: string): boolean {
  const normal = pastedText(text);
  return normal.split("\n").length > PASTE_LINES || normal.length > PASTE_CHARS;
}

/** pi's spacing of pasted paths: a space where the text before or after the cursor touches them. */
export function spaced(paths: string, before: string, after: string): string {
  const leading = before !== "" && !/\s/.test(before) ? " " : "";
  const trailing = after !== "" && !/\s/.test(after) ? " " : "";
  return `${leading}${paths}${trailing}`;
}
