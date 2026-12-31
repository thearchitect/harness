// `harness secret` — the one way to the user's store of secrets (store/secrets.ts; protocol/secrets.ts
// for its sections), wherever the hub's configuration puts it:
//   harness secret set <ref> <VARIABLE> --stdin   a value from stdin, never an argument
//   harness secret run [--no-mask] <ref>... - <command>   the command with their variables (its output masked, or as it is)
//   harness secret get <ref>:<VARIABLE>           the value on stdout, for pi's `!cmd` in mcp.json
//   harness secret list                           references and variables' names, never a value
//   harness secret reencrypt                      every file encrypted again for every recipient (a new machine's key)
// The store's root: HARNESS_SECRETS_ROOT (the hub gives it to its agents), else the running hub's,
// else the configuration's (~/.harness/hub/config.json), else ~/.harness.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { heldHubSecretsRoot } from "#hub/config.ts";
import { socketAlive, socketPath } from "#hub/endpoints/unix.ts";
import { rootPath, SecretsStore } from "#store/secrets.ts";
import { layoutOf } from "#protocol/layout.ts";
import { SECRETS_ROOT_ENV, secretRefProblem } from "#protocol/secrets.ts";
import { mcpServersOf } from "#store/pi-files.ts";
import { localHub, readStdin } from "./admin.ts";

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

const USAGE = "harness secret set <ref> <VARIABLE> --stdin | run [--no-mask] <ref>... - <command> | get <ref>:<VARIABLE> | list | reencrypt";

function usage(): never {
  throw new Error(`usage: ${USAGE}`);
}

/** The store's root this command works on: the environment's, the running hub's, the configuration's, the home. */
export async function commandSecretsRoot(home: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const given = env[SECRETS_ROOT_ENV];
  if (given !== undefined && given !== "") {
    return given;
  } else if (await socketAlive(socketPath(home))) {
    const hub = await localHub(home);
    try {
      const { secrets } = await hub.request("hub_status", {});
      return secrets !== undefined ? rootPath(secrets.root) : heldHubSecretsRoot(home);
    } finally {
      hub.close();
    }
  } else {
    return heldHubSecretsRoot(home);
  }
}

/** The running hub told to look at the store again (its key, the proxy's secret); none running: it does at its start. */
export async function tellHub(home: string): Promise<void> {
  if (await socketAlive(socketPath(home))) {
    const hub = await localHub(home);
    try {
      await hub.request("secrets_check", {});
    } catch (error) {
      print(`the running hub takes it at its next start (${error instanceof Error ? error.message : String(error)})`);
    } finally {
      hub.close();
    }
  } else {
    // no hub runs: it reads the store at its start
  }
}

/**
 * The store made ready (`harness __apps`' last step, as the hub does at its start): a line of its
 * state; a store that cannot be made is the command's failure, never the apps'.
 */
export async function secretsStep(home: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const store = new SecretsStore({ root: await commandSecretsRoot(home, env), env });
  const { added, ...status } = store.initialize();
  switch (status.state) {
    case "ready":
      print(`secrets: ${status.root}${added !== undefined ? ", this machine's key added" : ""}`);
      break;
    case "no-key":
      print(`secrets: ${status.root}, no key: ${status.reason ?? ""}`);
      break;
    case "failed":
      process.stderr.write(`harness: secrets: ${status.root}: ${status.reason ?? "failed"}\n`);
      process.exitCode = 1;
      break;
    default:
      throw new Error(`unknown state: ${JSON.stringify(status.state satisfies never)}`);
  }
}

/** `stdin`: the whole of what comes on stdin (a test gives its own); `env`: the user's environment cage runs in. */
export async function secretCommand(home: string, args: string[], options: { stdin?: () => Promise<string>; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  const env = options.env ?? process.env;
  const [verb, ...rest] = args;
  const store = new SecretsStore({ root: await commandSecretsRoot(home, env), env });
  switch (verb) {
    case "set": {
      const [ref, variable, flag, ...extra] = rest;
      if (ref === undefined || variable === undefined || flag !== "--stdin" || extra.length > 0) {
        // a value is never an argument: the process list and the shell's history keep those
        throw new Error(`usage: printf '%s' "$VALUE" | harness secret set <ref> <VARIABLE> --stdin`);
      } else {
        const problems: string[] = [];
        const servers = mcpServersOf(join(layoutOf(home).agent, "mcp.json"), problems);
        const problem = secretRefProblem(ref, variable, servers);
        const value = (await (options.stdin ?? readStdin)()).replace(/\r?\n$/, "");
        if (problem !== undefined) {
          throw new Error(problem);
        } else if (value === "") {
          throw new Error("no value on stdin");
        } else {
          // harness's own too: the operator's command writes them (harness telegram login, the proxy)
          store.keep(ref, variable, value, { mcpServers: servers, harnessOwn: true });
          print(`kept ${ref}:${variable} in ${store.root}; commit its .cage/cage.yaml and .cage/store to carry it to your other machines`);
          await tellHub(home);
        }
      }
      break;
    }
    case "run": {
      // --no-mask: the command's output as it is (a stream another program reads: an MCP server's)
      const noMask = rest[0] === "--no-mask";
      const args = noMask ? rest.slice(1) : rest;
      const dash = args.indexOf("-");
      const refs = dash === -1 ? [] : args.slice(0, dash);
      const command = dash === -1 ? [] : args.slice(dash + 1);
      if (refs.length === 0 || command.length === 0) {
        usage();
      } else {
        const [cage, ...cageArgs] = store.runArgs(refs, command, { mask: !noMask });
        const child = spawn(cage ?? "cage", cageArgs, { stdio: "inherit", env });
        // the command ends with this one: stopped as it is (a server its client closes)
        for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
          process.on(signal, () => child.kill(signal));
        }
        process.exitCode = await new Promise<number>((resolve, reject) => {
          child.on("error", reject);
          child.on("exit", (code, signal) => resolve(code ?? (signal !== null ? 128 : 1)));
        });
      }
      break;
    }
    case "get": {
      const [reference, ...extra] = rest;
      const at = reference?.lastIndexOf(":") ?? -1;
      if (reference === undefined || extra.length > 0 || at <= 0) {
        usage();
      } else {
        const ref = reference.slice(0, at);
        const variable = reference.slice(at + 1);
        const value = store.get(ref, variable);
        if (value === undefined) {
          throw new Error(`no ${variable} in ${ref}`);
        } else {
          process.stdout.write(value);
        }
      }
      break;
    }
    case "list": {
      if (rest.length > 0) {
        usage();
      } else {
        const files = store.list();
        for (const file of files) {
          print("unreadable" in file ? `${file.ref}\tnot readable on this machine` : `${file.ref}\t${file.variables.join(" ")}`);
        }
        print(files.length === 0 ? `no secrets in ${store.root}` : `${files.length} ${files.length === 1 ? "file" : "files"} in ${store.root}`);
      }
      break;
    }
    case "reencrypt": {
      if (rest.length > 0) {
        usage();
      } else {
        const state = store.initialize();
        if (state.state !== "ready") {
          throw new Error(`the store at ${state.root} has no key of this machine: ${state.reason ?? state.state}`);
        } else {
          const done = store.reencrypt();
          print(`${done.encrypted} ${done.encrypted === 1 ? "file" : "files"} encrypted for ${done.recipients} ${done.recipients === 1 ? "key" : "keys"}; commit .cage/cage.yaml and .cage/store`);
          for (const ref of done.unreadable) {
            print(`${ref}: not readable on this machine; run harness secret reencrypt on a machine that reads it`);
          }
          await tellHub(home);
        }
      }
      break;
    }
    default:
      usage();
  }
}
