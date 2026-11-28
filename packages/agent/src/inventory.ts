// What a session loaded and where each part comes from (harness_inventory): the library's resources
// (extensions, packages, skills, prompts, themes, context files, the project's SYSTEM.md and
// settings), the MCP servers (the bundle's, the user's and the project's mcp.json), the subagent
// profiles, the commands; and what failed to load. Clients show it when a session opens.

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { Inventory, InventoryKind, InventorySource } from "#protocol/hap.ts";
import type { HarnessController } from "#extension/index.ts";

type SourceInfo = { scope: string; origin: string; source: string } | undefined;

/** The library's source of a resource as harness names it: a package, the user's, the project's, else the bundle's. */
function fromInfo(info: SourceInfo): InventorySource {
  if (info?.origin === "package") {
    return { kind: "package", source: info.source };
  } else if (info?.scope === "user") {
    return { kind: "user" };
  } else if (info?.scope === "project") {
    return { kind: "project" };
  } else {
    return { kind: "harness" }; // the bundle's paths and inline extensions
  }
}

/**
 * An extension as one reads it: its package (under node_modules); harness's own by its name
 * (inline: "harness"); the user's and the project's by their path from their directory
 * (`~/.harness/agent/extensions/`, `.harness/extensions/`), else from the home (`~/…`).
 */
function extensionName(path: string, from: InventorySource, cwd: string): string {
  const home = process.env.HOME ?? "";
  const packaged = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path);
  const roots = [join(getAgentDir(), "extensions"), join(cwd, CONFIG_DIR_NAME, "extensions")];
  const root = roots.find((candidate) => path.startsWith(`${candidate}/`));
  if (path.startsWith("inline:") || path.startsWith("<")) {
    return "harness";
  } else if (packaged !== null) {
    return packaged[1] ?? path;
  } else if (from.kind === "harness") {
    return basename(path);
  } else if (root !== undefined) {
    return path.slice(root.length + 1);
  } else if (home !== "" && path.startsWith(`${home}/`)) {
    return `~${path.slice(home.length)}`;
  } else {
    return path;
  }
}

/** A context file as one reads it: from the project (`AGENTS.md`, `sub/AGENTS.md`), else from the home (`~/…`). */
function contextName(path: string, cwd: string): string {
  const home = process.env.HOME ?? "";
  if (path.startsWith(`${cwd}/`)) {
    return path.slice(cwd.length + 1);
  } else if (home !== "" && path.startsWith(`${home}/`)) {
    return `~${path.slice(home.length)}`;
  } else {
    return path;
  }
}

/** The servers of an mcp.json (none when it is not there; its problem when it does not read). */
function mcpServersOf(path: string, problems: string[]): string[] {
  if (!existsSync(path)) {
    return [];
  } else {
    try {
      const config = JSON.parse(readFileSync(path, "utf8")) as { mcpServers?: Record<string, unknown> };
      return Object.keys(config.mcpServers ?? {});
    } catch (error) {
      problems.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }
}

export function inventory(session: AgentSession, controller: HarnessController): Inventory {
  const loader = session.resourceLoader;
  const cwd = session.sessionManager.getCwd();
  const problems: string[] = [];
  const resources: Inventory["resources"] = [];
  const add = (kind: InventoryKind, name: string, from: InventorySource): void => void resources.push({ kind, name, from });

  {
    const extensions = loader.getExtensions();
    const seen = new Set<string>();
    for (const extension of extensions.extensions.filter((candidate) => candidate.hidden !== true)) {
      const from = fromInfo(extension.sourceInfo);
      const name = extensionName(extension.sourceInfo.path !== "" ? extension.sourceInfo.path : extension.path, from, cwd);
      if (!seen.has(name)) {
        seen.add(name);
        add("extension", name, from);
      } else {
        // harness's inline parts: one row
      }
    }
    problems.push(...extensions.errors.map(({ path, error }) => `${path}: ${error}`));
  }
  {
    const skills = loader.getSkills();
    for (const skill of skills.skills) {
      add("skill", skill.name, fromInfo(skill.sourceInfo));
    }
    problems.push(...skills.diagnostics.filter((diagnostic) => diagnostic.type === "error").map((diagnostic) => `${diagnostic.path ?? "skill"}: ${diagnostic.message}`));
  }
  for (const prompt of loader.getPrompts().prompts) {
    add("prompt", prompt.name, fromInfo(prompt.sourceInfo));
  }
  for (const theme of loader.getThemes().themes) {
    add("theme", theme.name ?? "theme", fromInfo(theme.sourceInfo));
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
  {
    const { profiles, problems: left } = controller.subagentProfiles();
    for (const profile of profiles) {
      add("subagent", profile.name, profile.source === "bundle" ? { kind: "harness" } : { kind: profile.source === "project" ? "project" : "user" });
    }
    problems.push(...left);
  }
  for (const file of loader.getAgentsFiles().agentsFiles) {
    add("context", contextName(file.path, cwd), file.path.startsWith(cwd) ? { kind: "project" } : { kind: "user" });
  }
  {
    const system = loader.getSystemPromptSource();
    if (system !== undefined) {
      add("system", contextName(system.path, cwd), system.path.startsWith(cwd) ? { kind: "project" } : { kind: "user" });
    } else {
      // harness's own system prompt
    }
  }
  {
    const projectSettings = join(cwd, CONFIG_DIR_NAME, "settings.json");
    if (existsSync(projectSettings)) {
      add("settings", contextName(projectSettings, cwd), { kind: "project" });
    } else {
      // no settings of the project's own
    }
  }

  // the packages: those whose resources loaded, once each
  for (const source of new Set(resources.flatMap((resource) => (resource.from.kind === "package" ? [resource.from.source] : [])))) {
    add("package", source, { kind: "package", source });
  }

  const commands: Inventory["commands"] = [
    ...session.extensionRunner.getRegisteredCommands().map((command) => ({ name: command.invocationName, description: command.description ?? "", from: fromInfo(command.sourceInfo) })),
    ...session.promptTemplates.map((template) => ({ name: template.name, description: template.description, from: fromInfo(template.sourceInfo) })),
    ...loader.getSkills().skills.map((skill) => ({ name: `skill:${skill.name}`, description: skill.description, from: fromInfo(skill.sourceInfo) })),
  ];
  return { resources, commands, problems };
}
