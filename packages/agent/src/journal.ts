// What the agent tells its hub of the session's journal (pi's session file): that it is written up to
// a byte (`harness_journal`), after each of pi's writes — an entry appended (`_persist`), the file
// rewritten (`_rewriteFile`: a migration, a branch into a new file) — and after the writes pi makes
// where no method of the instance runs (its constructors and static methods: the session opened,
// forked) or harness makes itself (keep-session.ts): the hub indexes what the file gained and tells
// its clients. pi is not changed: its two methods are wrapped on the instance, the original first.
// The agent's snapshot names the journal written so far (`JournalRef`): its entries go through the
// hub alone. An entry is written with the session's secrets masked (a value that reached a message,
// a custom entry's data): pi's own calls keep `$NAME`, the tools alone get the value
// (secret-substitution.ts).

import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { existsSync, statSync } from "node:fs";
import { sessionSecrets } from "#extension/tools/secrets.ts";
import type { JournalRef } from "#protocol/hap.ts";
import { journalGeneration, sessionHeaderLine } from "#store/session-files.ts";

/** pi's write methods of an instance: `_persist` is public in its types, `_rewriteFile` private. */
type Writes = { _persist(entry: unknown): void; _rewriteFile(): void };

/**
 * The entry with the session's secrets masked, in place before pi writes it: each field holding one
 * replaced by a masked copy, so the objects the agent goes on with (a message in the model's
 * context) keep theirs. The first write of the file writes every entry so far: each came here first.
 */
function masked(manager: SessionManager, entry: unknown): void {
  if (entry === null || typeof entry !== "object") {
    return; // no fields to hold a value
  } else {
    const fields = entry as Record<string, unknown>;
    const result = sessionSecrets.mask(manager.getSessionId(), { ...fields });
    if (result.changed) {
      Object.assign(fields, result.value);
    } else {
      // no secret in it: written as it is
    }
  }
}

export class JournalTell {
  private readonly tell: (bytes: number) => void;
  /** The instances whose writes are wrapped already. */
  private readonly watched = new WeakSet<SessionManager>();
  /** The generation of the file as last read (its header line hashed), by file. */
  private generation: { file: string; generation: string } | undefined;
  /** After each write told: what else follows a write (the leaf moved). */
  private readonly written: (entry: unknown) => void;

  /** `tell`: the file's size after a write; `written`: an entry appended (after it is told). */
  constructor(tell: (bytes: number) => void, written: (entry: unknown) => void) {
    this.tell = tell;
    this.written = written;
  }

  /** pi's writes of this session manager told from now on (once per instance). */
  watch(manager: SessionManager): void {
    if (this.watched.has(manager)) {
      return; // wrapped already
    } else {
      this.watched.add(manager);
      const writes = manager as unknown as Writes;
      const persist = writes._persist.bind(manager);
      const rewrite = writes._rewriteFile.bind(manager);
      writes._persist = (entry: unknown): void => {
        masked(manager, entry);
        persist(entry);
        this.told(manager);
        this.written(entry);
      };
      writes._rewriteFile = (): void => {
        rewrite();
        this.generation = undefined; // its header may be another
        this.told(manager);
      };
    }
  }

  /** The file's size now, told when the file is there (pi writes none before the conversation). */
  told(manager: SessionManager): void {
    const file = manager.getSessionFile();
    if (file !== undefined && existsSync(file)) {
      this.tell(statSync(file).size);
    } else {
      // no file yet: nothing written to tell
    }
  }

  /** The journal written so far: its file, generation and count of entries (none before the file). */
  of(manager: SessionManager): JournalRef {
    const file = manager.getSessionFile() ?? "";
    if (file === "" || !existsSync(file)) {
      return { file, generation: "", count: 0 };
    } else {
      return { file, generation: this.generationOf(file), count: manager.getEntries().length };
    }
  }

  private generationOf(file: string): string {
    const known = this.generation;
    if (known !== undefined && known.file === file) {
      return known.generation;
    } else {
      const line = sessionHeaderLine(file);
      const generation = line !== undefined ? journalGeneration(line) : "";
      this.generation = { file, generation };
      return generation;
    }
  }
}
