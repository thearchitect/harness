// The instruction sets: every text harness gives the model (docs/extending/prompt-style.md). Not the
// project's instruction files (AGENTS.md and the like: core/instructions.ts). A current set
// (CURRENT_SETS: one set of meanings, each told in its own form) is its form,
// instructions/instructions-<form>.yaml (the preamble and the prompt's sections but ground_rules),
// joined with the texts all of them share, instructions/shared.yaml: the `instructions` document
// (protocol/documents/kinds.ts). The files are read here only.
//
// A set is strict: a text the code asks for and the set lacks fails the agent's start. The bundled
// skills are files of the set: an agent lays them out once by the hash of their content
// (`~/.harness/run/skills/<hash>/<skill>/…`) and gives pi their paths.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { appPath } from "#protocol/app-root.ts";
import { decode, type DocumentValue } from "#protocol/documents/document.ts";
import type { INSTRUCTIONS } from "#protocol/documents/kinds.ts";
import { INSTRUCTIONS_FORM, INSTRUCTIONS_SHARED } from "#protocol/documents/kinds.ts";
import type { DocumentDef } from "#protocol/documents/document.ts";
import type { Static, TSchema } from "typebox";
import { ENTRY_TYPES } from "#protocol/documents/entries.ts";
import { CURRENT_SETS, DEFAULT_INSTRUCTIONS, isCurrentSet } from "#protocol/state.ts";
import { lastData, type StoredEntry } from "#protocol/stored-view.ts";
import { writeAtomic } from "#store/atomic.ts";
import type { SchemaTextSource } from "./schema-texts.ts";

export type InstructionsValue = DocumentValue<typeof INSTRUCTIONS>;
export type ToolTexts = InstructionsValue["tools"][string];
/** A bundled MCP server's tools' texts, by tool. */
export type McpToolTexts = NonNullable<InstructionsValue["mcp_tools"]>[string];

export { CURRENT_SETS, DEFAULT_INSTRUCTIONS, isCurrentSet };

/** How long a laid-out skills directory no agent started from stays (ms). */
const SKILLS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/** The directory of the sets: the checkout's or the bundle's sources. */
export function instructionsDir(): string {
  return appPath("packages", "extension", "src", "instructions");
}

/** A set's form in `dir`: a set's name is its file's without `instructions-` and `.yaml`. */
export function instructionSetFile(name: string, dir = instructionsDir()): string {
  return join(dir, `instructions-${name}.yaml`);
}

/** The texts the current sets share, in `dir`. */
export function sharedTextsFile(dir = instructionsDir()): string {
  return join(dir, "shared.yaml");
}

export type SharedTexts = DocumentValue<typeof INSTRUCTIONS_SHARED>;
export type FormTexts = DocumentValue<typeof INSTRUCTIONS_FORM>;

/** A file of the sets as its document decodes; any problem is the agent's start failing, saying which file and why. */
function readDocument<S extends TSchema>(def: DocumentDef<S>, file: string): Static<S> {
  let raw: unknown;
  try {
    raw = YAML.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`harness: ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const decoded = decode(def, raw);
  if (decoded.ok) {
    return decoded.value;
  } else {
    throw new Error(`harness: ${file}: ${decoded.detail}`);
  }
}

/** The texts the current sets share. */
export function readSharedTexts(dir = instructionsDir()): SharedTexts {
  return readDocument(INSTRUCTIONS_SHARED, sharedTextsFile(dir));
}

/** A set's own texts, its form. */
export function readForm(name: string, dir = instructionsDir()): FormTexts {
  return readDocument(INSTRUCTIONS_FORM, instructionSetFile(name, dir));
}

/**
 * A set: its form joined with the shared texts (the prompt's sections the shared ones first,
 * though the code orders them). A section or a referenced text both have is an error, naming it: one
 * text, one place. So is a reference the set cannot resolve (checkReferences).
 */
export function joinSet(form: FormTexts, shared: SharedTexts, where: string): InstructionsValue {
  const twice = [
    ...Object.keys(form.prompt.sections)
      .filter((name) => name in shared.prompt.sections)
      .map((name) => `prompt.sections.${name}`),
    ...Object.keys(form.prompt)
      .filter((name) => name !== "sections" && name in shared.prompt)
      .map((name) => `prompt.${name}`),
  ];
  if (twice.length > 0) {
    throw new Error(`harness: ${where}: ${twice.join(", ")} in the form and in shared.yaml: a text is the form's or the shared one`);
  } else {
    const joined: InstructionsValue = {
      // the referenced texts of both, with the shared ones' and the form's own
      prompt: { ...shared.prompt, ...form.prompt, sections: { ...shared.prompt.sections, ...form.prompt.sections } },
      tools: shared.tools,
      schemas: shared.schemas,
      namespaces: shared.namespaces,
      mcp_servers: shared.mcp_servers,
      mcp_tools: shared.mcp_tools,
      skills: shared.skills,
    };
    const problems = checkReferences(joined);
    if (problems.length > 0) {
      throw new Error(`harness: ${where}: ${problems.join("; ")}`);
    } else {
      return joined;
    }
  }
}

/**
 * A line that is a reference to a text of the set by its full key (`{{prompt.beautiful_code}}`), with
 * any indentation: the key has a dot. Upper-case names without one are values (fillValues).
 */
const REFERENCE_LINE = /^([ \t]*)\{\{([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+)\}\}[ \t]*$/;

/** The texts of `prompt` that are output on their own; any other of its texts is only referenced. */
const PROMPT_OUTPUT: ReadonlySet<string> = new Set(["preamble", "sections", "guidelines", "skill_guidelines", "lent_server", "stopped_by_interrupt", "stopped_run", "agent_stopped"]);

/** The texts a reference may stand in: those the system prompt is made of (core/prompt.ts). */
const REFERRING = /^(prompt\.preamble|prompt\.(sections|guidelines|skill_guidelines)\.[^.]+|tools\.[^.]+\.guidelines\.\d+)$/;

/** The keys a text references, in order. */
export function referencesOf(text: string): string[] {
  return text.split("\n").flatMap((line) => {
    const reference = REFERENCE_LINE.exec(line);
    return reference !== null ? [reference[2] ?? ""] : [];
  });
}

/** The texts only referenced, by their full key (`prompt.beautiful_code`). */
export function referencedTexts(value: InstructionsValue): Record<string, string> {
  return Object.fromEntries(
    Object.entries(value.prompt as Record<string, unknown>).flatMap(([name, text]): [string, string][] =>
      !PROMPT_OUTPUT.has(name) && typeof text === "string" ? [[`prompt.${name}`, text]] : [],
    ),
  );
}

/**
 * What is wrong with a set's references, one line each: a reference names a text that does not
 * exist, or one output on its own; a referenced text references another (one level only); a
 * reference stands where nothing resolves it.
 */
function checkReferences(value: InstructionsValue): string[] {
  const texts = textsByPath(value);
  const referenced = referencedTexts(value);
  return [...texts].flatMap(([path, text]) =>
    referencesOf(text).flatMap((key) => {
      if (path in referenced) {
        return [`${path} references ${key}: a referenced text references nothing (one level only)`];
      } else if (!REFERRING.test(path)) {
        return [`${path} references ${key}: only the system prompt's texts reference others`];
      } else if (key in referenced) {
        return [];
      } else if (texts.has(key) || [...texts.keys()].some((other) => other.startsWith(`${key}.`))) {
        return [`${path} references ${key}: a text output on its own is never referenced`];
      } else {
        return [`${path} references ${key}: no such text`];
      }
    }),
  );
}

/**
 * A text with its references resolved: an included text in the reference's line, every line of it
 * given the line's indentation; an excluded one removes the line (and the blank line after it, when
 * it stood alone between blank lines: no paragraph is left twice apart).
 */
export function withReferences(text: string, texts: Record<string, string>, included: (key: string) => boolean): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const reference = REFERENCE_LINE.exec(line);
    if (reference === null) {
      out.push(line);
    } else {
      const [, indentation = "", key = ""] = reference;
      const referenced = texts[key];
      if (referenced === undefined) {
        throw new Error(`harness: no text ${key} to reference`);
      } else if (included(key)) {
        out.push(...referenced.replace(/\n+$/, "").split("\n").map((part) => (part === "" ? "" : `${indentation}${part}`)));
      } else if ((out.length === 0 || out.at(-1) === "") && lines[index + 1] === "") {
        // a paragraph of its own: the blank line after it goes too
        index += 1;
      } else {
        // a line among others: only it goes
      }
    }
  }
  return out.join("\n");
}

/** Every text of a set by its path (`tools.bash.description`). */
export function textsByPath(texts: InstructionsValue): Map<string, string> {
  const found = new Map<string, string>();
  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      found.set(path, node);
    } else if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}.${index}`));
    } else if (typeof node === "object" && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        walk(child, path === "" ? key : `${path}.${key}`);
      }
    } else {
      // a number (the format's version): not a text
    }
  };
  walk(texts, "");
  return found;
}

/** A set as it decodes: its form joined with the shared texts. */
export function readInstructionSet(name: string, dir = instructionsDir()): InstructionsValue {
  const file = instructionSetFile(name, dir);
  if (!isCurrentSet(name) || !existsSync(file)) {
    throw new Error(`harness: no instruction set ${name} (${CURRENT_SETS.join(", ")})`);
  } else {
    return joinSet(readForm(name, dir), readSharedTexts(dir), file);
  }
}

/** A set's hash: of its texts, whatever their YAML formatting. */
export function instructionsHash(value: InstructionsValue): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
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

/** One instruction set as the agent uses it. */
export class Instructions {
  readonly name: string;
  private readonly own: InstructionsValue;

  private constructor(name: string, own: InstructionsValue) {
    this.name = name;
    this.own = own;
  }

  /** A set from `dir` (the bundle's unless a test lays its own out). */
  static load(name: string, dir = instructionsDir()): Instructions {
    return new Instructions(name, readInstructionSet(name, dir));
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

  /** The texts only referenced (`{{prompt.<name>}}`), by their full key. */
  referenced(): Record<string, string> {
    return referencedTexts(this.own);
  }

  /** The rules a tool has in <rules>, when the set gives them (its own tools' and the replacements of others'). */
  toolGuidelines(name: string): string[] | undefined {
    return this.own.tools[name]?.guidelines;
  }

  /** One of harness's own tools' texts: the current set must have them. */
  tool(name: string): ToolTexts {
    const texts = this.own.tools[name];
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
        const texts = this.own.schemas[name];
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
    const texts = this.own.namespaces[name];
    if (texts === undefined) {
      throw new Error(`harness: the instruction set ${this.name} has no texts of the namespace ${name}`);
    } else {
      return texts;
    }
  }

  /** What a bundled MCP server says of itself. */
  mcpServer(name: string): string {
    const text = this.own.mcp_servers[name];
    if (text === undefined) {
      throw new Error(`harness: the instruction set ${this.name} has no description of the MCP server ${name}`);
    } else {
      return text;
    }
  }

  /** What a bundled MCP server's own tools say of themselves: by tool, the description and the parameters'. */
  mcpTools(server: string): McpToolTexts {
    const texts = this.own.mcp_tools?.[server];
    if (texts === undefined) {
      throw new Error(`harness: the instruction set ${this.name} has no texts of the MCP server ${server}'s tools`);
    } else {
      return texts;
    }
  }

  /** The bundled skills, each laid out as files (by the hash of their content) under `runDir`: their SKILL.md paths by name. */
  skillPaths(runDir: string): Record<string, string> {
    const skills = this.own.skills;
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

/** The set a session runs on: its last record; one without, `fallback` (its agent's, or new sessions'). */
export function sessionInstructions(entries: readonly StoredEntry[], fallback: () => string): string {
  const recorded = lastData<{ name: string }>(entries, ENTRY_TYPES.instructions);
  if (recorded !== undefined) {
    return recorded.name;
  } else {
    return fallback();
  }
}

/** The status line of a session's set: none for the default one, another by its name. */
export function instructionsStatus(set: Instructions): string | undefined {
  if (set.name === DEFAULT_INSTRUCTIONS) {
    return undefined;
  } else {
    return `instructions: ${set.name}`;
  }
}

const loaded = new Map<string, Instructions>();
let active: Instructions | undefined;

/** The set this agent works with: its session's (index.ts), the default one until it is chosen. */
export function activeInstructions(): Instructions {
  active ??= instructions(DEFAULT_INSTRUCTIONS);
  return active;
}

/** Makes a set the one this agent works with: its tools, prompt and skills take it from their next registration. */
export function useInstructions(set: Instructions): void {
  active = set;
}

/** The set of a name, read once per process. */
export function instructions(name: string = DEFAULT_INSTRUCTIONS): Instructions {
  const known = loaded.get(name);
  if (known !== undefined) {
    return known;
  } else {
    const set = Instructions.load(name);
    loaded.set(name, set);
    return set;
  }
}
