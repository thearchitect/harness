// harness's own code signing on macOS (docs/operations/install.md, "The Harness app"): the copy of
// Harness.app harness places is signed with a certificate of its own, so that macOS's privacy
// permissions — granted to the app by its designated requirement, its identifier and that
// certificate — outlive every update (an ad-hoc signature's requirement is its hash: lost at the
// next build).
//
// ~/.harness/macos/ (0700, store/home.ts prepareHome):
// - signing.keychain-db — a keychain of its own, never locked by time; it holds the self-signed
//   certificate `CN=harness code signing` and its private key, which codesign alone may use without
//   asking (its partition list). It stays off the user's search list: it never locks, so anything
//   that walks the user's identities (a browser choosing a client certificate, for one) would find
//   its key ready. It joins the list only for a signing whose codesign finds no identity off it
//   (macOS 26 does so even given --keychain and the SHA-1; macOS 27 finds it), and leaves it after
//   (signApp); the list is the macOS user's, so nothing touches it where signing works off it;
// - signing.password — the keychain's random password (0600). Not the login keychain: it would
//   need the login password or a dialog, and does not open outside a GUI session — and the signing
//   must work on a remote switch.
// Made when missing, used when present; never moved or removed by harness. Passwords reach
// `security` on its stdin (`security -i`), never on a command line.
//
// The boundary: the key is protected by the files' permissions, like a key in ~/.ssh without a
// passphrase; code running as this user can sign itself as Harness and get its permissions.
//
// The identifiers: the real ones (appIdentifier, browserIdentifier) are carried only by the copies
// `harness __apps` places in ~/Applications — macOS keeps a grant by the identifier and the
// signature it was granted to, and another program presenting the same identifier with another
// signature can make it change that grant. The bundle's copies carry `….unplaced`; tests and stands
// set test identifiers through HARNESS_MACOS_APP_ID / HARNESS_MACOS_BROWSER_ID.

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "#store/atomic.ts";

/** A command of the system and its outcome; `input`, when given, its stdin. */
export type SystemRun = (command: string, args: string[], input?: string) => Promise<{ code: number; stdout: string; stderr: string }>;

/** harness's identity to sign with: its keychain and its certificate's SHA-1. */
export type Signing = { keychain: string; certificate: string };

/** Where the signing lives (the home's layout: macos/). */
export type SigningPlace = { dir: string; keychain: string; password: string };

/** The certificate's common name. */
export const CERTIFICATE_NAME = "harness code signing";

/** Set by tests and stands only: the identifier the placed Harness.app carries instead of the real one. */
export const APP_ID_ENV = "HARNESS_MACOS_APP_ID";

/** Set by tests and stands only: the identifier the placed Harness Browser carries instead of the real one. */
export const BROWSER_ID_ENV = "HARNESS_MACOS_BROWSER_ID";

/** The identifiers the placed copies carry: Harness.app's (its bundle's and its executables') and Harness Browser's. */
export type AppIdentifiers = { app: string; browser: string };

/** The placed Harness.app's identifier: the real one, unless a test or a stand sets its own. */
export function appIdentifier(env: NodeJS.ProcessEnv = process.env): string {
  const given = env[APP_ID_ENV];
  return given !== undefined && given !== "" ? given : "io.github.thearchitect.harness.app";
}

/** The placed Harness Browser's identifier: the real one, unless a test or a stand sets its own. */
export function browserIdentifier(env: NodeJS.ProcessEnv = process.env): string {
  const given = env[BROWSER_ID_ENV];
  return given !== undefined && given !== "" ? given : "io.github.thearchitect.harness.browser";
}

const SECURITY = "/usr/bin/security";
const CODESIGN = "/usr/bin/codesign";

/** What the app's signature must satisfy: its identifier, signed by harness's certificate. */
export function appRequirement(signing: Signing, identifier: string): string {
  return `=identifier "${identifier}" and certificate leaf = H"${signing.certificate}"`;
}

/** A path for `security -i`'s command line: quoted; one it cannot quote is refused. */
function quoted(path: string): string {
  if (/["\\\n]/.test(path)) {
    throw new Error(`${path}: a path with a quote, a backslash or a line break cannot be given to security`);
  } else {
    return `"${path}"`;
  }
}

/** One command of `security`, its line on stdin (its passwords never on a command line); throws its failure. */
async function security(run: SystemRun, line: string, what: string): Promise<string> {
  const done = await run(SECURITY, ["-i"], `${line}\n`);
  if (done.code !== 0 || /returned -?\d+/.test(done.stderr)) {
    throw new Error(`${what}: ${done.stderr.trim() || `security exited with ${done.code}`}`);
  } else {
    return done.stdout;
  }
}

/** A command of the system that must succeed: its stdout, else its failure thrown. */
async function must(run: SystemRun, command: string, args: string[], what: string, input?: string): Promise<string> {
  const done = await run(command, args, input);
  if (done.code !== 0) {
    throw new Error(`${what}: ${done.stderr.trim() || `${command} exited with ${done.code}`}`);
  } else {
    return done.stdout;
  }
}

/** The keychain opened with its password: codesign uses its key without asking. */
export async function unlockSigning(place: SigningPlace, run: SystemRun, password: string): Promise<void> {
  await security(run, `unlock-keychain -p ${password} ${quoted(place.keychain)}`, `${place.keychain} does not open with ${place.password}`);
}

/** The certificate in the keychain: its SHA-1. */
async function certificateOf(place: SigningPlace, run: SystemRun): Promise<string> {
  const found = await run(SECURITY, ["find-certificate", "-c", CERTIFICATE_NAME, "-Z", place.keychain]);
  const sha1 = /SHA-1 hash:\s*([0-9A-F]{40})/i.exec(found.stdout)?.[1];
  if (found.code !== 0 || sha1 === undefined) {
    throw new Error(`${place.keychain} holds no "${CERTIFICATE_NAME}" certificate: ${found.stderr.trim()}`);
  } else {
    return sha1.toUpperCase();
  }
}

/**
 * harness's signing ready: made when neither of its files is there, else opened and its
 * certificate found. Throws why it cannot be made or used — one file without the other is never
 * made again over (the operator's to look at: a new certificate means permissions granted again).
 */
export async function ensureSigning(place: SigningPlace, run: SystemRun, openssl: string | undefined, readPassword: () => string): Promise<{ signing: Signing; outcome: "made" | "current" }> {
  const keychain = existsSync(place.keychain);
  const password = existsSync(place.password);
  if (keychain && password) {
    await unlockSigning(place, run, readPassword().trim());
    // a signing cut short between joining the list and leaving it left ours there: taken off at the next opening
    await leaveSearchList(run, place.keychain);
    return { signing: { keychain: place.keychain, certificate: await certificateOf(place, run) }, outcome: "current" };
  } else if (keychain || password) {
    throw new Error(`${keychain ? place.keychain : place.password} is there without ${keychain ? place.password : place.keychain}: harness makes neither again over it (move both away for a new certificate, and grant Harness's permissions again)`);
  } else if (openssl === undefined) {
    throw new Error("this bundle carries no openssl: harness cannot make its signing");
  } else {
    await makeSigning(place, run, openssl);
    return { signing: { keychain: place.keychain, certificate: await certificateOf(place, run) }, outcome: "made" };
  }
}

/**
 * The keychain, its password and the certificate in it; the private key nowhere else. A making cut
 * short leaves nothing (no certificate of it was ever used): the next one starts afresh.
 */
async function makeSigning(place: SigningPlace, run: SystemRun, openssl: string): Promise<void> {
  mkdirSync(place.dir, { recursive: true, mode: 0o700 });
  chmodSync(place.dir, 0o700);
  try {
    await makeIdentity(place, run, openssl);
  } catch (error) {
    if (existsSync(place.keychain)) {
      await run(SECURITY, ["delete-keychain", place.keychain]);
    } else {
      // not made yet
    }
    rmSync(place.keychain, { force: true });
    rmSync(place.password, { force: true });
    throw error;
  }
}

async function makeIdentity(place: SigningPlace, run: SystemRun, openssl: string): Promise<void> {
  const password = randomBytes(24).toString("base64");
  writeAtomic(place.password, `${password}\n`, 0o600);
  await security(run, `create-keychain -p ${password} ${quoted(place.keychain)}`, "creating the signing keychain");
  chmodSync(place.keychain, 0o600);
  await leaveSearchList(run, place.keychain);
  // no timeout, no lock at sleep: it stays open for a switch at any time
  await must(run, SECURITY, ["set-keychain-settings", place.keychain], "the signing keychain's settings");
  await unlockSigning(place, run, password);

  const scratch = mkdtempSync(join(place.dir, ".making-"));
  try {
    const key = join(scratch, "key.pem");
    const certificate = join(scratch, "certificate.pem");
    const identity = join(scratch, "identity.p12");
    const transfer = randomBytes(18).toString("hex");
    await must(
      run,
      openssl,
      ["req", "-x509", "-newkey", "rsa:3072", "-nodes", "-days", "36500", "-subj", `/CN=${CERTIFICATE_NAME}`, "-addext", "basicConstraints=critical,CA:false", "-addext", "keyUsage=critical,digitalSignature", "-addext", "extendedKeyUsage=critical,codeSigning", "-keyout", key, "-out", certificate],
      "making the certificate",
    );
    try {
      // the legacy format: the one `security import` reads
      await must(run, openssl, ["pkcs12", "-export", "-legacy", "-inkey", key, "-in", certificate, "-out", identity, "-passout", "stdin"], "packing the certificate", `${transfer}\n`);
    } finally {
      rmSync(key, { force: true });
    }
    await security(run, `import ${quoted(identity)} -k ${quoted(place.keychain)} -P ${transfer} -T /usr/bin/codesign`, "importing the certificate");
    // codesign uses the key without a dialog
    await security(run, `set-key-partition-list -S apple-tool:,apple: -s -k ${password} ${quoted(place.keychain)}`, "letting codesign use the key");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The user's keychains' search list, in its order (`security list-keychains` quotes each path). */
async function searchList(run: SystemRun): Promise<string[]> {
  const listed = await must(run, SECURITY, ["list-keychains", "-d", "user"], "the keychains' search list");
  return [...listed.matchAll(/"([^"]+)"/g)].map((match) => match[1] as string);
}

/**
 * The user's search list without harness's keychain (`create-keychain` may add it, a signing adds it
 * for a while): nothing else finds or asks for it. The list is read again just before (`-s` replaces
 * it whole): every other entry stays, in its order.
 */
async function leaveSearchList(run: SystemRun, keychain: string): Promise<void> {
  const keychains = await searchList(run);
  if (keychains.includes(keychain)) {
    await must(run, SECURITY, ["list-keychains", "-d", "user", "-s", ...keychains.filter((path) => path !== keychain)], "the keychains' search list");
  } else {
    // not in it
  }
}

/** harness's keychain at the end of the user's search list (the login keychain stays first). */
async function joinSearchList(run: SystemRun, keychain: string): Promise<void> {
  const keychains = await searchList(run);
  if (keychains.includes(keychain)) {
    // left there by a signing cut short: taken off after this one
  } else {
    await must(run, SECURITY, ["list-keychains", "-d", "user", "-s", ...keychains, keychain], "the keychains' search list");
  }
}

/**
 * codesign's two steps on an app's copy: its nested kitty with the app's identifier first, then the
 * bundle, whose identifier is its Info.plist's (no --deep: it would sign kitty again under a name of
 * its own). "no identity" when codesign does not find harness's identity; any other failure thrown.
 */
async function codesignApp(run: SystemRun, signing: Signing, app: string, identifier: string): Promise<"signed" | "no identity"> {
  const sign = ["--force", "--timestamp=none", "--keychain", signing.keychain, "--sign", signing.certificate];
  const steps: [string[], string][] = [
    [[...sign, "-i", identifier, join(app, "Contents", "MacOS", "kitty")], "signing Harness.app's kitty"],
    [[...sign, app], "signing Harness.app"],
  ];
  for (const [args, what] of steps) {
    const done = await run(CODESIGN, args);
    if (done.code === 0) {
      // signed
    } else if (/no identity found/.test(done.stderr)) {
      return "no identity";
    } else {
      throw new Error(`${what}: ${done.stderr.trim() || `${CODESIGN} exited with ${done.code}`}`);
    }
  }
  return "signed";
}

/**
 * Signs an app's copy, its Info.plist's identifier written before. Off the search list first; when
 * codesign finds no identity there (macOS 26), with harness's keychain joined to the list for this
 * signing alone, and taken off it after, whatever the signing came to. Called under the home's
 * apps.lock, as all signing is (apps.ts ensureApps): one signing never takes the keychain off the
 * list while another signs. A signing cut short between the two leaves it there until the next
 * opening of the signing (ensureSigning).
 */
export async function signApp(run: SystemRun, signing: Signing, app: string, identifier: string): Promise<void> {
  if ((await codesignApp(run, signing, app, identifier)) === "signed") {
    // found off the list
  } else {
    await joinSearchList(run, signing.keychain);
    const retried = await codesignApp(run, signing, app, identifier).then(
      (outcome) => ({ outcome }),
      (error: unknown) => ({ error }),
    );
    const left = await leaveSearchList(run, signing.keychain).then(
      () => undefined,
      (error: unknown) => error,
    );
    let failed: string | undefined;
    if ("error" in retried) {
      failed = messageOf(retried.error);
    } else if (retried.outcome === "no identity") {
      failed = `signing Harness.app: codesign finds no identity ${signing.certificate}, also with ${signing.keychain} in the search list`;
    } else {
      failed = undefined;
    }
    if (left !== undefined) {
      const stays = `${signing.keychain} stays in the search list until the next opening: ${messageOf(left)}`;
      throw new Error(failed !== undefined ? `${failed}; and ${stays}` : stays);
    } else if (failed !== undefined) {
      throw new Error(failed);
    } else {
      // signed with the keychain in the list, which it left
    }
  }
}

/** Whether an app's copy satisfies harness's requirement, its kitty too: undefined, else why not. */
export async function verifyApp(run: SystemRun, signing: Signing, app: string, identifier: string): Promise<string | undefined> {
  const requirement = appRequirement(signing, identifier);
  for (const path of [app, join(app, "Contents", "MacOS", "kitty")]) {
    const checked = await run(CODESIGN, ["--verify", "--deep", "-R", requirement, path]);
    if (checked.code !== 0) {
      return `${path}: ${checked.stderr.trim()}`;
    } else {
      // satisfies it
    }
  }
  return undefined;
}
