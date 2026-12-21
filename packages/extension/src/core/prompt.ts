/**
 * harness - the system prompt.
 *
 * The harness owns the whole system prompt. Setting
 * systemPromptOptions.customPrompt (the documented SYSTEM.md mechanism) makes
 * pi drop its built-in preamble, <tools>, <rules> and <docs>;
 * assembleSystemPrompt renders their replacements from prompt.yaml and from
 * the same options pi would use. pi still renders <addendum>
 * (APPEND_SYSTEM.md), <project_context>, <skills> and <cwd>, and other
 * extensions keep contributing their own sections. A declared tool's rules in
 * <rules> are its own promptGuidelines unless prompt.yaml `tool_guidelines`
 * replaces them.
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
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_ROOT, appPath } from "#protocol/app-root.ts";
import YAML from "yaml";

/** prompt.yaml `sections`, rendered as <name> blocks in this order after <tools> and <rules>. */
const SECTION_NAMES = ["ground_rules", "mode_policies", "engineering_principles", "code_exploration", "harness_docs"] as const;

/** The sources' root: the checkout, or share/harness/src of the bundle. */
export const HARNESS_SRC = APP_ROOT;

/** Where the prompt's documentation paths point: harness's documents, its sources, pi's documents of this bundle. */
export function documentationPaths(): { docs: string; src: string; piDocs: string } {
  const bundled = join(HARNESS_SRC, "pi", "coding-agent", "docs");
  return { docs: join(HARNESS_SRC, "docs"), src: HARNESS_SRC, piDocs: existsSync(bundled) ? bundled : getDocsPath() };
}
type SectionName = (typeof SECTION_NAMES)[number];

type PromptConfig = {
  preamble: string;
  sections: Record<SectionName, string>;
  /** Per tool name: the rule that replaces the tool's own promptGuidelines. */
  toolGuidelines: Record<string, string>;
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

/**
 * Reads prompt.yaml next to this file and checks its shape: every expected
 * key present and non-empty. A malformed file fails extension load loudly
 * rather than producing a prompt with silently missing parts.
 */
function loadPromptConfig(): PromptConfig {
  const parseYaml = YAML.parse;
  const fail = (what: string): never => {
    throw new Error(`harness: prompt.yaml: ${what}`);
  };
  /** A non-empty string, trimmed. */
  const text = (value: unknown, key: string): string => {
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    } else {
      return fail(`${key} must be a non-empty string`);
    }
  };
  /** A mapping of non-empty strings, in file order. */
  const textMap = (value: unknown, key: string): Record<string, string> => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return fail(`${key} must be a mapping`);
    } else {
      return Object.fromEntries(
        Object.entries(value).map(([name, entry]) => [name, text(entry, `${key}.${name}`)]),
      );
    }
  };

  const raw: unknown = parseYaml(
    readFileSync(appPath("packages", "extension", "src", "core", "prompt.yaml"), "utf8"),
  );
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return fail("top level must be a mapping");
  } else {
    const top = raw as Record<string, unknown>;
    const sections = textMap(top.sections, "sections");
    const guidelines = textMap(top.guidelines, "guidelines");
    return {
      preamble: text(top.preamble, "preamble"),
      sections: Object.fromEntries(
        SECTION_NAMES.map((name) => [name, text(sections[name], `sections.${name}`)]),
      ) as Record<SectionName, string>,
      toolGuidelines: textMap(top.tool_guidelines, "tool_guidelines"),
      guidelines: Object.values(guidelines),
      skillGuidelines: textMap(top.skill_guidelines, "skill_guidelines"),
    };
  }
}

const PROMPT = loadPromptConfig();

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
 * Bullets in order, each once: the declared tools' guidelines (prompt.yaml's
 * replacement where it has one), then the given ones.
 */
function renderRules(
  declaredTools: string[],
  toolGuidelines: Record<string, string[]>,
  guidelines: string[],
): string {
  const toolRules = declaredTools.flatMap((name) => {
    const replacement = PROMPT.toolGuidelines[name];
    if (replacement !== undefined) {
      return [replacement];
    } else {
      return toolGuidelines[name] ?? [];
    }
  });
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

/** The prompt's placeholders: paths. */
function promptPlaceholders(workspaceRoot: string): Record<string, string> {
  const paths = documentationPaths();
  return {
    "{{WORKSPACE_TMP}}": workspaceRoot,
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
 * after it), <tools>, <rules> and the prompt.yaml sections.
 */
export function assembleSystemPrompt(
  options: NormalizedBuildSystemPromptOptions,
  run: { activeTools: string[]; workspaceRoot: string; addedTools?: readonly string[]; skills: readonly string[] },
): { foreignCustomPrompt: boolean } {
  const foreignCustomPrompt = options.customPrompt?.trim() ?? "";
  // pi lists and rules only the declared tools; hidden ones reach the model through codemode.
  const declaredTools = run.activeTools.filter((name) => !options.hiddenTools.includes(name));
  const placeholders = promptPlaceholders(run.workspaceRoot);

  if (foreignCustomPrompt !== "") {
    options.customPrompt = `${PROMPT.preamble}\n\n${foreignCustomPrompt}`;
  } else {
    options.customPrompt = PROMPT.preamble;
  }

  // pi renders sections in key order: harness's own first, then other extensions' in the order they
  // came, whichever extension loaded first.
  const own: Record<string, string> = {
    tools: renderTools(declaredTools, options.toolSnippets),
    rules: renderRules(declaredTools, options.toolGuidelines, [
      ...PROMPT.guidelines,
      // a bundled skill's rule while the skill is on
      ...Object.entries(PROMPT.skillGuidelines).flatMap(([skill, rule]) => (run.skills.includes(skill) ? [rule] : [])),
      ...options.promptGuidelines,
    ]),
    ...Object.fromEntries(SECTION_NAMES.map((name) => [name, fillPlaceholders(PROMPT.sections[name], placeholders)])),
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
  if (!systemPrompt.startsWith(PROMPT.preamble)) {
    return "the system prompt does not open with the harness preamble: another extension replaced customPrompt or forced the whole prompt";
  } else if (marker !== undefined) {
    return `pi's built-in system prompt leaked into the harness prompt (found "${marker}")`;
  } else {
    return undefined;
  }
}

