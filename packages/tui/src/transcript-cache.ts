// The TUI's copies of transcripts (transcript-source.ts), in this machine's ~/.harness/client/cache/:
// one file per hub and session (`<hub>/<session id>.json`, the `transcript-cache` document), shared by
// every TUI window of the machine. A cache: written whole and atomically, without a copy of the last
// one; one in another format or that does not decode is removed and the session read from its hub.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { CachedBranch, TranscriptCache } from "#client/model/transcript-source.ts";
import { TRANSCRIPT_CACHE } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { DocumentFile } from "#store/document-file.ts";

export function tuiTranscriptCache(home: string): TranscriptCache {
  const root = layoutOf(home).transcriptCache;
  // names from a hub and its sessions: one path segment each, whatever they hold
  const file = (hub: string, sessionId: string): DocumentFile<typeof TRANSCRIPT_CACHE.schema> =>
    new DocumentFile(TRANSCRIPT_CACHE, `${root}/${encodeURIComponent(hub)}/${encodeURIComponent(sessionId)}.json`, { cache: true, report: () => undefined });
  return {
    load: async (hub, sessionId): Promise<CachedBranch | undefined> => {
      const copy = file(hub, sessionId).read();
      return copy.count > 0 ? copy : undefined;
    },
    save: async (hub, sessionId, branch) => {
      const copy = file(hub, sessionId);
      mkdirSync(dirname(copy.path), { recursive: true, mode: 0o700 });
      copy.write(branch);
    },
    drop: async (hub, sessionId) => {
      file(hub, sessionId).remove();
    },
  };
}
