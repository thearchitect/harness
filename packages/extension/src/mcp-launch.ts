// The MCP servers this machine's windows may lend (machine-servers.ts: the bundle's, deps.ts, and
// the user's mcp.json's) for a hub, which does not import the extension (the package graph): `node
// mcp-launch.ts --list` prints them as JSON (HubStatus.mcpServers: name, description, whether each
// can be lent); `node mcp-launch.ts <server>` runs one that can on this process's stdio — its
// environment's values resolved as pi resolves them, from this process's (HARNESS_CALLER: the
// caller the hub runs it for) — and ends with it. One that goes out for the model (THROUGH_GATE_ENV)
// gets the hub's gateway as its proxy; no other sees it.

import { spawn } from "node:child_process";
import { layoutOf } from "#protocol/layout.ts";
import { gateEnvironment, PROVIDER_GATE_ENV, THROUGH_GATE_ENV } from "#protocol/provider-gate.ts";
import { bundledMcpServers, hereOf } from "./deps.ts";
import { readManifest } from "#protocol/manifest.ts";
import { launchOf, listing, machineServers } from "./machine-servers.ts";

function main(argument: string | undefined): void {
  const gate = process.env[PROVIDER_GATE_ENV];
  delete process.env[PROVIDER_GATE_ENV];
  const bundle = readManifest(process.env);
  const home = process.env.HARNESS_HOME;
  if (home === undefined || home === "") {
    process.stderr.write("mcp-launch: HARNESS_HOME names no hub's home\n");
    process.exit(2);
  } else {
    const servers = machineServers("manifest" in bundle ? bundledMcpServers(bundle.manifest, hereOf(process.env)) : {}, layoutOf(home).agent);
    if (argument === "--list") {
      process.stdout.write(`${JSON.stringify(listing(servers))}\n`);
    } else {
      const server = servers.find((candidate) => candidate.name === argument);
      const env = Object.fromEntries(Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined));
      let launch: ReturnType<typeof launchOf>;
      try {
        launch = server !== undefined && server.lend === "yes" ? launchOf(server.name, server.config, env) : undefined;
      } catch (error) {
        process.stderr.write(`the MCP server ${argument ?? ""} did not start: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exit(1);
      }
      if (server === undefined || launch === undefined) {
        process.stderr.write(`no MCP server ${argument ?? "(none named)"} this machine lends${"problem" in bundle ? ` (${bundle.problem})` : ""}\n`);
        process.exit(2);
      } else {
        const through = gate !== undefined && "env" in server.config && server.config.env?.[THROUGH_GATE_ENV] !== undefined ? gateEnvironment(gate) : {};
        const child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: { ...process.env, ...launch.env, ...through }, stdio: "inherit" });
        process.on("SIGTERM", () => child.kill("SIGTERM"));
        child.on("exit", (code, signal) => process.exit(code ?? (signal !== null ? 1 : 0)));
        child.on("error", (error) => {
          process.stderr.write(`the MCP server ${server.name} did not start: ${error.message}\n`);
          process.exit(1);
        });
      }
    }
  }
}

main(process.argv[2]);
