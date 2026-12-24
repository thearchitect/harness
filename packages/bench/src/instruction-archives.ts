// Archives of the instruction set (packages/extension/src/instructions/instructions-<name>.yaml): taken
// only at the operator's decision, never changed afterwards. Two ways to take one:
//
// - archive: the current set as it is now, under today's date;
// - import: the texts a commit gave the model, from that commit's own code — its prompt, its own tools'
//   registrations, its MCP servers, its skills — and proved the same: laid onto today's code, the
//   archive gives every tool exactly what that commit registered, and the prompt and skills are that
//   commit's to the byte. A commit before the instruction set (prompt.yaml) is read the same way;
// - derive: an archive changed by a changes file's list, each change named with its meaning, and
//   proved to differ from its base by them alone (derive.ts).

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import YAML from "yaml";
import { decode } from "#protocol/documents/document.ts";
import { INSTRUCTIONS, INSTRUCTIONS_FORM } from "#protocol/documents/kinds.ts";
import { FORMER_CURRENT } from "#protocol/state.ts";
import {
  DEFAULT_INSTRUCTIONS,
  isCurrentSet,
  instructionSetFile,
  instructionsDir,
  instructionsHash,
  Instructions,
  joinSet,
  readInstructionSet,
  readSharedTexts,
  useInstructions,
  type FormTexts,
  type InstructionsValue,
} from "#extension/core/instruction-sets.ts";
import { namedPaths, schemaTexts } from "#extension/core/schema-texts.ts";
import { derive, derivedMeta, readChanges } from "./derive.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");

/** pi's tools harness registers as pi words them. */
const PI_TOOLS = new Set(["write", "edit"]);

/** An archive's name: its date, and a label when a day has several or the set was made, not taken. */
export function archiveName(date: string, label: string | undefined): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`not a date: ${date}`);
  } else if (label !== undefined && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(label)) {
    throw new Error(`a label is lowercase words joined by -: ${label}`);
  } else {
    return label === undefined ? date : `${date}-${label}`;
  }
}

type Loader = (path: string) => Promise<Record<string, (...args: never[]) => unknown>>;

/** The tools a checkout's code registers, as pi gets them, with `set` active where the code takes texts from one. */
async function registeredTools(load: Loader): Promise<ToolDefinition[]> {
  const tools: ToolDefinition[] = [];
  const target = { registerTool: (tool: ToolDefinition) => tools.push(tool), events: { on: () => () => undefined, emit: () => undefined } };
  const pi = new Proxy(target, { get: (object, property) => (property in object ? object[property as keyof typeof object] : () => undefined) }) as unknown as ExtensionAPI;
  const builtins = await load("tools/builtins.ts");
  const BashCalls = builtins.BashCalls as unknown as new () => unknown;
  (builtins.registerBuiltins as (...args: unknown[]) => void)(pi, { interrupts: {}, agentDir: "/nonexistent", commands: {}, mode: () => "plan", calls: new BashCalls() });
  ((await load("tasks/tools.ts")).registerTaskTools as (...args: unknown[]) => void)(pi, { book: {}, journal: {}, commands: {}, bashCalls: new BashCalls(), subagents: {}, interrupts: {}, agentDir: "/nonexistent", mode: () => "plan", model: () => undefined, subagent: false });
  ((await load("tools/lsp/tool_lsp.ts")).registerLspTools as (...args: unknown[]) => void)(pi, async () => ({}), async () => ({ kind: "allowed" }), async () => false);
  ((await load("tools/project_tree.ts")).registerProjectTree as (...args: unknown[]) => void)(pi);
  ((await load("tools/send_file.ts")).registerSendFile as (...args: unknown[]) => void)(pi);
  ((await load("tools/ask_secret.ts")).registerAskSecret as (...args: unknown[]) => void)(pi, {});
  ((await load("tools/display_file.ts")).registerDisplayFile as (...args: unknown[]) => void)(pi);
  return tools;
}

/** What the bundled MCP servers say of themselves in a checkout's code. */
async function mcpDescriptions(load: Loader): Promise<Record<string, string>> {
  const bin = new Proxy({}, { get: (_object, property) => `/bin/${String(property)}` });
  const servers = ((await load("deps.ts")).bundledMcpServers as (bin: unknown) => Record<string, { description: string }>)(bin);
  return Object.fromEntries(Object.entries(servers).map(([name, config]) => [name, config.description]));
}

function loaderOf(root: string): Loader {
  return async (path) => (await import(pathToFileURL(join(root, "packages", "extension", "src", path)).href)) as Record<string, (...args: never[]) => unknown>;
}

/** The skills of a commit before the instruction set: the files of its skills directory. */
function skillFiles(dir: string): Record<string, Record<string, string>> {
  const skills: Record<string, Record<string, string>> = {};
  for (const skill of readdirSync(dir).sort()) {
    const files: Record<string, string> = {};
    const walk = (at: string): void => {
      for (const entry of readdirSync(at).sort((a, b) => (a === "SKILL.md" ? -1 : b === "SKILL.md" ? 1 : a.localeCompare(b)))) {
        const path = join(at, entry);
        if (statSync(path).isDirectory()) {
          walk(path);
        } else {
          files[relative(join(dir, skill), path)] = readFileSync(path, "utf8");
        }
      }
    };
    walk(join(dir, skill));
    skills[skill] = files;
  }
  return skills;
}

/** A tool's rules as a commit gave them: prompt.yaml's replacement, else its own. */
type OldPrompt = { preamble: string; sections: Record<string, string>; tool_guidelines?: Record<string, string>; guidelines: Record<string, string>; skill_guidelines: Record<string, string> };

/**
 * The texts a checkout's code gives the model, as an instruction set; the shared schemas are today's
 * (a text of an older schema under a path today's code shares is moved to that schema's).
 */
async function textsOf(root: string, today: ToolDefinition[]): Promise<{ value: InstructionsValue; registered: ToolDefinition[]; mcp: Record<string, string> }> {
  const load = loaderOf(root);
  const registered = await registeredTools(load);
  const mcp = await mcpDescriptions(load);
  // the set of a commit: `current-points` (joined with shared.yaml once the sets share their texts),
  // `instructions.yaml` of the one current set before them
  const sets = join(root, "packages", "extension", "src", "instructions");
  const points = join(sets, `instructions-${FORMER_CURRENT.now}.yaml`);
  const setFile = existsSync(points) ? points : join(sets, "instructions.yaml");
  if (existsSync(join(sets, "shared.yaml"))) {
    // a commit of shared texts: its current-points is its form joined with them
    return { value: readInstructionSet(FORMER_CURRENT.now, sets), registered, mcp };
  } else if (existsSync(setFile)) {
    // a commit of the instruction set: its file is its texts
    const decoded = decode(INSTRUCTIONS, YAML.parse(readFileSync(setFile, "utf8")));
    if (!decoded.ok) {
      throw new Error(`${setFile}: ${decoded.detail}`);
    } else {
      const { meta: _meta, ...value } = decoded.value;
      return { value, registered, mcp };
    }
  } else {
    const prompt = YAML.parse(readFileSync(join(root, "packages", "extension", "src", "core", "prompt.yaml"), "utf8")) as OldPrompt;
    const shapes = new Map(today.map((tool) => [tool.name, tool]));
    const tools: InstructionsValue["tools"] = {};
    const schemas: InstructionsValue["schemas"] = {};
    const namespaces: InstructionsValue["namespaces"] = {};
    /** A text at `path` of a schema today's code declares as `todays`: there, or in the shared schema it falls under. */
    const place = (todays: TSchema | undefined, path: string, text: string, into: Record<string, string>, where: string): void => {
      const under = (todays !== undefined ? namedPaths(todays) : []).find(
        ({ path: at }) => path === at || path.startsWith(`${at}.`) || path.startsWith(`${at}[`) || path.startsWith(`${at}|`) || path.startsWith(`${at}{`),
      );
      if (under === undefined) {
        if (into[path] !== undefined && into[path] !== text) {
          throw new Error(`${where} at ${path}: two texts in one commit`);
        } else {
          into[path] = text;
        }
      } else {
        const rest = path.slice(under.path.length);
        const texts = schemas[under.name] ?? {};
        schemas[under.name] = texts;
        place(under.schema, rest.startsWith(".") ? rest.slice(1) : rest, text, texts, `schemas.${under.name}`);
      }
    };
    /** A schema's own texts; those under a path today's code shares go to that shared schema. */
    const split = (schema: TSchema, todays: TSchema | undefined, where: string): Record<string, string> => {
      const own: Record<string, string> = {};
      for (const [path, text] of Object.entries(schemaTexts(schema).own)) {
        place(todays, path, text, own, where);
      }
      return own;
    };
    for (const tool of registered) {
      if (PI_TOOLS.has(tool.name)) {
        // pi's
      } else {
        const shape = shapes.get(tool.name);
        const replacement = prompt.tool_guidelines?.[tool.name];
        const guidelines = replacement !== undefined ? [replacement] : tool.promptGuidelines;
        const parameters = split(tool.parameters, shape?.parameters, `tools.${tool.name}.parameters`);
        const output = tool.outputSchema !== undefined ? split(tool.outputSchema, shape?.outputSchema, `tools.${tool.name}.output`) : {};
        tools[tool.name] = {
          description: tool.description,
          ...(tool.promptSnippet !== undefined ? { snippet: tool.promptSnippet } : {}),
          ...(guidelines !== undefined && guidelines.length > 0 ? { guidelines } : {}),
          ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
          ...(Object.keys(output).length > 0 ? { output } : {}),
        };
        const namespace = tool.namespace;
        if (namespace !== undefined) {
          namespaces[namespace.name] = { description: namespace.description ?? "", instructions: namespace.instructions ?? "" };
        } else {
          // not in a namespace
        }
      }
    }
    for (const [name, rule] of Object.entries(prompt.tool_guidelines ?? {})) {
      if (tools[name] === undefined) {
        tools[name] = { guidelines: [rule] };
      } else {
        // harness's own: taken above
      }
    }
    const current = readInstructionSet(DEFAULT_INSTRUCTIONS);
    const value: InstructionsValue = {
      prompt: {
        preamble: prompt.preamble,
        sections: prompt.sections,
        guidelines: prompt.guidelines,
        skill_guidelines: prompt.skill_guidelines,
        // what a lent server says was not a text of the prompt before the set: as the code wrote it, today's
        lent_server: current.prompt.lent_server,
      },
      tools,
      schemas,
      namespaces,
      mcp_servers: mcp,
      skills: skillFiles(join(root, "packages", "extension", "src", "skills")),
    };
    return { value, registered, mcp };
  }
}

/**
 * What an archive lacks that the current set has: taken from it when the archive is used. Not the rules
 * of others' tools: an archive without one gave those tools their own rules, and so does it when used.
 */
function lacking(value: InstructionsValue, current: InstructionsValue): string[] {
  const parts = ["tools", "schemas", "namespaces", "mcp_servers", "skills"] as const;
  return parts.flatMap((part) =>
    Object.keys(current[part])
      .filter((name) => !(name in value[part]) && !(part === "tools" && current.tools[name]?.description === undefined))
      .map((name) => `${part}.${name}`),
  );
}

/** The archive file's text: its meta first, then the texts. */
function archiveText(value: InstructionsValue, meta: NonNullable<InstructionsValue["meta"]>): string {
  const document = new YAML.Document({ version: 1, meta, ...value });
  document.commentBefore = ` An archive of the instruction set (packages/extension/src/core/instruction-sets.ts): ${meta.why}\n Never changed: its meta.sha256 is the hash of its texts.`;
  const text = document.toString({ lineWidth: 0, blockQuote: "literal" });
  const back = decode(INSTRUCTIONS, YAML.parse(text));
  if (!back.ok || !isDeepStrictEqual(back.value, { meta, ...value })) {
    throw new Error("the archive does not read back to the same texts");
  } else {
    return text;
  }
}

/** The fields of two tool definitions that are texts or carry them. */
function shown(tool: ToolDefinition): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify({ description: tool.description, promptSnippet: tool.promptSnippet, promptGuidelines: tool.promptGuidelines, parameters: tool.parameters, outputSchema: tool.outputSchema, namespace: tool.namespace }),
  ) as Record<string, unknown>;
}

/**
 * The proof an imported archive is its commit's: laid onto today's code, every tool gets exactly what the
 * commit registered; the MCP servers say what they said; the prompt's texts and the skills' files are
 * the commit's. Returns what differs (nothing, for an archive that is its commit's).
 */
async function differences(name: string, from: { registered: ToolDefinition[]; mcp: Record<string, string>; value: InstructionsValue }): Promise<string[]> {
  const set = Instructions.load(name);
  useInstructions(set);
  try {
    const laid = await registeredTools(loaderOf(ROOT));
    const today = new Map(laid.map((tool) => [tool.name, tool]));
    const found: string[] = [];
    for (const tool of from.registered.filter((tool) => !PI_TOOLS.has(tool.name))) {
      const ours = today.get(tool.name);
      if (ours === undefined) {
        found.push(`${tool.name}: no such tool today`);
      } else {
        const theirs = shown(tool);
        const mine = shown(ours);
        // a rule prompt.yaml replaced was the commit's rule, whatever the tool carried
        const replaced = from.value.tools[tool.name]?.guidelines;
        theirs.promptGuidelines = replaced ?? theirs.promptGuidelines;
        for (const key of Object.keys(theirs)) {
          if (!isDeepStrictEqual(theirs[key], mine[key])) {
            found.push(`${tool.name}.${key}`);
          } else {
            // the same
          }
        }
      }
    }
    const mcp = await mcpDescriptions(loaderOf(ROOT));
    for (const [server, text] of Object.entries(from.mcp)) {
      if (mcp[server] !== text) {
        found.push(`mcp_servers.${server}`);
      } else {
        // the same
      }
    }
    return found;
  } finally {
    useInstructions(Instructions.load(DEFAULT_INSTRUCTIONS));
  }
}

/** Takes a current set as an archive under today's date. */
export function archiveCurrent(set: string, why: string, label: string | undefined, today = new Date()): string {
  const name = archiveName(today.toISOString().slice(0, 10), label);
  const file = instructionSetFile(name);
  if (!isCurrentSet(set)) {
    throw new Error(`${set} is not a current set: an archive is taken of one`);
  } else if (existsSync(file)) {
    throw new Error(`${file} exists: an archive is never changed (give another --label)`);
  } else {
    const { meta: _meta, ...value } = readInstructionSet(set);
    const head = execFileSync("git", ["-C", ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    writeFileSync(file, archiveText(value, { from: head, date: today.toISOString().slice(0, 10), why, sha256: instructionsHash(value) }));
    return file;
  }
}

/** Takes the texts a commit gave the model as an archive under that commit's date, and proves them its. */
export async function importCommit(commit: string, why: string, label: string | undefined): Promise<{ file: string; filled: string[] }> {
  const short = execFileSync("git", ["-C", ROOT, "rev-parse", "--short", commit], { encoding: "utf8" }).trim();
  const date = execFileSync("git", ["-C", ROOT, "show", "-s", "--format=%cs", commit], { encoding: "utf8" }).trim();
  const name = archiveName(date, label);
  const file = instructionSetFile(name);
  if (existsSync(file)) {
    throw new Error(`${file} exists: an archive is never changed (give another --label)`);
  } else {
    const checkout = mkdtempSync(join(tmpdir(), "harness-import-"));
    try {
      execFileSync("git", ["-C", ROOT, "worktree", "add", "--detach", "--quiet", checkout, short]);
      // its code runs on today's packages: its tools only register, nothing of theirs runs
      symlinkSync(join(ROOT, "node_modules"), join(checkout, "node_modules"));
      const today = await registeredTools(loaderOf(ROOT));
      const from = await textsOf(checkout, today);
      const current = readInstructionSet(DEFAULT_INSTRUCTIONS);
      const filled = lacking(from.value, current);
      writeFileSync(file, archiveText(from.value, { from: short, date, why, sha256: instructionsHash(from.value), ...(filled.length > 0 ? { filled } : {}) }));
      const found = await differences(name, from);
      if (found.length > 0) {
        rmSync(file);
        throw new Error(`the archive of ${short} is not what ${short} gave the model: ${found.join(", ")}`);
      } else {
        return { file, filled };
      }
    } finally {
      execFileSync("git", ["-C", ROOT, "worktree", "remove", "--force", checkout]);
      rmSync(checkout, { recursive: true, force: true });
    }
  }
}

/**
 * Derives an archive from another by the changes a changes file lists (derive.ts), under its base's
 * date and the given label; what it lacks of the current set is filled from it, as an imported one's.
 */
export function deriveArchive(changesFile: string, why: string, label: string): string {
  const changes = readChanges(changesFile);
  const base = readInstructionSet(changes.base);
  const name = archiveName(base.meta?.date ?? "", label);
  const file = instructionSetFile(name);
  if (base.meta === undefined) {
    throw new Error(`${changes.base}: an archive has its meta`);
  } else if (existsSync(file)) {
    throw new Error(`${file} exists: an archive is never changed (give another --label)`);
  } else {
    const value = derive(changes);
    const filled = lacking(value, readInstructionSet(DEFAULT_INSTRUCTIONS));
    const meta = derivedMeta(value, changes, relative(ROOT, changesFile), base.meta.date, why);
    writeFileSync(file, archiveText(value, { ...meta, ...(filled.length > 0 ? { filled } : {}) }));
    return file;
  }
}

/**
 * Makes a current set from an archive by the changes a changes file lists (derive.ts): the set's
 * file whole, its header the default set's, no meta (a current set changes). Nothing else of the
 * base may differ, as for a derived archive.
 */
export function deriveCurrent(changesFile: string, set: string): string {
  if (!isCurrentSet(set)) {
    throw new Error(`${set} is not a current set`);
  } else {
    const { meta: _meta, ...value } = derive(readChanges(changesFile));
    const shared = readSharedTexts();
    const form = { prompt: { preamble: value.prompt.preamble, sections: Object.fromEntries(Object.entries(value.prompt.sections).filter(([name]) => !(name in shared.prompt.sections))) } };
    // the set is its form and the shared texts: the list may change nothing else
    const joined = joinSet(form, shared, changesFile);
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(joined)), JSON.parse(JSON.stringify(value)))) {
      throw new Error(`${changesFile}: the derived set differs from shared.yaml beyond the form (the preamble and the prompt's sections but the shared ones)`);
    } else {
      const file = instructionSetFile(set);
      writeFileSync(file, formText(form));
      return file;
    }
  }
}

/** A current set's form file: the default set's header (what each part is), then its texts. */
function formText(form: FormTexts): string {
  const lines = readFileSync(instructionSetFile(DEFAULT_INSTRUCTIONS), "utf8").split("\n");
  const end = lines.findIndex((line) => line !== "" && !line.startsWith("#"));
  const header = lines.slice(0, end).join("\n").trimEnd();
  const text = `${header}\n\n${new YAML.Document({ version: INSTRUCTIONS_FORM.version, ...form }).toString({ lineWidth: 0, blockQuote: "literal" })}`;
  const back = decode(INSTRUCTIONS_FORM, YAML.parse(text));
  if (!back.ok || !isDeepStrictEqual(back.value, form)) {
    throw new Error("the form does not read back to the same texts");
  } else {
    return text;
  }
}

/** Every archive is what it was taken as: its texts hash to its meta.sha256. Returns the ones that are not. */
export function changedArchives(): string[] {
  return readdirSync(instructionsDir())
    .map((file) => /^instructions-(.+)\.yaml$/.exec(file)?.[1])
    .filter((name): name is string => name !== undefined && !isCurrentSet(name))
    .filter((name) => {
      const { meta, ...value } = readInstructionSet(name);
      return meta === undefined || meta.sha256 !== instructionsHash(value);
    });
}
