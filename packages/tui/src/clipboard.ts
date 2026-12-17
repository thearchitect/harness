// Ctrl+V as in pi (handleClipboardPaste of its interactive mode): copied files paste their paths, an
// image pastes the path of a file holding it, anything else pastes as text — a large text as the path
// of a file holding it (client/input/paste.ts). pi writes the image to its own temp directory; here an
// image or a large text goes to the session's attachments on its hub (attachments_put), so the draft
// naming it lasts across restarts and devices; copied files go there too when the session runs on
// another machine, so the path is one its agent can read.

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { pastedText, pastesAsFile } from "#client/input/paste.ts";

export type Clipboard = {
  filePaths(): Promise<string[] | null>;
  image(): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  text(): Promise<string | null>;
  extensionOf(mimeType: string): string | undefined;
};

/** Where the session runs (`local`: this machine, whose paths its agent reads) and how its hub keeps a file. */
export type PasteTarget = { local: boolean; upload(name: string, base64: string): Promise<string> };

/** pi's quoting of a path in a shell command (`!` messages). */
function quoteIfNeeded(value: string): string {
  return value.length > 0 && !/[^a-zA-Z0-9_\-./~:@]/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * What Ctrl+V inserts: the paths of copied files (one per line, or quoted on one line in a shell
 * command), the path of a pasted image, or the clipboard's text; undefined when it is empty.
 */
export async function clipboardInsert(clipboard: Clipboard, target: PasteTarget, shell: boolean): Promise<{ text: string; paths: boolean } | undefined> {
  const files = await clipboard.filePaths();
  if (files !== null) {
    if (files.some((path) => /\p{Cc}/u.test(path))) {
      throw new Error("Clipboard file path contains control characters");
    } else {
      const paths = target.local ? files : await Promise.all(files.map(async (path) => target.upload(basename(path), (await readFile(path)).toString("base64"))));
      return { text: shell ? paths.map(quoteIfNeeded).join(" ") : paths.join("\n"), paths: true };
    }
  } else {
    const image = await clipboard.image();
    if (image !== null) {
      const name = `pi-clipboard-${randomUUID()}.${clipboard.extensionOf(image.mimeType) ?? "png"}`;
      return { text: await target.upload(name, Buffer.from(image.bytes).toString("base64")), paths: false };
    } else {
      const text = await clipboard.text();
      if (text === null || text === "") {
        return undefined;
      } else if (pastesAsFile(text)) {
        return { text: await target.upload("pasted.txt", Buffer.from(pastedText(text), "utf8").toString("base64")), paths: true };
      } else {
        return { text, paths: false };
      }
    }
  }
}
