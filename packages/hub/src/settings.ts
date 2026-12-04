// The hub's own settings (its log, the retention of its files, its network access), in
// ~/.harness/hub/settings.json (a document: protocol/documents), apart from the agents'
// (~/.harness/agent/settings.json, which agents write themselves). A client's interface settings are
// its own store's, never the hub's.

import type { DocumentProblem } from "#protocol/documents/document.ts";
import { HUB_SETTINGS } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { DocumentFile } from "#store/document-file.ts";

export type Settings = Record<string, unknown>;

export class SettingsStore {
  private readonly file: DocumentFile<typeof HUB_SETTINGS.schema>;
  private readonly listeners = new Set<(settings: Settings) => void>();

  constructor(dataDir: string, report: (problem: DocumentProblem) => void) {
    this.file = new DocumentFile(HUB_SETTINGS, layoutOf(dataDir).hubSettings, { report });
  }

  read(): Settings {
    return this.file.read();
  }

  /** Sets one key (dotted keys are flat: "ui.theme"); undefined removes it. */
  set(key: string, value: unknown): Settings {
    const next = this.file.update((current) => {
      const changed = { ...current, [key]: value };
      if (value === undefined) {
        delete changed[key];
      } else {
        // set above
      }
      return changed;
    });
    for (const listener of this.listeners) {
      listener(next);
    }
    return next;
  }

  onChange(listener: (settings: Settings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
