// `/packages`: the pi packages of the hub's agents (npm:…, git:…, a path), kept by the library's
// package manager in the agent settings — the user's (`~/.harness/agent/settings.json`) or the
// project's (`<project>/.harness/settings.json`) — and installed on the hub, where the agents run.
// Its windows are the session's dialogs; what an install does goes to the session's status. After a
// change the session may reload at once; new sessions take the packages as they start.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { piSettings } from "#store/pi-files.ts";
import { DefaultPackageManager, type SettingsManager, type ExtensionAPI, type ExtensionCommandContext, type ProgressEvent } from "@earendil-works/pi-coding-agent";

const ADD = "+ add...";
const UPDATE_ALL = "update all";
const STATUS = "packages";

/**
 * A package as the settings name it (`source`, a path relative to its settings' directory) and as
 * the manager takes it back (`input`: a path resolved, else the source itself).
 */
type Configured = { source: string; input: string; scope: "user" | "project"; version: string | undefined };

type Packages = { manager: DefaultPackageManager; settings: SettingsManager };

function packagesOf(ctx: ExtensionCommandContext, agentDir: string): Packages {
  // every project is trusted: its packages count
  const settings = piSettings(ctx.cwd, agentDir);
  const manager = new DefaultPackageManager({ cwd: ctx.cwd, agentDir, settingsManager: settings, commandOutput: "capture" });
  manager.setProgressCallback((event: ProgressEvent) => ctx.ui.setStatus(STATUS, progressLine(event)));
  return { manager, settings };
}

function progressLine(event: ProgressEvent): string | undefined {
  switch (event.type) {
    case "start":
    case "progress":
      return `${event.action} ${event.source}${event.message !== undefined ? `: ${event.message}` : ""}`;
    case "complete":
    case "result":
    case "error":
      return undefined; // its outcome is the dialog's
    default:
      throw new Error(`unknown progress: ${String(event.type satisfies never)}`);
  }
}

function configured(manager: DefaultPackageManager): Configured[] {
  return manager.listConfiguredPackages().map((entry) => {
    const manifest = entry.installedPath !== undefined ? join(entry.installedPath, "package.json") : undefined;
    const version = manifest !== undefined && existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")) as { version?: string }).version : undefined;
    const local = !/^(npm|git|https?|ssh):/.test(entry.source);
    return { source: entry.source, input: local && entry.installedPath !== undefined ? entry.installedPath : entry.source, scope: entry.scope, version };
  });
}

function rowOf(entry: Configured): string {
  return `${entry.source} · ${entry.scope}${entry.version !== undefined ? ` · ${entry.version}` : " · not installed"}`;
}

/** Runs one change and writes the settings, its failure told; true when it was made. */
async function change(ctx: ExtensionCommandContext, settings: SettingsManager, what: string, run: () => Promise<boolean | void>): Promise<boolean> {
  try {
    const made = (await run()) !== false;
    await settings.flush();
    ctx.ui.notify(`${what}: ${made ? "done" : "nothing to change"}`, made ? "info" : "warning");
    return made;
  } catch (error) {
    ctx.ui.notify(`${what}: ${error instanceof Error ? error.message : String(error)}`, "error");
    return false;
  } finally {
    ctx.ui.setStatus(STATUS, undefined);
  }
}

async function chooseChange(ctx: ExtensionCommandContext, { manager, settings }: Packages): Promise<boolean> {
  const list = configured(manager);
  const rows = [...list.map(rowOf), ADD, ...(list.length > 0 ? [UPDATE_ALL] : [])];
  const chosen = await ctx.ui.select("Packages", rows);
  if (chosen === undefined) {
    return false;
  } else if (chosen === ADD) {
    const source = (await ctx.ui.input("A package: npm:<name>, git:<url> or a path", "npm:..."))?.trim();
    if (source === undefined || source === "") {
      return false;
    } else {
      const scope = await ctx.ui.select(`${source}: for whom`, ["the user (every project)", "this project"]);
      if (scope === undefined) {
        return false;
      } else {
        return await change(ctx, settings, `install ${source}`, () => manager.installAndPersist(source, { local: scope === "this project" }));
      }
    }
  } else if (chosen === UPDATE_ALL) {
    return await change(ctx, settings, "update", () => manager.update());
  } else {
    const entry = list[rows.indexOf(chosen)];
    if (entry === undefined) {
      return false; // not a row of the list
    } else {
      const action = await ctx.ui.select(rowOf(entry), ["update", "remove"]);
      if (action === "update") {
        return await change(ctx, settings, `update ${entry.source}`, () => manager.update(entry.input));
      } else if (action === "remove") {
        return await change(ctx, settings, `remove ${entry.source}`, () => manager.removeAndPersist(entry.input, { local: entry.scope === "project" }));
      } else {
        return false; // closed
      }
    }
  }
}

export function registerPackages(pi: ExtensionAPI, agentDir: string): void {
  pi.registerCommand("packages", {
    description: "pi packages of this hub's agents: list, add, update, remove",
    handler: async (_args, ctx) => {
      const changed = await chooseChange(ctx, packagesOf(ctx, agentDir));
      if (changed && (await ctx.ui.confirm("Packages changed", "Reload this session now? New sessions take them as they start."))) {
        await ctx.reload();
      } else {
        // nothing changed, or the session goes on as it is
      }
    },
  });
}
