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

/** A file's real path and text; `missing` when there is no file there; why it was not read when there is one. */
type Read = { real: string; content: string } | "missing" | { problem: string };

function readInstruction(path: string): Read {
  let stat: ReturnType<typeof statSync> | undefined;
  try {
    stat = statSync(path);
  } catch {
    stat = undefined; // no such file: a name in the text, nothing to load
  }
  if (stat === undefined || !stat.isFile()) {
    return "missing";
  } else {
    try {
      return { real: realpathSync(path), content: readFileSync(path, "utf8") };
    } catch (error) {
      return { problem: error instanceof Error ? error.message : String(error) };
    }
  }
}

/**
 * The instruction files pi looks for in a directory (its resource loader's loadContextFileFromDir)
 * that are there but were not read: pi warns on its stderr only, so harness tells the session.
 */
const PI_CANDIDATES = ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"];

export function unreadInPiDirectories(directories: readonly string[], read: readonly InstructionFile[]): string[] {
  const taken = new Set(read.map((file) => resolve(file.path)));
  return directories.flatMap((directory): string[] => {
    if (PI_CANDIDATES.some((name) => taken.has(join(directory, name)))) {
      return []; // pi read this directory's file
    } else {
      for (const name of PI_CANDIDATES) {
        const found = readInstruction(join(directory, name));
        if (found === "missing") {
          continue;
        } else if ("problem" in found) {
          return [`instruction file ${join(directory, name)}: not read: ${found.problem}`];
        } else {
          return []; // read now: pi read it too, or it came since
        }
      }
      return [];
    }
  });
}

/**
 * pi's instruction files, each followed by those it references (depth first), every file once; a
 * referenced file that is there but could not be read goes into `problems`, the session's to tell.
 */
export function withReferenced(files: readonly InstructionFile[], home: string, problems: string[] = []): InstructionFile[] {
  const seen = new Set<string>();
  for (const file of files) {
    const found = readInstruction(file.path);
    seen.add(typeof found === "object" && "real" in found ? found.real : resolve(file.path));
  }
  const out: InstructionFile[] = [];
  const follow = (file: InstructionFile): void => {
    for (const path of referencedPaths(file, home)) {
      const found = readInstruction(path);
      if (found === "missing") {
        continue; // no such file: a name in the text
      } else if ("problem" in found) {
        const problem = `instruction file ${resolve(path)}: not read: ${found.problem}`;
        if (!problems.includes(problem)) {
          problems.push(problem);
        } else {
          // named by another file too
        }
      } else if (seen.has(found.real)) {
        continue; // taken already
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
