// `harness doctor`: the state of what harness keeps (docs/operations/data.md) — every document of
// the home by its format, the broken files set aside and the last good copies beside them, pi's
// files, the sessions' files (their header and pi's format, a line cut short, an entry whose parent
// is not there, harness's entries of a format this harness does not read), the locks left over, the
// store of secrets (secretsFindings); with `--project <dir>` the project's files harness reads; on
// macOS harness's signing of Harness.app (macos/: its modes, its keychain opening with its
// password). `--fix` restores a document from its last good copy, removes locks of processes that
// are gone, puts the signing's modes right and makes the store of secrets ready; sessions are only
// told of. Read-only otherwise: nothing is migrated or rewritten by a look.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SecretsStore } from "#store/secrets.ts";
import { harnessSecretOf, parseSecretRef } from "#protocol/secrets.ts";
import { commandSecretsRoot, tellHub } from "./secret.ts";
import { parseArgs } from "node:util";
import { decode, type DocumentDef } from "#protocol/documents/document.ts";
import { ENTRY_TYPES, readEntry, type EntryDef } from "#protocol/documents/entries.ts";
import { DEFAULTS, DEVICES, HOME, HUB_CONFIG, HUB_SETTINGS, MODEL_REFS, PAIRINGS, REMOTES, CLIENT_SETTINGS, SCHEDULES, STORE_LAYOUT, UPDATE_RUN, WINDOW, WORKSPACE } from "#protocol/documents/kinds.ts";
import { layoutOf } from "#protocol/layout.ts";
import { copyAtomic } from "#store/atomic.ts";
import { PI_FILES } from "#store/pi-files.ts";
import { CURRENT_SESSION_VERSION } from "@earendil-works/pi-coding-agent";

/** A finding: `info` is told without being wrong (shown, never counted). */
export type Finding = { level: "ok" | "info" | "warning" | "error"; path: string; what: string; fixed?: string };

/** A document's state: its format, or what is wrong with it; its set-aside files. */
function checkDocument(def: DocumentDef, path: string, fix: boolean): Finding[] {
  const found: Finding[] = [];
  if (existsSync(path)) {
    let raw: unknown;
    let problem: string | undefined;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
      const decoded = decode(def, raw);
      problem = decoded.ok ? undefined : decoded.detail;
      found.push(decoded.ok ? { level: decoded.from < def.version ? "warning" : "ok", path, what: decoded.from < def.version ? `${def.kind}: format ${decoded.from}, migrated when harness reads it` : `${def.kind}: format ${def.version}` } : { level: decoded.problem === "newer" ? "warning" : "error", path, what: decoded.detail });
    } catch (error) {
      problem = `not JSON: ${(error as Error).message}`;
      found.push({ level: "error", path, what: problem });
    }
    const backup = `${path}.bak`;
    if (problem !== undefined && fix && existsSync(backup) && parses(def, backup)) {
      copyAtomic(path, `${path}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      copyAtomic(backup, path);
      (found.at(-1) as Finding).fixed = "its last good copy restored";
    } else {
      // whole, or nothing better to restore
    }
  } else {
    // not written yet: its initial state
  }
  found.push(...setAside(path));
  return found;
}

function parses(def: DocumentDef, path: string): boolean {
  try {
    return decode(def, JSON.parse(readFileSync(path, "utf8"))).ok;
  } catch {
    return false;
  }
}

/** The files set aside beside a file: broken ones kept, earlier formats kept. */
function setAside(path: string): Finding[] {
  const dir = join(path, "..");
  const name = path.split("/").at(-1) ?? path;
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((candidate) => candidate.startsWith(`${name}.corrupt-`))
        .map((candidate): Finding => ({ level: "warning", path: join(dir, candidate), what: "a broken file set aside (its content for you to look at; harness no longer reads it)" }))
    : [];
}

/** pi's JSON files in the agent's directory: whole or not. */
function checkPiFiles(agentDir: string): Finding[] {
  return PI_FILES.flatMap((name): Finding[] => {
    const path = join(agentDir, name);
    if (!existsSync(path)) {
      return [];
    } else {
      try {
        JSON.parse(readFileSync(path, "utf8"));
        return [{ level: "ok", path, what: `pi's ${name}` }];
      } catch (error) {
        return [{ level: "error", path, what: `pi's ${name}: not JSON (${(error as Error).message}); harness restores its last good copy when an agent starts` }];
      }
    }
  });
}

/** One session file: its header, its lines, its entries' parents, harness's entries. */
export function checkSession(path: string): Finding[] {
  const found: Finding[] = [];
  const lines = readFileSync(path, "utf8").split("\n");
  const last = lines.at(-1) === "" ? lines.length - 1 : lines.length;
  const ids = new Set<string>();
  let header: { type?: unknown; version?: unknown } | undefined;
  for (let index = 0; index < last; index += 1) {
    const line = lines[index] ?? "";
    let entry: { type?: unknown; id?: unknown; parentId?: unknown; customType?: unknown; data?: unknown };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      found.push({ level: index === last - 1 ? "warning" : "error", path, what: `line ${index + 1} is cut short or broken${index === last - 1 ? " (the last: pi skips it)" : ""}` });
      continue;
    }
    if (index === 0) {
      header = entry;
    } else {
      // an entry
    }
    if (typeof entry.id === "string") {
      ids.add(entry.id);
    } else {
      // the header has no id
    }
    if (index > 0 && typeof entry.parentId === "string" && !ids.has(entry.parentId)) {
      found.push({ level: "error", path, what: `line ${index + 1}: its parent ${entry.parentId} is not before it` });
    } else {
      // the first entry, or its parent read
    }
    const def: EntryDef | undefined = Object.values(ENTRY_TYPES as Record<string, EntryDef>).find((candidate) => candidate.type === entry.customType);
    if (entry.type === "custom" && def !== undefined) {
      const read = readEntry(def, entry.data);
      if (!read.ok) {
        found.push({ level: read.problem === "newer" ? "warning" : "error", path, what: `line ${index + 1}: ${read.detail}` });
      } else {
        // readable
      }
    } else {
      // pi's entry, or another's
    }
  }
  if (header?.type !== "session") {
    found.push({ level: "error", path, what: "its first line is no session header" });
  } else if (typeof header.version === "number" && header.version < CURRENT_SESSION_VERSION) {
    found.push({ level: "warning", path, what: `pi's session format ${header.version}: pi rewrites it when it opens it (harness keeps the file first)` });
  } else {
    // pi's current format
  }
  return found.length > 0 ? found : [{ level: "ok", path, what: "session" }];
}

function walk(dir: string, suffix: string): string[] {
  if (!existsSync(dir)) {
    return [];
  } else {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name), suffix) : entry.name.endsWith(suffix) ? [join(dir, entry.name)] : []));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Locks of processes that are gone. */
function checkLocks(home: string, fix: boolean): Finding[] {
  const layout = layoutOf(home);
  const locks = [layout.hubLock, join(layout.update, "run.lock"), ...(existsSync(layout.locks) ? readdirSync(layout.locks).map((name) => join(layout.locks, name)) : [])].filter((path) => existsSync(path) && statSync(path).isFile());
  return locks.flatMap((path): Finding[] => {
    // the hub's lock holds its pid; a session's, `{ pid, since }`
    const text = readFileSync(path, "utf8").trim();
    const pid = text.startsWith("{") ? Number((JSON.parse(text) as { pid?: unknown }).pid) : Number.parseInt(text, 10);
    if (Number.isInteger(pid) && alive(pid)) {
      return [];
    } else if (fix) {
      rmSync(path, { force: true });
      return [{ level: "warning", path, what: `a lock of process ${pid}, which is gone`, fixed: "removed" }];
    } else {
      return [{ level: "warning", path, what: `a lock of process ${pid}, which is gone (harness takes it over; --fix removes it)` }];
    }
  });
}

export function doctor(home: string, project: string | undefined, fix: boolean): Finding[] {
  const layout = layoutOf(home);
  const documents: [DocumentDef, string][] = [
    [HOME, join(home, "home.json")],
    [HUB_SETTINGS, layout.hubSettings],
    [WORKSPACE, layout.workspace],
    [DEVICES, join(layout.hub, "devices.json")],
    [PAIRINGS, join(layout.hub, "pairings.json")],
    [SCHEDULES, layout.schedules],
    [DEFAULTS, layout.defaults],
    [MODEL_REFS, join(layout.hub, "model-refs.json")],
    [HUB_CONFIG, layout.hubConfig],
    [CLIENT_SETTINGS, join(layout.client, "settings.json")],
    [WINDOW, join(layout.client, "window.json")],
    [REMOTES, layout.remotes],
    [STORE_LAYOUT, layout.clientLayout],
    [UPDATE_RUN, layout.updateRun],
  ];
  return [
    ...documents.flatMap(([def, path]) => checkDocument(def, path, fix && def !== HUB_CONFIG)),
    ...checkPiFiles(layout.agent),
    ...walk(layout.sessions, ".jsonl").flatMap(checkSession),
    ...checkLocks(home, fix),
    ...checkSigning(home, fix),
    ...(project !== undefined ? checkProject(project) : []),
  ];
}

/**
 * macOS: harness's signing of Harness.app (hub/macos-signing.ts), what of it is there: `macos/` 0700,
 * its keychain and password 0600, the keychain opening with the password. Apple's format: no
 * document, no format version. Another system has no such signing: nothing told.
 */
export function checkSigning(home: string, fix: boolean, platform: NodeJS.Platform = process.platform): Finding[] {
  if (platform !== "darwin") {
    return []; // harness signs nothing here
  } else {
    return checkMacSigning(home, fix);
  }
}

function checkMacSigning(home: string, fix: boolean): Finding[] {
  const layout = layoutOf(home);
  const modes: [string, number][] = [
    [layout.macos, 0o700],
    [layout.signingKeychain, 0o600],
    [layout.signingPassword, 0o600],
  ];
  const found = modes.flatMap(([path, mode]): Finding[] => {
    if (!existsSync(path)) {
      return [];
    } else {
      const actual = statSync(path).mode & 0o777;
      if (actual === mode) {
        return [{ level: "ok", path, what: `mode ${mode.toString(8)}` }];
      } else if (fix) {
        chmodSync(path, mode);
        return [{ level: "error", path, what: `mode ${actual.toString(8)}, not ${mode.toString(8)}`, fixed: `mode ${mode.toString(8)}` }];
      } else {
        return [{ level: "error", path, what: `mode ${actual.toString(8)}, not ${mode.toString(8)} (--fix sets it)` }];
      }
    }
  });
  if (existsSync(layout.signingKeychain) && existsSync(layout.signingPassword)) {
    const password = readFileSync(layout.signingPassword, "utf8").trim();
    const opened = spawnSync("/usr/bin/security", ["-i"], { input: `unlock-keychain -p ${password} "${layout.signingKeychain}"\n`, encoding: "utf8" });
    if (opened.error !== undefined) {
      found.push({ level: "error", path: layout.signingKeychain, what: `harness's signing keychain not checked: /usr/bin/security does not start (${opened.error.message})` });
    } else if (opened.status === 0 && !/returned -?\d+/.test(opened.stderr)) {
      found.push({ level: "ok", path: layout.signingKeychain, what: "harness's signing keychain: opens with its password" });
    } else {
      found.push({ level: "error", path: layout.signingKeychain, what: `harness's signing keychain does not open with ${layout.signingPassword}: ${opened.stderr.trim()} (Harness.app is not signed again until it does; moving both away makes a new certificate, and Harness's permissions are granted again)` });
    }
  } else if (existsSync(layout.signingKeychain) || existsSync(layout.signingPassword)) {
    found.push({ level: "error", path: layout.macos, what: "harness's signing keychain and its password: one without the other (harness makes neither again over it; move both away for a new certificate)" });
  } else {
    // not made yet: `harness __apps` or the hub makes it
  }
  return found;
}

/** The project's files harness reads: whole or not (never rewritten by harness). */
function checkProject(project: string): Finding[] {
  return [join(project, ".harness", "settings.json"), join(project, ".harness", "mcp.json")].flatMap((path): Finding[] => {
    if (!existsSync(path)) {
      return [];
    } else {
      try {
        JSON.parse(readFileSync(path, "utf8"));
        return [{ level: "ok", path, what: "the project's" }];
      } catch (error) {
        return [{ level: "error", path, what: `not JSON: ${(error as Error).message}` }];
      }
    }
  });
}

/**
 * The store of secrets (store/secrets.ts): made, this machine's key among its recipients, every file
 * readable here and encrypted for every key, no plaintext copy, nothing outside harness's sections
 * or its contract. `fix` makes it ready (its key added) and removes the plaintext copies cage holds
 * encrypted already; `defaultRoot`: it is in the harness home, where it can be the user's git's.
 */
export function secretsFindings(store: SecretsStore, defaultRoot: boolean, fix: boolean): Finding[] {
  const cage = join(store.root, ".cage");
  const found: Finding[] = [];
  try {
    const before = store.look();
    const fixed = fix && before.state !== "ready" ? store.initialize() : undefined;
    const look = fixed !== undefined ? store.look() : before;
    const made = fixed !== undefined && look.state === "ready" ? { fixed: fixed.added !== undefined ? `this machine's key added (${fixed.added})` : "made" } : {};
    if (!look.made) {
      found.push({ level: "warning", path: cage, what: "no store of secrets yet (the hub makes it at its start; --fix makes it now)" });
    } else if (look.state === "no-key") {
      found.push({ level: "warning", path: cage, what: `the store of secrets has no key of this machine: ${look.reason ?? ""}; cage takes CAGE_SSH_IDENTITY or an id_* key of ~/.ssh without a passphrase, and --fix adds it` });
    } else if (look.state === "failed") {
      found.push({ level: "error", path: cage, what: `the store of secrets: ${look.reason ?? "failed"}` });
    } else {
      found.push({ level: "ok", path: cage, what: "the store of secrets: this machine's key among its recipients", ...made });
    }
    if (defaultRoot) {
      found.push({ level: "info", path: cage, what: "the store of secrets can live in your own git: secrets.root in the hub's configuration (docs/operations/install.md)" });
    } else {
      // the user's own place
    }
    const files = store.files();
    for (const file of files) {
      const parsed = parseSecretRef(file.ref);
      if ("problem" in parsed) {
        found.push({ level: "warning", path: cage, what: `${file.ref}: outside harness's sections (harness:, mcp:, user:): move it, or to the project's cage` });
      } else if (parsed.section === "harness" && harnessSecretOf(parsed.name) === undefined) {
        found.push({ level: "warning", path: cage, what: `${file.ref}: not a secret of harness's own; the operator's own goes to user:<name>.env` });
      } else {
        // in its section
      }
      if (!file.readable) {
        found.push({ level: "warning", path: cage, what: `${file.ref}: not readable on this machine: on a machine that reads it, harness secret reencrypt, then bring its .cage/store here (git)` });
      } else if (file.recipientsStale) {
        found.push({ level: "warning", path: cage, what: `${file.ref}: encrypted before a key joined the store: harness secret reencrypt` });
      } else {
        // readable here, for every key
      }
    }
    for (const path of store.plaintext()) {
      const dir = basename(dirname(path));
      const ref = dir === "secrets" ? basename(path) : `${dir}:${basename(path)}`;
      const encrypted = files.find((file) => file.ref === ref)?.state === "in-sync";
      if (fix && encrypted) {
        rmSync(path, { force: true });
        found.push({ level: "warning", path, what: "a plaintext copy of a secret (cage reads the store)", fixed: "removed" });
      } else {
        found.push({ level: "warning", path, what: `a plaintext copy of a secret (cage reads the store)${encrypted ? "; --fix removes it" : ": not encrypted as it is (cage encrypt, or harness secret set)"}` });
      }
    }
  } catch (error) {
    found.push({ level: "error", path: cage, what: `the store of secrets: ${error instanceof Error ? error.message : String(error)}` });
  }
  return found;
}

export async function doctorCommand(home: string, args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { project: { type: "string" }, fix: { type: "boolean" }, json: { type: "boolean" }, all: { type: "boolean" } }, strict: true });
  const root = await commandSecretsRoot(home);
  const findings = [...doctor(home, values.project, values.fix === true), ...secretsFindings(new SecretsStore({ root, env: process.env }), root === home, values.fix === true)];
  if (values.fix === true) {
    // the running hub takes what was fixed (its key, the proxy's secret)
    await tellHub(home);
  } else {
    // a look changes nothing
  }
  const shown = values.all === true ? findings : findings.filter((finding) => finding.level !== "ok");
  for (const finding of shown) {
    process.stdout.write(values.json === true ? `${JSON.stringify(finding)}\n` : `${finding.level.padEnd(7)} ${finding.path}: ${finding.what}${finding.fixed !== undefined ? ` — ${finding.fixed}` : ""}\n`);
  }
  const errors = findings.filter((finding) => finding.level === "error" && finding.fixed === undefined).length;
  if (values.json !== true) {
    process.stdout.write(`${findings.length} checked, ${errors} errors, ${findings.filter((finding) => finding.level === "warning").length} warnings\n`);
  } else {
    // lines alone
  }
  process.exitCode = errors > 0 ? 1 : 0;
}
