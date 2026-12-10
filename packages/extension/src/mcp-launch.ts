// The bundle's MCP servers (deps.ts) for a hub, which does not import the extension (the package
// graph): `node mcp-launch.ts --list` prints their names and descriptions as JSON;
// `node mcp-launch.ts <server>` runs one on this process's stdio — its `${NAME}` environment values
// taken from this process's (HARNESS_CALLER: the caller the hub runs it for) — and ends with it.

import { spawn } from "node:child_process";
import { bundledMcpServers, readManifest } from "./deps.ts";

/** `${NAME}` in a server's environment: this process's value of NAME. */
export function resolveEnv(env: Record<string, string>, from: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/g, (_, name: string) => from[name] ?? "")]));
}

function main(argument: string | undefined): void {
  const bundle = readManifest(process.env);
  const servers = "manifest" in bundle ? bundledMcpServers(bundle.manifest.bin) : {};
  if (argument === "--list") {
    process.stdout.write(`${JSON.stringify(Object.entries(servers).map(([name, config]) => ({ name, description: config.description ?? name })))}\n`);
  } else {
    const config = argument !== undefined ? servers[argument] : undefined;
    if (config === undefined || !("command" in config) || config.command === undefined) {
      process.stderr.write(`no MCP server ${argument ?? "(none named)"} on this machine${"problem" in bundle ? ` (${bundle.problem})` : ""}\n`);
      process.exit(2);
    } else {
      const child = spawn(config.command, config.args ?? [], { env: { ...process.env, ...resolveEnv(config.env ?? {}, process.env) }, stdio: "inherit" });
      process.on("SIGTERM", () => child.kill("SIGTERM"));
      child.on("exit", (code, signal) => process.exit(code ?? (signal !== null ? 1 : 0)));
      child.on("error", (error) => {
        process.stderr.write(`the MCP server ${argument} did not start: ${error.message}\n`);
        process.exit(1);
      });
    }
  }
}

if (import.meta.main) {
  main(process.argv[2]);
}
