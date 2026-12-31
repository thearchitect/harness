// harness's store of secrets (docs/operations/install.md, "Secrets"): one cage per user, shared by
// his machines through his git, at the root the hub's configuration names (`secrets.root`, by default
// ~/.harness). Its files are kept by purpose, a section each — `harness:` harness's own (the contract
// below, written only by harness's commands), `mcp:` a server's of the global mcp.json, `user:` the
// operator's own for work beyond one project. A project's secret is never here: it goes to the
// project's own cage. This module is the rule of the references; the store itself is store/secrets.ts.

/** The store's root as the hub gives it to its children (its agents, pi's `!cmd`): `harness secret` finds it there first. */
export const SECRETS_ROOT_ENV = "HARNESS_SECRETS_ROOT";

/** The sections, each a directory of cage.yaml's `dirs` and an env of the same name. */
export const SECRET_SECTIONS = ["harness", "mcp", "user"] as const;

export type SecretSection = (typeof SECRET_SECTIONS)[number];

/** A secret harness keeps for itself: its file's name, its variables, what it is for, and whether each machine has its own. */
export type HarnessSecret = { name: string; variables: readonly string[]; purpose: string; machine: boolean };

/** Every secret of the `harness:` section: nothing beyond these is written there. */
export const HARNESS_SECRETS = {
  proxy: { name: "proxy", variables: ["HARNESS_PROVIDER_PROXY"], purpose: "the providers' proxy's address, its credentials inside", machine: false },
  telegramApp: { name: "telegram-app", variables: ["TELEGRAM_API_ID", "TELEGRAM_API_HASH"], purpose: "the Telegram application's keys", machine: false },
  telegram: { name: "telegram", variables: ["TELEGRAM_SESSION_STRING"], purpose: "a machine's Telegram session", machine: true },
} as const satisfies Record<string, HarnessSecret>;

/** The reference of a secret of harness's own: `harness:<name>.env`, or `harness:<name>.<machine>.env` for one a machine has its own of. */
export function harnessSecretRef(secret: HarnessSecret, machine?: string): string {
  if (secret.machine && machine === undefined) {
    throw new Error(`harness:${secret.name}: each machine has its own; name the machine`);
  } else if (secret.machine) {
    return `harness:${secret.name}.${machine}.env`;
  } else {
    return `harness:${secret.name}.env`;
  }
}

/** Where the store keeps a file's ciphertext, from its root: `.cage/store/files/<section>/<file>.cage` (committed). */
export function storedSecretFile(section: SecretSection, file: string): string {
  return `.cage/store/files/${section}/${file}.cage`;
}

/** A reference as harness's store reads it: its section, and the file's name in it (`<name>.env`). */
export type SecretRef = { section: SecretSection; file: string; name: string };

/** A reference of the store (`<section>:<name>.env`), or why it is none. */
export function parseSecretRef(ref: string): SecretRef | { problem: string } {
  const match = /^([a-z]+):([A-Za-z0-9][A-Za-z0-9._@-]*)\.env$/.exec(ref);
  const section = match?.[1];
  if (match === null || section === undefined || !(SECRET_SECTIONS as readonly string[]).includes(section)) {
    return { problem: `${ref}: harness's store keeps .env files of harness:, mcp: and user: (harness:<name>.env, mcp:<server>.env, user:<name>.env); a project's secret goes to the project's cage` };
  } else {
    const name = match[2] ?? "";
    return { section: section as SecretSection, name, file: `${name}.env` };
  }
}

/**
 * cage's command line that runs `command` with the references' variables from the store at `root`
 * (its output masked, unless `mask` is false): `harness secret run`'s, and an MCP server's that cage
 * starts itself (packages/extension/src/deps.ts, Telegram's).
 */
export function cageRunCommand(cage: string, root: string, refs: string[], command: string[], options: { mask: boolean }): string[] {
  for (const ref of refs) {
    const parsed = parseSecretRef(ref);
    if ("problem" in parsed) {
      throw new Error(parsed.problem);
    } else {
      // a reference of the store
    }
  }
  return [cage, "-wd", root, "run", ...(options.mask ? [] : ["-no-mask"]), ...refs, "-", ...command];
}

/** The secret of harness's own a file name is, with the machine it is of: none when the contract has no such file. */
export function harnessSecretOf(name: string): { secret: HarnessSecret; machine?: string } | undefined {
  const secrets: readonly HarnessSecret[] = Object.values(HARNESS_SECRETS);
  const plain = secrets.find((secret) => !secret.machine && secret.name === name);
  if (plain !== undefined) {
    return { secret: plain };
  } else {
    const tied = secrets.find((secret) => secret.machine && name.startsWith(`${secret.name}.`) && name.length > secret.name.length + 1);
    return tied !== undefined ? { secret: tied, machine: name.slice(tied.name.length + 1) } : undefined;
  }
}

/** The declared references of `harness:`, as a refusal names them. */
function declaredRefs(): string {
  return Object.values(HARNESS_SECRETS as Record<string, HarnessSecret>)
    .map((secret) => (secret.machine ? `harness:${secret.name}.<machine>.env` : `harness:${secret.name}.env`))
    .join(", ");
}

/**
 * Why a variable may not be written to a reference (none: it may): the boundary of the store's
 * sections — `harness:` only its contract, `mcp:` only a server of the global mcp.json
 * (`mcpServers`), `user:` any name; a variable's name as a shell names one.
 */
export function secretRefProblem(ref: string, variable: string, mcpServers: readonly string[]): string | undefined {
  const parsed = parseSecretRef(ref);
  if ("problem" in parsed) {
    return parsed.problem;
  } else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) {
    return `${variable}: not a variable's name (letters, digits and _, not starting with a digit)`;
  } else {
    switch (parsed.section) {
      case "harness": {
        const own = harnessSecretOf(parsed.name);
        if (own === undefined) {
          return `${ref}: not a secret of harness's own (${declaredRefs()}); the operator's own secret goes to user:<name>.env`;
        } else if (!own.secret.variables.includes(variable)) {
          return `${ref} holds ${own.secret.variables.join(", ")}, not ${variable}`;
        } else {
          return undefined;
        }
      }
      case "mcp":
        return mcpServers.includes(parsed.name)
          ? undefined
          : `${ref}: no server ${parsed.name} in ~/.harness/agent/mcp.json; a secret of a project's server goes to the project's cage`;
      case "user":
        return undefined;
      default:
        throw new Error(`unknown section: ${JSON.stringify(parsed.section satisfies never)}`);
    }
  }
}

/** The store as its hub tells it: its root (`~/…`), and whether it has this machine's key (`no-key`, `failed`: why not). */
export type SecretsStatus = { root: string; state: "ready" | "no-key" | "failed"; reason?: string };
