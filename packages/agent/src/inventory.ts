// What a session loaded and where each part comes from (harness_inventory): the library's resources
// (extensions, packages, skills, prompts, themes, context files, the project's SYSTEM.md and
// settings), the MCP servers (the bundle's, the user's and the project's mcp.json), the subagent
// profiles, the commands; and what failed to load. Clients show it when a session opens.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { CONFIG_DIR_NAME, getAgentDir, type AgentSession } from "@earendil-works/pi-coding-agent";
import type { Inventory, InventoryKind, InventorySource } from "#protocol/hap.ts";
import type { HarnessController } from "#extension/index.ts";
import { extensionName, pathName, sourceName, type NameRoots } from "./names.ts";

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
  const roots: NameRoots = { home: homedir(), cwd, extensions: [join(getAgentDir(), "extensions"), join(cwd, CONFIG_DIR_NAME, "extensions")] };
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
  {
    const { profiles, problems: left } = controller.subagentProfiles();
    for (const profile of profiles) {
      add("subagent", profile.name, profile.source === "bundle" ? { kind: "harness" } : { kind: profile.source === "project" ? "project" : "user" });
    }
    problems.push(...left);
  }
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
  return { resources, commands, problems };
}
