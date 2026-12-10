// Instruction files that others reference (a deviation from pi, docs/architecture.md): pi reads the
// agent directory's AGENTS.md or CLAUDE.md and those along the directories up from the cwd; harness
// adds every existing AGENTS*.md and CLAUDE*.md one of them names by its path — a markdown link, a
// path in backticks or a bare one; `~/` from the home directory, a relative path from the naming
// file's directory — and those they name in turn. A referenced file comes right after the file that
// names it; a file is taken once, by its real path (a CLAUDE.md that links to AGENTS.md, or the other
// way round, is one file), so a file pi read is not taken again and a cycle ends. pi's files stay as
// they are, in their order. Each applies to its own directory and below (the system prompt says so).

import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export type InstructionFile = { path: string; content: string };

/**
 * A path whose file name is AGENTS*.md or CLAUDE*.md, any case: `~/`, `/`, `./` or `../` or a
 * name first, then directories. One right after `:` or a letter is part of a URL or a word.
 */
const REFERENCE = /(?<![\w:/.~-])((?:~\/|\.{1,2}\/|\/)?(?:[\w@+.-]+\/)*(?:AGENTS|CLAUDE)[\w.-]*\.md)(?![\w/])/gi;

/** The paths a file's text names, resolved: `~/` from the home directory, a relative one from the file's directory. */
export function referencedPaths(file: InstructionFile, home: string): string[] {
  const paths: string[] = [];
  for (const match of file.content.matchAll(REFERENCE)) {
    const named = match[1] ?? "";
    paths.push(named.startsWith("~/") ? join(home, named.slice(2)) : isAbsolute(named) ? named : resolve(dirname(file.path), named));
  }
  return paths;
}

/** A file's real path, its text; undefined when there is no readable file there. */
function readInstruction(path: string): { real: string; content: string } | undefined {
  try {
    return statSync(path).isFile() ? { real: realpathSync(path), content: readFileSync(path, "utf8") } : undefined;
  } catch {
    return undefined; // no such file, or unreadable: a name in the text, nothing to load
  }
}

/** pi's instruction files, each followed by those it references (depth first), every file once. */
export function withReferenced(files: readonly InstructionFile[], home: string): InstructionFile[] {
  const seen = new Set<string>();
  for (const file of files) {
    seen.add(readInstruction(file.path)?.real ?? resolve(file.path));
  }
  const out: InstructionFile[] = [];
  const follow = (file: InstructionFile): void => {
    for (const path of referencedPaths(file, home)) {
      const found = readInstruction(path);
      if (found === undefined || seen.has(found.real)) {
        continue; // no such file, or taken already
      } else {
        seen.add(found.real);
        const referenced = { path: resolve(path), content: found.content };
        out.push(referenced);
        follow(referenced);
      }
    }
  };
  for (const file of files) {
    out.push(file);
    follow(file);
  }
  return out;
}
