// The user's store of secrets (protocol/secrets.ts; docs/operations/install.md, "Secrets"): a cage at
// the root the hub's configuration names (`secrets.root`, by default ~/.harness), meant for the user's
// own git — only `.cage/cage.yaml` and `.cage/store/` are committed, cage ignores the rest. harness
// keeps its cage.yaml (the sections' dirs, the recipients' group `owner`, an env per section with its
// files) and adds this machine's key to `owner`; the key is the user's, found by cage itself
// (CAGE_SSH_IDENTITY, else the `id_*` keys of ~/.ssh without a passphrase). A value is written with
// `cage set -stdin`, encrypted, and its plaintext copy removed: cage reads the store. Every change is
// under one lock (`.cage/local/`, which cage keeps out of git) and runs cage synchronously. Here, in
// store, for every package that keeps or reads a secret: the hub and its CLI (the store), the agent's
// harness_secrets (the store, and any other cage through CageRoot) — one implementation.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { cageRunCommand, parseSecretRef, SECRET_SECTIONS, secretRefProblem, storedSecretFile, type SecretSection, type SecretsStatus } from "#protocol/secrets.ts";
import { writeAtomic } from "./atomic.ts";
import { withFileLock } from "./lock.ts";

/** What cage answered: its exit, its output. */
export type CageResult = { status: number | null; stdout: string; stderr: string };

/** One file of the store as cage's status tells it. */
export type StoredFile = { ref: string; state: string; readable: boolean; recipientsStale: boolean; hint?: string };

/** One file's variables as cage's inspect tells them (names only), or that this machine cannot read it. */
export type ListedFile = { ref: string; variables: string[] } | { ref: string; unreadable: true };

/** The bundle's cage (its manifest's `bin.cage`), else the one on PATH. */
export function cageCommand(env: NodeJS.ProcessEnv = process.env): string {
  const manifest = env.HARNESS_MANIFEST;
  if (manifest !== undefined && manifest !== "" && existsSync(manifest)) {
    return (JSON.parse(readFileSync(manifest, "utf8")) as { bin?: { cage?: string } }).bin?.cage ?? "cage";
  } else {
    return "cage";
  }
}

/** A root as its status shows it: under the user's home as `~/…`. */
export function shownRoot(root: string, home: string = homedir()): string {
  return root === home ? "~" : root.startsWith(`${home}/`) ? `~${root.slice(home.length)}` : root;
}

/** A root as the configuration gives it (`~/…` or absolute) as a path. */
export function rootPath(root: string, home: string = homedir()): string {
  return root === "~" ? home : root.startsWith("~/") ? join(home, root.slice(2)) : root;
}

/** A public key as cage.yaml and whoami name it: its type and its key, without a comment. */
function keyOf(line: string): string {
  return line.trim().split(/\s+/).slice(0, 2).join(" ");
}

export class SecretsError extends Error {}

/** cage's error as one line: the last of its stderr that is not a log line, else its exit. */
function cageError(result: CageResult): string {
  const lines = result.stderr.split("\n").filter((line) => line.trim() !== "" && !line.startsWith("time="));
  return lines.at(-1) ?? `exit ${String(result.status)}`;
}

/**
 * Any cage, by its root (the folder that holds `.cage`): cage run there synchronously, a variable's
 * value read and a value set without either ever being an argument or printed. harness's store is
 * one (SecretsStore); a project's cage is another (the agent's harness_secrets).
 */
export class CageRoot {
  readonly root: string;
  readonly cage: string;
  private readonly env: NodeJS.ProcessEnv;

  /** `env`: the user's environment cage runs in (its HOME, CAGE_SSH_IDENTITY). */
  constructor(options: { root: string; env: NodeJS.ProcessEnv; cage?: string }) {
    this.root = options.root;
    this.env = options.env;
    this.cage = options.cage ?? cageCommand();
  }

  /** cage in the root: `input` on its stdin; `env` over the user's. */
  run(args: string[], input?: string, env?: NodeJS.ProcessEnv): CageResult {
    const result = spawnSync(this.cage, ["-wd", this.root, ...args], { input: input ?? "", env: { ...this.env, ...env }, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (result.error !== undefined) {
      throw new SecretsError(`cage: ${result.error.message}`);
    } else {
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    }
  }

  /** cage that must succeed: its output, else its error's last line. */
  must(args: string[], input?: string): string {
    const result = this.run(args, input);
    if (result.status === 0) {
      return result.stdout;
    } else {
      throw new SecretsError(`cage ${args[0] ?? ""}: ${cageError(result)}`);
    }
  }

  /**
   * A variable's value from what cage run takes (a file's reference, an `@env`), none when it has no
   * such variable: through a child's stdout, unmasked — never an argument, never the environment's own.
   */
  value(item: string, variable: string): string | undefined {
    const script = "const value = process.env[process.argv[1]]; if (value === undefined) { process.exit(3); } else { process.stdout.write(value); }";
    const result = this.run(["run", "-no-mask", item, "-", process.execPath, "-e", script, variable], undefined, { [variable]: undefined });
    if (result.status === 0) {
      return result.stdout;
    } else if (result.status === 3) {
      return undefined;
    } else {
      throw new SecretsError(`cage run: ${cageError(result)}`);
    }
  }

  /** The envs of cage.yaml that hold a file (none: cage would keep it unencrypted), as cage's inspect tells them. */
  envsOf(ref: string): string[] {
    const answer = JSON.parse(this.must(["inspect", "-json"])) as { files: { ref: string; envs?: string[] | null }[] | null };
    return (answer.files ?? []).find((file) => file.ref === ref)?.envs ?? [];
  }

  /** A variable of a file set to a value from stdin (`cage set -stdin`), encrypted by cage. */
  set(ref: string, variable: string, value: string): void {
    this.must(["set", "-stdin", ref, variable], value);
  }
}

/** Why harness's own secrets are not kept by `keep` when the caller refuses them. */
export const HARNESS_OWN_REFUSAL = "harness's own secrets are written by the program that keeps them";

export class SecretsStore {
  readonly root: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly cage: CageRoot;

  /** `env`: the user's environment cage runs in (its HOME, CAGE_SSH_IDENTITY). */
  constructor(options: { root: string; env: NodeJS.ProcessEnv; cage?: string }) {
    this.root = options.root;
    this.env = options.env;
    this.cage = new CageRoot(options);
  }

  private get dir(): string {
    return join(this.root, ".cage");
  }

  private get yamlPath(): string {
    return join(this.dir, "cage.yaml");
  }

  private must(args: string[], input?: string): string {
    return this.cage.must(args, input);
  }

  /** A change of the store, alone among every process of the user's. */
  private locked<T>(change: () => T): T {
    mkdirSync(join(this.dir, "local"), { recursive: true, mode: 0o700 });
    return withFileLock(join(this.dir, "local", "harness.lock"), change);
  }

  /** cage.yaml as harness keeps it: what it lacks of the sections, the group and the envs added; nothing of the operator's touched. */
  private readYaml(): YAML.Document {
    const document = YAML.parseDocument(readFileSync(this.yamlPath, "utf8"));
    if (document.errors.length > 0) {
      throw new SecretsError(`${this.yamlPath}: ${document.errors[0]?.message ?? "not YAML"}`);
    } else {
      return document;
    }
  }

  private writeYaml(document: YAML.Document): void {
    // a key on one line, however long
    writeAtomic(this.yamlPath, document.toString({ lineWidth: 0 }), 0o600);
  }

  /** Adds what harness's cage.yaml needs and the document lacks; whether it changed it. */
  private shape(document: YAML.Document): boolean {
    let changed = false;
    const ensure = (path: string[], value: unknown): void => {
      if (!document.hasIn(path) || document.getIn(path) === null) {
        document.setIn(path, value);
        changed = true;
      } else {
        // there already: the operator's or harness's before
      }
    };
    ensure(["kind"], "cage/v1");
    // cage needs `default`: files there are outside harness's sections
    ensure(["dirs", "default"], ".cage/secrets");
    for (const section of SECRET_SECTIONS) {
      ensure(["dirs", section], `.cage/${section}`);
    }
    ensure(["recipients", "owner"], document.createNode([], { flow: true }));
    for (const section of SECRET_SECTIONS) {
      ensure(["envs", section, "recipients"], document.createNode(["owner"], { flow: true }));
      ensure(["envs", section, "files"], document.createNode([], { flow: true }));
    }
    // cage init writes `recipients: {}` and `envs: {}`: what harness adds into them goes as blocks
    for (const path of [["recipients"], ["envs"], ...SECRET_SECTIONS.map((section) => ["envs", section])]) {
      const node = document.getIn(path, true);
      if (YAML.isMap(node) && node.flow === true) {
        node.flow = false;
        changed = true;
      } else {
        // a block already, or the operator's own shape
      }
    }
    return changed;
  }

  /** The keys of `owner` (type and key). */
  private owners(document: YAML.Document): string[] {
    const owner = document.getIn(["recipients", "owner"]);
    return YAML.isSeq(owner) ? owner.items.map((item) => keyOf(String(YAML.isScalar(item) ? item.value : item))) : [];
  }

  /** The usable keys cage finds in the user's environment (their public halves). */
  private usableKeys(): string[] {
    const answer = JSON.parse(this.must(["whoami", "-json"])) as { keys?: string[] | null };
    return (answer.keys ?? []).map(keyOf);
  }

  /** Why cage finds no usable key, in the user's words. */
  private noKeyReason(): string {
    const identity = this.env.CAGE_SSH_IDENTITY;
    const ssh = join(this.env.HOME ?? homedir(), ".ssh");
    const keys = existsSync(ssh) ? readdirSync(ssh).filter((name) => name.startsWith("id_") && !name.endsWith(".pub")) : [];
    if (identity !== undefined && identity !== "") {
      return `CAGE_SSH_IDENTITY ${identity} is missing or has a passphrase`;
    } else if (keys.length === 0) {
      return "no id_* key in ~/.ssh";
    } else {
      return "every id_* key of ~/.ssh has a passphrase";
    }
  }

  /**
   * The store made ready, idempotent: made when missing (`cage init`, harness's cage.yaml), this
   * machine's key added to `owner` when cage finds one (recipients the operator added never
   * touched). `added`: the key it added now.
   */
  initialize(): SecretsStatus & { added?: string } {
    try {
      return this.locked(() => {
        if (!existsSync(this.yamlPath)) {
          mkdirSync(this.root, { recursive: true, mode: 0o700 });
          this.must(["init"]);
        } else {
          // made before (here, or on another machine and brought by git)
        }
        const document = this.readYaml();
        // harness's shape first: cage reads no cage.yaml without its `default`
        if (this.shape(document)) {
          this.writeYaml(document);
        } else {
          // as harness keeps it
        }
        const owners = this.owners(document);
        const usable = this.usableKeys();
        const mine = usable.find((key) => owners.includes(key));
        const added = mine === undefined ? usable[0] : undefined;
        if (added !== undefined) {
          (document.getIn(["recipients", "owner"]) as YAML.YAMLSeq).add(added);
          this.writeYaml(document);
        } else {
          // this machine's key is a recipient already, or cage finds none
        }
        const root = shownRoot(this.root, this.env.HOME);
        if (mine !== undefined || added !== undefined) {
          return { root, state: "ready" as const, ...(added !== undefined ? { added } : {}) };
        } else {
          return { root, state: "no-key" as const, reason: this.noKeyReason() };
        }
      });
    } catch (error) {
      return { root: shownRoot(this.root, this.env.HOME), state: "failed", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The store's state as it is, without changing it (`harness doctor`). */
  look(): SecretsStatus & { made: boolean; keyInOwner: boolean } {
    const root = shownRoot(this.root, this.env.HOME);
    if (!existsSync(this.yamlPath)) {
      return { root, state: "failed", reason: "not made yet", made: false, keyInOwner: false };
    } else {
      try {
        const owners = this.owners(this.readYaml());
        const usable = this.usableKeys();
        const keyInOwner = usable.some((key) => owners.includes(key));
        if (keyInOwner) {
          return { root, state: "ready", made: true, keyInOwner };
        } else if (usable.length > 0) {
          return { root, state: "no-key", reason: "this machine's key is not among its recipients yet", made: true, keyInOwner };
        } else {
          return { root, state: "no-key", reason: this.noKeyReason(), made: true, keyInOwner };
        }
      } catch (error) {
        return { root, state: "failed", reason: error instanceof Error ? error.message : String(error), made: true, keyInOwner: false };
      }
    }
  }

  /** Whether the store has this file (encrypted). */
  private stored(section: SecretSection, file: string): boolean {
    return existsSync(join(this.root, storedSecretFile(section, file)));
  }

  /**
   * A value kept: its file added to its section's env (cage encrypts no other), `cage set -stdin`,
   * then its plaintext copy removed. The reference's boundary is the caller's (protocol/secrets.ts).
   * Without this machine's key among the recipients it is refused: nothing could read it here.
   */
  set(ref: string, variable: string, value: string): void {
    const parsed = parseSecretRef(ref);
    if ("problem" in parsed) {
      throw new SecretsError(parsed.problem);
    } else {
      const state = this.initialize();
      if (state.state !== "ready") {
        throw new SecretsError(`the store at ${state.root} has no key of this machine: ${state.reason ?? state.state}`);
      } else {
        this.locked(() => {
          const document = this.readYaml();
          const files = document.getIn(["envs", parsed.section, "files"]) as YAML.YAMLSeq;
          const listed = files.items.some((item) => String(YAML.isScalar(item) ? item.value : item) === ref);
          if (!listed) {
            files.add(ref);
            this.writeYaml(document);
          } else {
            // kept before
          }
          try {
            this.cage.set(ref, variable, value);
          } catch (error) {
            if (!listed && !this.stored(parsed.section, parsed.file)) {
              // a file listed without its secret stops every later change (cage): it goes again
              const again = this.readYaml();
              const items = again.getIn(["envs", parsed.section, "files"]) as YAML.YAMLSeq;
              items.items = items.items.filter((item) => String(YAML.isScalar(item) ? item.value : item) !== ref);
              this.writeYaml(again);
            } else {
              // its file is there: kept listed
            }
            throw error;
          } finally {
            rmSync(join(this.dir, parsed.section, parsed.file), { force: true });
          }
        });
      }
    }
  }

  /**
   * A value kept within the sections' boundary (protocol/secrets.ts `secretRefProblem`; `mcpServers`:
   * the global mcp.json's), then `set`: `harness secret set`'s way, and the agent's. `harnessOwn`
   * false: a reference of `harness:` refused too (the agent's: those are its programs' to write).
   */
  keep(ref: string, variable: string, value: string, options: { mcpServers: readonly string[]; harnessOwn: boolean }): void {
    const problem = secretRefProblem(ref, variable, options.mcpServers);
    const parsed = parseSecretRef(ref);
    if (problem !== undefined) {
      throw new SecretsError(problem);
    } else if (!options.harnessOwn && !("problem" in parsed) && parsed.section === "harness") {
      throw new SecretsError(`${ref}: ${HARNESS_OWN_REFUSAL}`);
    } else {
      this.set(ref, variable, value);
    }
  }

  /** A file gone from the store: out of its env, then its secret removed (cage rm -file). */
  remove(ref: string): void {
    const parsed = parseSecretRef(ref);
    if ("problem" in parsed) {
      throw new SecretsError(parsed.problem);
    } else if (!existsSync(this.yamlPath)) {
      return; // no store: nothing kept
    } else {
      this.locked(() => {
        const document = this.readYaml();
        const files = document.getIn(["envs", parsed.section, "files"]);
        if (YAML.isSeq(files)) {
          const before = files.items.length;
          files.items = files.items.filter((item) => String(YAML.isScalar(item) ? item.value : item) !== ref);
          if (files.items.length !== before) {
            this.writeYaml(document);
          } else {
            // not listed
          }
        } else {
          // no env of its section
        }
        if (this.stored(parsed.section, parsed.file) || existsSync(join(this.dir, parsed.section, parsed.file))) {
          this.must(["rm", "-file", ref]);
        } else {
          // nothing of it kept
        }
      });
    }
  }

  /** A variable's value, read from the store (none: the file has no such variable). */
  get(ref: string, variable: string): string | undefined {
    const parsed = parseSecretRef(ref);
    if ("problem" in parsed) {
      throw new SecretsError(parsed.problem);
    } else {
      return this.cage.value(ref, variable);
    }
  }

  /** The arguments of cage that run a command with the references' variables (its output masked, unless `mask` is false), for a caller that runs it itself. */
  runArgs(refs: string[], command: string[], options: { mask: boolean } = { mask: true }): string[] {
    return cageRunCommand(this.cage.cage, this.root, refs, command, options);
  }

  /** The files and their variables' names (never a value). */
  list(): ListedFile[] {
    if (!existsSync(this.yamlPath)) {
      return [];
    } else {
      const answer = JSON.parse(this.must(["inspect", "-json"])) as { files: { ref: string; unreadable?: boolean; vars?: { key: string }[] }[] | null };
      return (answer.files ?? []).map((file) => (file.unreadable === true ? { ref: file.ref, unreadable: true as const } : { ref: file.ref, variables: (file.vars ?? []).map((each) => each.key).filter((key) => !key.startsWith("#")) }));
    }
  }

  /** Every file as cage's status tells it. */
  files(): StoredFile[] {
    if (!existsSync(this.yamlPath)) {
      return [];
    } else {
      const answer = JSON.parse(this.must(["status", "-json"])) as { files: { ref: string; state: string; readable: boolean; recipients_stale?: boolean; hint?: string }[] | null };
      return (answer.files ?? []).map((file) => ({ ref: file.ref, state: file.state, readable: file.readable, recipientsStale: file.recipients_stale === true, ...(file.hint !== undefined ? { hint: file.hint } : {}) }));
    }
  }

  /** The plaintext copies left in the store's directories (paths). */
  plaintext(): string[] {
    return ["secrets", ...SECRET_SECTIONS].flatMap((dir) => {
      const path = join(this.dir, dir);
      return existsSync(path) ? readdirSync(path).map((name) => join(path, name)) : [];
    });
  }

  /** The plaintext copies removed (the store holds what they had: cage encrypted them). */
  removePlaintext(): void {
    for (const path of this.plaintext()) {
      rmSync(path, { force: true });
    }
  }

  /**
   * Every file this machine reads encrypted again for every recipient of cage.yaml (a new machine's
   * key): cage re-encrypts only from plaintext, so decrypt, encrypt, and the plaintext removed.
   * The files it cannot read stay as they are: a machine that reads them does it.
   */
  reencrypt(): { encrypted: number; unreadable: string[]; recipients: number } {
    return this.locked(() => {
      try {
        this.must(["decrypt"]);
        this.must(["encrypt"]);
      } finally {
        this.removePlaintext();
      }
      const files = this.files();
      return {
        encrypted: files.filter((file) => file.readable).length,
        unreadable: files.filter((file) => !file.readable).map((file) => file.ref),
        recipients: this.owners(this.readYaml()).length,
      };
    });
  }
}
