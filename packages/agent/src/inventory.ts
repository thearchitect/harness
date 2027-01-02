// What a session loaded and where each part comes from (harness_inventory): the library's resources
// (extensions, packages, skills, prompts, themes, context files, the project's SYSTEM.md and
// settings), the MCP servers (the bundle's, the user's and the project's mcp.json), the commands;
// what failed to load, and the tools whose schemas are invalid (not declared) or outside the portable
// core (declared, told: core/tool-schemas.ts). Clients show it when a session opens.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { CONFIG_DIR_NAME, getAgentDir, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { Inventory, InventoryKind, InventorySource } from "#protocol/hap.ts";
import { byCodePoint } from "#protocol/order.ts";
import type { HarnessController } from "#extension/index.ts";
import { checkToolSchema } from "#extension/core/tool-schemas.ts";
import { mcpServersOf } from "#store/pi-files.ts";
import { extensionName, pathName, sourceName, type NameRoots } from "./names.ts";
import { unreadInstructions } from "./runtime.ts";

type SourceInfo = { scope: string; origin: string; source: string } | undefined;

/** The library's source of a resource as harness names it: a package (its source, and its name to read), the user's, the project's, else the bundle's. */
function fromInfo(info: SourceInfo, roots: NameRoots): InventorySource {
  if (info?.origin === "package") {
    return { kind: "package", source: info.source, name: sourceName(info.source, roots) };
  } else if (info?.scope === "user") {
    return { kind: "user" };
  } else if (info?.scope === "project") {
    return { kind: "project" };
  } else {
    return { kind: "harness" }; // the bundle's paths and inline extensions
  }
}

/** Where a session's names are read from. */
export function nameRoots(session: AgentSession): NameRoots {
  const cwd = session.sessionManager.getCwd();
  return { home: homedir(), cwd, extensions: [join(getAgentDir(), "extensions"), join(cwd, CONFIG_DIR_NAME, "extensions")] };
}

/** A tool as the session registered it. */
export type SessionTool = Pick<ReturnType<AgentSession["getAllTools"]>[number], "name" | "parameters" | "exposure" | "sourceInfo">;

/** A tool whose schema is invalid (it is not declared) or outside the portable core (declared), with where it comes from. */
export type ToolSchemaFinding = { tool: string; source: string; invalid: string[]; outsideCore: string[] };

/**
 * The tools that may be declared to the model (`direct` and `model-only` ones, and any active one)
 * whose schemas the standard finds something in, by name; a tool only codemode reaches is not
 * checked, its schema never sent to a model. Its source: its package, else its extension.
 */
export function toolSchemaFindings(tools: readonly SessionTool[], active: ReadonlySet<string>, roots: NameRoots): ToolSchemaFinding[] {
  return tools
    .filter((tool) => tool.exposure === "direct" || tool.exposure === "model-only" || active.has(tool.name))
    .flatMap((tool): ToolSchemaFinding[] => {
      const { invalid, outsideCore } = checkToolSchema(tool.parameters);
      if (invalid.length === 0 && outsideCore.length === 0) {
        return [];
      } else {
        const from = fromInfo(tool.sourceInfo, roots);
        const source = from.kind === "package" ? from.name : extensionName(tool.sourceInfo.path, from.kind === "harness", roots);
        return [{ tool: tool.name, source, invalid, outsideCore }];
      }
    })
    .sort((a, b) => byCodePoint(a.tool, b.tool));
}

/** A finding's problems, one per line, as the agent's log and (after the tool's name) the session's resources tell them. */
export function toolSchemaProblems(finding: ToolSchemaFinding): { invalid: string[]; outsideCore: string[] } {
  return {
    invalid: finding.invalid.map((problem) => `schema invalid at ${problem}`),
    outsideCore: finding.outsideCore.map((problem) => `outside the portable schema core at ${problem}`),
  };
}

export function inventory(session: AgentSession, controller: HarnessController, findings: readonly ToolSchemaFinding[]): Inventory {
  const loader = session.resourceLoader;
  const roots = nameRoots(session);
  const cwd = roots.cwd;
  const from = (info: SourceInfo): InventorySource => fromInfo(info, roots);
  const problems: string[] = [];
  const resources: Inventory["resources"] = [];
  const add = (kind: InventoryKind, name: string, from: InventorySource): void => void resources.push({ kind, name, from });

  {
    const extensions = loader.getExtensions();
    const seen = new Set<string>();
    for (const extension of extensions.extensions.filter((candidate) => candidate.hidden !== true)) {
      const source = from(extension.sourceInfo);
      const name = extensionName(extension.sourceInfo.path !== "" ? extension.sourceInfo.path : extension.path, source.kind === "harness", roots);
      if (!seen.has(name)) {
        seen.add(name);
        add("extension", name, source);
      } else {
        // harness's inline parts: one row
      }
    }
    problems.push(...extensions.errors.map(({ path, error }) => `${path}: ${error}`));
  }
  {
    const skills = loader.getSkills();
    for (const skill of skills.skills) {
      add("skill", skill.name, from(skill.sourceInfo));
    }
    problems.push(...skills.diagnostics.filter((diagnostic) => diagnostic.type === "error").map((diagnostic) => `${diagnostic.path ?? "skill"}: ${diagnostic.message}`));
  }
  for (const prompt of loader.getPrompts().prompts) {
    add("prompt", prompt.name, from(prompt.sourceInfo));
  }
  for (const theme of loader.getThemes().themes) {
    add("theme", theme.name ?? "theme", from(theme.sourceInfo));
  }
  for (const name of controller.bundledMcpServers()) {
    add("mcp", name, { kind: "harness" });
  }
  for (const name of mcpServersOf(join(getAgentDir(), "mcp.json"), problems)) {
    add("mcp", name, { kind: "user" });
  }
  for (const name of mcpServersOf(join(cwd, CONFIG_DIR_NAME, "mcp.json"), problems)) {
    add("mcp", name, { kind: "project" });
  }
  // an instruction file that is there but was not read: a problem, the session's to tell
  problems.push(...unreadInstructions());
  for (const file of loader.getAgentsFiles().agentsFiles) {
    add("context", pathName(file.path, roots), file.path.startsWith(cwd) ? { kind: "project" } : { kind: "user" });
  }
  {
    const system = loader.getSystemPromptSource();
    if (system !== undefined) {
      add("system", pathName(system.path, roots), system.path.startsWith(cwd) ? { kind: "project" } : { kind: "user" });
    } else {
      // harness's own system prompt
    }
  }
  {
    const projectSettings = join(cwd, CONFIG_DIR_NAME, "settings.json");
    if (existsSync(projectSettings)) {
      add("settings", pathName(projectSettings, roots), { kind: "project" });
    } else {
      // no settings of the project's own
    }
  }

  // the packages: those whose resources loaded, once each
  for (const source of new Set(resources.flatMap((resource) => (resource.from.kind === "package" ? [resource.from.source] : [])))) {
    add("package", sourceName(source, roots), { kind: "package", source, name: sourceName(source, roots) });
  }

  const commands: Inventory["commands"] = [
    ...session.extensionRunner.getRegisteredCommands().map((command) => ({ name: command.invocationName, description: command.description ?? "", from: from(command.sourceInfo) })),
    ...session.promptTemplates.map((template) => ({ name: template.name, description: template.description, from: from(template.sourceInfo) })),
    ...loader.getSkills().skills.map((skill) => ({ name: `skill:${skill.name}`, description: skill.description, from: from(skill.sourceInfo) })),
  ];
  const warnings: string[] = [];
  for (const finding of findings) {
    const tool = `tool ${finding.tool} (${finding.source})`;
    const { invalid, outsideCore } = toolSchemaProblems(finding);
    problems.push(...invalid.map((problem) => `${tool}: ${problem}`));
    warnings.push(...outsideCore.map((problem) => `${tool}: ${problem}`));
  }
  return { resources, commands, problems, warnings };
}
