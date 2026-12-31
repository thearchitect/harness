// `harness telegram login [--machine <machine>]` — a machine's Telegram session for the agents'
// telegram-mcp (docs/operations/install.md, "Telegram"): Telethon's login (telegram-login.py, run
// with telegram-mcp's own Python, the bundle's `bin.telegram-python`) straight into the store of
// secrets, `harness:telegram.<machine>.env`; the session string goes from the script's stdout to the
// store and nowhere else. The application's keys come from `harness:telegram-app.env`. The machine:
// this one (the hub's, for an agent's command), or another of the same store (`--machine`), whose
// hub reads the session once the store reaches it through git.

import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { SecretsStore } from "#store/secrets.ts";
import { appPath } from "#protocol/app-root.ts";
import { HARNESS_SECRETS, harnessSecretRef, secretRefProblem } from "#protocol/secrets.ts";
import { telegramDevice } from "#protocol/telegram.ts";
import { readManifest } from "#extension/manifest.ts";
import { commandSecretsRoot, tellHub } from "./secret.ts";

const USAGE = "harness telegram login [--machine <machine>]";

/** The login's script: a file of the app, beside this module in the sources and in the bundle. */
const LOGIN_SCRIPT = appPath("packages", "cli", "src", "telegram-login.py");

/**
 * `machine`: this machine's identity where the environment names none (HARNESS_MACHINE: the hub's,
 * for its agents' commands); `env`: the user's environment the store and the login run in.
 */
export async function telegramCommand(home: string, args: string[], options: { machine: () => string; env?: NodeJS.ProcessEnv }): Promise<void> {
  const env = options.env ?? process.env;
  const [verb, ...rest] = args;
  switch (verb) {
    case "login":
      await login(home, rest, env, options.machine);
      break;
    default:
      throw new Error(`usage: ${USAGE}`);
  }
}

async function login(home: string, args: string[], env: NodeJS.ProcessEnv, thisMachine: () => string): Promise<void> {
  const { values } = parseArgs({ args, options: { machine: { type: "string" } }, strict: true, allowPositionals: false });
  const told = env.HARNESS_MACHINE;
  const machine = values.machine ?? (told !== undefined && told !== "" ? told : thisMachine());
  const ref = harnessSecretRef(HARNESS_SECRETS.telegram, machine);
  const app = harnessSecretRef(HARNESS_SECRETS.telegramApp);
  const problem = secretRefProblem(ref, "TELEGRAM_SESSION_STRING", []);
  const bundle = readManifest(env);
  const python = "manifest" in bundle ? bundle.manifest.bin["telegram-python"] : undefined;

  if (problem !== undefined) {
    throw new Error(`--machine ${machine}: ${problem}`);
  } else if (!("manifest" in bundle) || python === undefined) {
    throw new Error(`Telegram's login runs with the bundle's telegram-mcp: ${"problem" in bundle ? bundle.problem : "this bundle has none"}`);
  } else {
    const store = new SecretsStore({ root: await commandSecretsRoot(home, env), env });
    const state = store.initialize();
    const appFile = state.state === "ready" ? store.list().find((file) => file.ref === app) : undefined;
    if (state.state !== "ready") {
      throw new Error(`the store of secrets at ${state.root} is not ready: ${state.reason ?? state.state} (harness doctor says more)`);
    } else if (appFile === undefined) {
      throw new Error(
        [
          `no Telegram application's keys in ${app}: make an application at https://my.telegram.org (API development tools), then keep its keys:`,
          `  printf '%s' "$API_ID" | harness secret set ${app} TELEGRAM_API_ID --stdin`,
          `  printf '%s' "$API_HASH" | harness secret set ${app} TELEGRAM_API_HASH --stdin`,
        ].join("\n"),
      );
    } else if ("unreadable" in appFile) {
      throw new Error(`${app} is not readable on this machine: run harness secret reencrypt on a machine that reads it, and bring the change here through git`);
    } else {
      const apiId = store.get(app, "TELEGRAM_API_ID");
      const apiHash = store.get(app, "TELEGRAM_API_HASH");
      if (apiId === undefined || apiHash === undefined) {
        throw new Error(`${app} holds ${appFile.variables.join(", ") || "nothing"}: it needs TELEGRAM_API_ID and TELEGRAM_API_HASH (harness secret set ${app} <VARIABLE> --stdin)`);
      } else {
        const session = await runLogin(python, { ...env, TELEGRAM_API_ID: apiId, TELEGRAM_API_HASH: apiHash, ...telegramDevice(machine, bundle.manifest.versions["telegram-mcp"] ?? "") });
        if (session === undefined) {
          process.exitCode = 1;
          process.stderr.write("no session: nothing stored\n");
        } else {
          store.set(ref, "TELEGRAM_SESSION_STRING", session);
          process.stdout.write(`kept the Telegram session of ${machine} in ${ref} (${store.root}); commit its .cage/cage.yaml and .cage/store to carry it to that machine\n`);
          await tellHub(home);
        }
      }
    }
  }
}

/** The login's session string, or none when it did not end in one: the terminal (or a task) talks with the script, its stdout is ours alone. */
async function runLogin(python: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const child = spawn(python, [LOGIN_SCRIPT], { env, stdio: ["inherit", "pipe", "inherit"] });
  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  const code = await new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (exit, signal) => resolve(exit ?? (signal !== null ? 128 : 1)));
  });
  const session = Buffer.concat(chunks).toString("utf8").trim();
  if (code === 0 && session !== "") {
    return session;
  } else {
    return undefined;
  }
}
