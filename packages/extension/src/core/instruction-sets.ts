// The instruction sets: every text harness gives the model, in one file (docs/extending/prompt-style.md).
// Not the project's instruction files (AGENTS.md and the like: core/instructions.ts).
// instructions/instructions.yaml is the current set; instructions-<yyyy-mm-dd>[-<label>].yaml are
// archives, taken at the operator's decision and never changed (their meta.sha256). Both are the
// `instructions` document (protocol/documents/kinds.ts), read here only.
//
// The current set is strict: a text the code asks for and the set lacks fails the agent's start. An
// archive is strict to itself only: what it lacks (a tool added after it) is the current set's, and
// told (`filled`). The bundled skills are files of the set: an agent lays them out once by the hash
// of their content (`~/.harness/run/skills/<hash>/<skill>/…`) and gives pi their paths.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { appPath } from "#protocol/app-root.ts";
import { decode, type DocumentValue } from "#protocol/documents/document.ts";
import { INSTRUCTIONS } from "#protocol/documents/kinds.ts";
import { ENTRY_TYPES } from "#protocol/documents/entries.ts";
import { CURRENT_INSTRUCTIONS } from "#protocol/state.ts";
import { lastData, type StoredEntry } from "#protocol/stored-view.ts";
import { writeAtomic } from "#store/atomic.ts";
import type { SchemaTextSource } from "./schema-texts.ts";

export type InstructionsValue = DocumentValue<typeof INSTRUCTIONS>;
export type ToolTexts = InstructionsValue["tools"][string];
/** A bundled MCP server's tools' texts, by tool. */
export type McpToolTexts = NonNullable<InstructionsValue["mcp_tools"]>[string];

/** The name of the current set; an archive's is its file's without `instructions-` and `.yaml`. */
export const CURRENT = CURRENT_INSTRUCTIONS;

/** How long a laid-out skills directory no agent started from stays (ms). */
const SKILLS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The directory of the sets: the checkout's or the bundle's sources. */
export function instructionsDir(): string {
  return appPath("packages", "extension", "src", "instructions");
}

/** A set's file in `dir`. */
export function instructionSetFile(name: string, dir = instructionsDir()): string {
  return join(dir, name === CURRENT ? "instructions.yaml" : `instructions-${name}.yaml`);
}

/** The sets there are: the current one first, then the archives, the oldest first. */
export function instructionSetNames(dir = instructionsDir()): string[] {
  const archives = readdirSync(dir)
    .map((file) => /^instructions-(.+)\.yaml$/.exec(file)?.[1])
    .filter((name): name is string => name !== undefined)
    .sort();
  return [CURRENT, ...archives];
}

/** A set's file as it decodes; any problem is the agent's start failing, saying which file and why. */
export function readInstructionSet(name: string, dir = instructionsDir()): InstructionsValue {
  const file = instructionSetFile(name, dir);
  if (!existsSync(file)) {
    throw new Error(`harness: no instruction set ${name} (${instructionSetNames(dir).join(", ")})`);
  } else {
    let raw: unknown;
    try {
      raw = YAML.parse(readFileSync(file, "utf8"));
    } catch (error) {
      throw new Error(`harness: ${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const decoded = decode(INSTRUCTIONS, raw);
    if (decoded.ok) {
      return decoded.value;
    } else {
      throw new Error(`harness: ${file}: ${decoded.detail}`);
    }
  }
}

/** The hash an archive keeps of itself: of its texts, whatever their YAML formatting; its meta apart. */
export function instructionsHash(value: InstructionsValue): string {
  const { meta: _meta, ...texts } = value;
  return createHash("sha256").update(canonicalJson(texts)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  } else if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  } else {
    return JSON.stringify(value);
  }
}

/** `{{NAME}}` in a text, by the values given; one left without a value is an error. */
export function fillValues(text: string, values: Record<string, string | number>, where: string): string {
  const filled = text.replace(/\{\{([A-Z0-9_]+)\}\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole));
  const left = /\{\{([A-Z0-9_]+)\}\}/.exec(filled);
  if (left !== null) {
    throw new Error(`harness: ${where}: no value for {{${left[1]}}}`);
  } else {
    return filled;
  }
}

/** One instruction set as the agent uses it: an archive's lacking texts taken from the current set. */
export class Instructions {
  /** The texts an archive lacked and took from the current set (empty for the current set). */
  readonly filled = new Set<string>();
  readonly name: string;
  private readonly own: InstructionsValue;
  /** The current set, for an archive's lacking texts. */
  private readonly current: InstructionsValue | undefined;

  private constructor(name: string, own: InstructionsValue, current: InstructionsValue | undefined) {
    this.name = name;
    this.own = own;
    this.current = current;
  }

  /** A set from `dir` (the bundle's unless a test lays its own out). */
  static load(name: string, dir = instructionsDir()): Instructions {
    if (name === CURRENT) {
      return new Instructions(name, readInstructionSet(name, dir), undefined);
    } else {
      return new Instructions(name, readInstructionSet(name, dir), readInstructionSet(CURRENT, dir));
    }
  }

  /** The tools the set gives texts of: its own ones (a description) and others' (rules only). */
  toolNames(): { own: string[]; others: string[] } {
    const tools = Object.entries(this.own.tools);
    return { own: tools.filter(([, texts]) => texts.description !== undefined).map(([name]) => name), others: tools.filter(([, texts]) => texts.description === undefined).map(([name]) => name) };
  }

  /** The names of the schemas the set describes. */
  schemaNames(): string[] {
    return Object.keys(this.own.schemas);
  }

  get prompt(): InstructionsValue["prompt"] {
    return this.own.prompt;
  }

  /** The rules a tool has in <rules>, when the set gives them (its own tools' and the replacements of others'). */
  toolGuidelines(name: string): string[] | undefined {
    return this.texts("tools", name, (value) => value.tools[name]?.guidelines, false);
  }

  /** One of harness's own tools' texts: the current set must have them. */
  tool(name: string): ToolTexts {
    const texts = this.texts("tools", name, (value) => value.tools[name], true);
    if (texts === undefined) {
      throw new Error(`harness: the instruction set ${this.name} has no texts of the tool ${name}`);
    } else {
      return texts;
    }
  }

  /** The texts of the schemas a tool's own lay onto by name. */
  schemaSource(own: Record<string, string> | undefined): SchemaTextSource {
    return {
      own: own ?? {},
      shared: (name) => {
        const texts = this.texts("schemas", name, (value) => value.schemas[name], true);
        if (texts === undefined) {
          throw new Error(`harness: the instruction set ${this.name} has no texts of the schema ${name}`);
        } else {
          return texts;
        }
      },
    };
  }

  /** What a codemode namespace of harness's tools says of itself. */
  namespace(name: string): InstructionsValue["namespaces"][string] {
    const texts = this.texts("namespaces", name, (value) => value.namespaces[name], true);
    if (texts === undefined) {
      throw new Error(`harness: the instruction set ${this.name} has no texts of the namespace ${name}`);
    } else {
      return texts;
    }
  }

  /** What a bundled MCP server says of itself. */
  mcpServer(name: string): string {
    const text = this.texts("mcp_servers", name, (value) => value.mcp_servers[name], true);
    if (text === undefined) {
      throw new Error(`harness: the instruction set ${this.name} has no description of the MCP server ${name}`);
    } else {
      return text;
    }
  }

  /** What a bundled MCP server's own tools say of themselves: by tool, the description and the parameters'. */
  mcpTools(server: string): McpToolTexts {
    const texts = this.texts("mcp_tools", server, (value) => value.mcp_tools?.[server], true);
    if (texts === undefined) {
      throw new Error(`harness: the instruction set ${this.name} has no texts of the MCP server ${server}'s tools`);
    } else {
      return texts;
    }
  }

  /** The bundled skills, each laid out as files (by the hash of their content) under `runDir`: their SKILL.md paths by name. */
  skillPaths(runDir: string): Record<string, string> {
    const skills = { ...this.own.skills };
    for (const [name, files] of Object.entries(this.current?.skills ?? {})) {
      if (skills[name] === undefined) {
        // a skill bundled after this archive was taken
        skills[name] = files;
        this.filled.add(`skills.${name}`);
      } else {
        // the archive's own
      }
    }
    const root = join(runDir, "skills");
    const hash = createHash("sha256").update(canonicalJson(skills)).digest("hex").slice(0, 16);
    const dir = join(root, hash);
    if (existsSync(dir)) {
      // laid out already (the content is its name): kept while agents start from it
      const now = new Date();
      utimesSync(dir, now, now);
    } else {
      const temporary = join(root, `.${hash}.${process.pid}.tmp`);
      rmSync(temporary, { recursive: true, force: true });
      for (const [skill, files] of Object.entries(skills)) {
        for (const [file, text] of Object.entries(files)) {
          writeAtomic(join(temporary, skill, file), text, 0o644);
        }
      }
      try {
        renameSync(temporary, dir);
      } catch (error) {
        rmSync(temporary, { recursive: true, force: true });
        if (existsSync(dir)) {
          // another agent laid out the same content first
        } else {
          throw error;
        }
      }
    }
    forgetOldSkills(root, hash);
    return Object.fromEntries(Object.keys(skills).map((skill) => [skill, join(dir, skill, "SKILL.md")]));
  }

  /** A text of the set by its section and name; an archive's lacking one is the current set's, recorded. */
  private texts<T>(section: string, name: string, pick: (value: InstructionsValue) => T | undefined, fill: boolean): T | undefined {
    const own = pick(this.own);
    if (own !== undefined || this.current === undefined || !fill) {
      return own;
    } else {
      const current = pick(this.current);
      if (current !== undefined) {
        this.filled.add(`${section}.${name}`);
      } else {
        // neither has it: the caller tells
      }
      return current;
    }
  }
}

/** Skills directories no agent started from for SKILLS_KEPT_MS go (the one in use is touched at each start). */
function forgetOldSkills(root: string, keep: string): void {
  for (const entry of readdirSync(root)) {
    const path = join(root, entry);
    if (entry === keep || entry.startsWith(".")) {
      // the one in use, or one being laid out
    } else if (Date.now() - statSync(path).mtimeMs > SKILLS_KEPT_MS) {
      rmSync(path, { recursive: true, force: true });
    } else {
      // used lately
    }
  }
}

/**
 * The set a session runs on: its last record; a session with messages and none ran on the current set
 * (it began before sets could be chosen); a new session takes `fallback` (its agent's, or new
 * sessions').
 */
export function sessionInstructionsName(entries: readonly StoredEntry[], fallback: () => string): string {
  const recorded = lastData<{ name: string }>(entries, ENTRY_TYPES.instructions)?.name;
  if (recorded !== undefined) {
    return recorded;
  } else if (entries.some((entry) => entry.type === "message")) {
    return CURRENT;
  } else {
    return fallback();
  }
}

const loaded = new Map<string, Instructions>();
let active: Instructions | undefined;

/** The set this agent works with: its session's (index.ts), the current one until it is chosen. */
export function activeInstructions(): Instructions {
  active ??= instructions(CURRENT);
  return active;
}

/** Makes a set the one this agent works with: its tools, prompt and skills take it from their next registration. */
export function useInstructions(set: Instructions): void {
  active = set;
}

/** The set of a name, read once per process. */
export function instructions(name: string = CURRENT): Instructions {
  const known = loaded.get(name);
  if (known !== undefined) {
    return known;
  } else {
    const set = Instructions.load(name);
    loaded.set(name, set);
    return set;
  }
}
