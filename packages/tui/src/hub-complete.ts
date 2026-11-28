// The chat's completion in the TUI: pi-tui's editor asks this provider, which is the clients' one
// model (client/input/completion.ts) — commands of the session, files from its hub, whether the
// session is on this machine or another.

import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from "@earendil-works/pi-tui";
import { apply, suggest, type CompletionSource } from "#client/input/completion.ts";

export class HubAutocompleteProvider implements AutocompleteProvider {
  readonly triggerCharacters = ["@", "/"];
  private readonly source: CompletionSource;

  constructor(source: CompletionSource) {
    this.source = source;
  }

  async getSuggestions(lines: string[], cursorLine: number, cursorCol: number, options: { signal: AbortSignal; force?: boolean }): Promise<AutocompleteSuggestions | null> {
    const found = await suggest({ lines, line: cursorLine, col: cursorCol }, this.source, options.force === true);
    return options.signal.aborted || found === undefined ? null : { prefix: found.prefix, items: found.items };
  }

  applyCompletion(lines: string[], cursorLine: number, cursorCol: number, item: AutocompleteItem, prefix: string): { lines: string[]; cursorLine: number; cursorCol: number } {
    const next = apply({ lines, line: cursorLine, col: cursorCol }, item, prefix);
    return { lines: next.lines, cursorLine: next.line, cursorCol: next.col };
  }

  shouldTriggerFileCompletion(): boolean {
    return true; // Tab asks for the path being typed wherever the cursor is
  }
}
