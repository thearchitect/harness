/**
 * harness - the system prompt.
 *
 * The harness owns the whole system prompt. Setting
 * systemPromptOptions.customPrompt (the documented SYSTEM.md mechanism) makes
 * pi drop its built-in preamble, <tools>, <rules> and <docs>;
 * assembleSystemPrompt renders their replacements from the agent's instruction
 * set (core/instruction-sets.ts, `prompt` and `tools.<name>.guidelines`) and from
 * the same options pi would use. pi still renders <addendum>
 * (APPEND_SYSTEM.md), <project_context>, <skills> and <cwd>, and other
 * extensions keep contributing their own sections. A declared tool's rules in
 * <rules> are the set's when it gives them, else the tool's own
 * promptGuidelines. A line `{{prompt.<name>}}` of the set's texts references a
 * text by its key (core/instruction-sets.ts): INCLUDED decides by the run's
 * facts whether the run holds it.
 *
 * Limits of the pi 1.4 extension API, accepted by design:
 * - pi re-renders its own <tools>/<rules> before every turn; these are
 *   rendered once per run, in before_agent_start (the only hook with prompt
 *   options). A tool activated mid-run is declared to the model at once and
 *   listed in <tools>/<rules> from the next run on.
 * - promptGuidelines pushed by before_agent_start handlers that run after the
 *   harness are not rendered. Handlers run in extension load order and the
 *   launcher loads the harness first; every other guideline in use arrives
 *   through tool definitions (toolGuidelines), complete before any handler
 *   runs. The final run options are not public, so such a loss is not
 *   detectable.
 */

import { formatSkillsForPrompt, getDocsPath, type NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import type { RunMode } from "#protocol/state.ts";
import { existsSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { APP_ROOT } from "#protocol/app-root.ts";
import { machineName } from "#protocol/machine.ts";
import { activeInstructions, withReferences, type Instructions } from "./instruction-sets.ts";

/** The set's `prompt.sections`, rendered as <name> blocks in this order after <tools> and <rules>. */
const SECTION_NAMES = ["ground_rules", "mode_policies", "engineering_principles", "code_exploration", "harness_docs"] as const;

/** The sources' root: the checkout, or share/harness/src of the bundle. */
export const HARNESS_SRC = APP_ROOT;

/** Where the prompt's documentation paths point: harness's documents, its sources, pi's documents of this bundle. */
export function documentationPaths(): { docs: string; src: string; piDocs: string } {
  const bundled = join(HARNESS_SRC, "pi", "coding-agent", "docs");
  return { docs: join(HARNESS_SRC, "docs"), src: HARNESS_SRC, piDocs: existsSync(bundled) ? bundled : getDocsPath() };
}
type SectionName = (typeof SECTION_NAMES)[number];

type PromptTexts = {
  preamble: string;
  /** In SECTION_NAMES' order: every one. */
  sections: Record<SectionName, string>;
  guidelines: string[];
  /** Per bundled skill: a rule shown only while the skill is on (nix `skills`). */
  skillGuidelines: Record<string, string>;
};

/**
 * Openings of pi's built-in preamble and <docs>: either one in the final
 * prompt means pi's default prompt came back.
 */
const PI_PROMPT_MARKERS = [
  "You are an expert coding assistant operating inside pi",
  "Pi documentation (read only when the user asks about pi itself",
];

const promptTexts = new WeakMap<Instructions, PromptTexts>();

/**
 * The set's prompt, checked: no section but the known ones, every text non-empty (trimmed), every
 * section there. A set of another shape fails the agent's start rather than give a prompt with parts
 * missing.
 */
function promptOf(set: Instructions): PromptTexts {
  const known = promptTexts.get(set);
  if (known !== undefined) {
    return known;
  } else {
    const fail = (what: string): never => {
      throw new Error(`harness: the instruction set ${set.name}: prompt.${what}`);
    };
    const text = (value: string | undefined, key: string): string => (value !== undefined && value.trim() !== "" ? value.trim() : fail(`${key} must be a non-empty text`));
    const texts = (values: Record<string, string>, key: string): Record<string, string> => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, text(value, `${key}.${name}`)]));
    const { prompt } = set;
    const extra = Object.keys(prompt.sections).filter((name) => !(SECTION_NAMES as readonly string[]).includes(name));
    if (extra.length > 0) {
      return fail(`sections: no such section ${extra.join(", ")} (there are ${SECTION_NAMES.join(", ")})`);
    } else {
      const made: PromptTexts = {
        preamble: text(prompt.preamble, "preamble"),
        sections: Object.fromEntries(
          SECTION_NAMES.map((name) => [name, text(prompt.sections[name], `sections.${name}`)]),
        ) as Record<SectionName, string>,
        guidelines: Object.values(texts(prompt.guidelines, "guidelines")),
        skillGuidelines: texts(prompt.skill_guidelines, "skill_guidelines"),
      };
      promptTexts.set(set, made);
      return made;
    }
  }
}

/** pi's <tools> format: one `- name: snippet` line per declared tool that has a snippet. */
function renderTools(declaredTools: string[], toolSnippets: Record<string, string>): string {
  const lines = declaredTools.flatMap((name) => {
    const snippet = toolSnippets[name];
    if (snippet) {
      return [`- ${name}: ${snippet}`];
    } else {
      // pi lists only tools that contribute a snippet
      return [];
    }
  });
  if (lines.length > 0) {
    return lines.join("\n");
  } else {
    return "(none)";
  }
}

/**
 * Bullets in order, each once: the declared tools' guidelines (the set's where it
 * gives them), then the given ones.
 */
function renderRules(
  set: Instructions,
  declaredTools: string[],
  toolGuidelines: Record<string, string[]>,
  resolved: (text: string) => string,
  guidelines: string[],
): string {
  // the set's own rules may reference its texts; other extensions' are as they give them
  const toolRules = declaredTools.flatMap((name) => set.toolGuidelines(name)?.map(resolved) ?? toolGuidelines[name] ?? []);
  const rules = new Set<string>();
  for (const rule of [...toolRules, ...guidelines]) {
    const normalized = rule.trim();
    if (normalized !== "") {
      rules.add(normalized);
    } else {
      // an empty contribution renders nothing
    }
  }
  return [...rules].map((rule) => `- ${rule}`).join("\n");
}

/** What a run decides of the prompt's referenced texts, computed at its start. */
export type RunTexts = {
  /** The project's settings switch "Write beautiful code" off (`noBeautifulCodeAnymore`). */
  noBeautifulCode: boolean;
  /** The lsp_* tools are active in this run (the hub's `agents.lsp`). */
  lsp: boolean;
};

/**
 * The texts referenced by key (`{{prompt.<name>}}`) that a run may leave out: whether it holds each.
 * A key not here is always included.
 */
const INCLUDED: Record<string, (run: RunTexts) => boolean> = {
  "prompt.beautiful_code": (run) => !run.noBeautifulCode,
  "prompt.lsp_meaning": (run) => run.lsp,
  "prompt.lsp_refactoring": (run) => run.lsp,
  "prompt.lsp_file_edit": (run) => run.lsp,
};

/**
 * The hub's machine (`user@host`): the hub tells its agents (HARNESS_MACHINE); outside a hub, this
 * process's own, by the same rule.
 */
function hubMachine(): string {
  const told = process.env.HARNESS_MACHINE;
  return told !== undefined && told !== "" ? told : machineName(userInfo().username, hostname());
}

/** The prompt's placeholders: paths, and the hub's machine. */
function promptPlaceholders(workspaceRoot: string): Record<string, string> {
  const paths = documentationPaths();
  return {
    "{{WORKSPACE_TMP}}": workspaceRoot,
    "{{HUB_MACHINE}}": hubMachine(),
    "{{HARNESS_DOCS}}": paths.docs,
    "{{HARNESS_SRC}}": paths.src,
    "{{PI_DOCS}}": paths.piDocs,
  };
}

function fillPlaceholders(text: string, placeholders: Record<string, string>): string {
  return Object.entries(placeholders).reduce((filled, [placeholder, value]) => filled.replaceAll(placeholder, value), text);
}

/**
 * Builds the whole system prompt into pi's options for this run: the preamble
 * (with a foreign customPrompt - SYSTEM.md or an earlier handler - appended
 * after it), <tools>, <rules> and the instruction set's sections.
 */
export function assembleSystemPrompt(
  options: NormalizedBuildSystemPromptOptions,
  run: { activeTools: string[]; workspaceRoot: string; addedTools?: readonly string[]; skills: readonly string[] } & RunTexts,
): { foreignCustomPrompt: boolean } {
  const foreignCustomPrompt = options.customPrompt?.trim() ?? "";
  // pi lists and rules only the declared tools; hidden ones reach the model through codemode.
  const declaredTools = run.activeTools.filter((name) => !options.hiddenTools.includes(name));
  const placeholders = promptPlaceholders(run.workspaceRoot);
  const set = activeInstructions();
  const prompt = promptOf(set);
  const referenced = set.referenced();
  const resolved = (text: string): string => withReferences(text, referenced, (key) => INCLUDED[key]?.(run) ?? true);
  const preamble = resolved(prompt.preamble);

  if (foreignCustomPrompt !== "") {
    options.customPrompt = `${preamble}\n\n${foreignCustomPrompt}`;
  } else {
    options.customPrompt = preamble;
  }

  // pi renders sections in key order: harness's own first, then other extensions' in the order they
  // came, whichever extension loaded first.
  const own: Record<string, string> = {
    tools: renderTools(declaredTools, options.toolSnippets),
    rules: renderRules(set, declaredTools, options.toolGuidelines, resolved, [
      ...prompt.guidelines.map(resolved),
      // a bundled skill's rule while the skill is on
      ...Object.entries(prompt.skillGuidelines).flatMap(([skill, rule]) => (run.skills.includes(skill) ? [resolved(rule)] : [])),
      ...options.promptGuidelines,
    ]),
    ...Object.fromEntries(Object.entries(prompt.sections).map(([name, text]) => [name, fillPlaceholders(resolved(text), placeholders)])),
    // the operator's packages for harness (nix `agentPackages`): named only when there are any
    ...((run.addedTools ?? []).length > 0 ? { operator_tools: `Tools the operator added to your PATH: ${(run.addedTools ?? []).join(", ")}.` } : {}),
  };
  const foreign = Object.entries(options.sections).filter(([name]) => !(name in own));
  for (const name of Object.keys(options.sections)) {
    delete options.sections[name];
  }
  for (const [name, text] of [...Object.entries(own), ...foreign]) {
    options.sections[name] = text;
  }
  return { foreignCustomPrompt: foreignCustomPrompt !== "" };
}

/**
 * What is wrong with the final rendered system prompt, or undefined when it is
 * the harness prompt: it must open with the harness preamble and contain
 * nothing of pi's built-in prompt.
 */
export function systemPromptProblem(systemPrompt: string): string | undefined {
  const marker = PI_PROMPT_MARKERS.find((candidate) => systemPrompt.includes(candidate));
  if (!systemPrompt.startsWith(promptOf(activeInstructions()).preamble)) {
    return "the system prompt does not open with the harness preamble: another extension replaced customPrompt or forced the whole prompt";
  } else if (marker !== undefined) {
    return `pi's built-in system prompt leaked into the harness prompt (found "${marker}")`;
  } else {
    return undefined;
  }
}

