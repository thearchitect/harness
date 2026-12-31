/**
 * harness among the system's apps, with the system's commands faked. The system's browser of
 * harness: placed by the hub's start (macOS: the bundle's app copied, naming the harness it runs,
 * registered; Linux: a desktop entry) and kept current, asked to be the default only by its
 * command. The Harness app: on macOS harness's signing made once and opened after, the bundle's app
 * copied, configured, signed, checked and swapped in — never an unsigned copy, a failure leaving the
 * placed one as it was; on Linux a desktop entry running the bundle's harness-open; none in a bundle
 * without it. The placed copies carry the identifiers of the place (a test's here), written before
 * Harness.app is signed; a copy with another identifier is not current. A system's command that
 * ends without reading what it is given is no failure.
 */

import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { browserAppPath, browserAppPlace, browserIcon, desktopEntry, ensureApps, ensureBrowserApp, harnessAppOf, harnessDesktopEntry, makeDefaultBrowser, missingHarnessApp, systemRun, type BrowserAppPlace, type SystemRun } from "./apps.ts";
import { appIdentifier, browserIdentifier } from "./macos-signing.ts";
import { TEST_IDENTIFIERS, TEST_IDENTIFIERS_ENV } from "#testkit/stand/app-identifiers.ts";

type Ran = { code: number; stdout: string; stderr: string };

/**
 * `plutil`, standing in: an Info.plist here is `key=value` lines (a store's `<plist/>` has none);
 * `-replace <key> -string <value>` sets one, `-extract <key> raw -o -` prints one or fails.
 */
function fakePlutil(args: string[]): Ran {
  const file = args.at(-1) ?? "";
  const lines = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.includes("="));
  const key = args[1] ?? "";
  const line = lines.find((each) => each.startsWith(`${key}=`));
  if (args[0] === "-replace") {
    writeFileSync(file, [...lines.filter((each) => each !== line), `${key}=${args[3] ?? ""}`].join("\n"));
    return { code: 0, stdout: "", stderr: "" };
  } else if (args[0] === "-extract" && line !== undefined) {
    return { code: 0, stdout: `${line.slice(key.length + 1)}\n`, stderr: "" };
  } else {
    return { code: 1, stdout: "", stderr: `${file}: Could not extract value, error: No value at that key path or invalid key path: ${key}` };
  }
}

/** The identifier a fake Info.plist carries, if any. */
function identifierIn(app: string): string | undefined {
  const read = fakePlutil(["-extract", "CFBundleIdentifier", "raw", "-o", "-", join(app, "Contents", "Info.plist")]);
  return read.code === 0 ? read.stdout.trim() : undefined;
}

/** A bundle's app as the store has it: its program, its plist, its icon in Resources; all read-only. */
function storeApp(root: string, name: string): string {
  const app = join(root, name, "Harness Browser.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(app, "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(app, "Contents", "MacOS", "harness-browser"), "#!/bin/sh\n");
  writeFileSync(join(app, "Contents", "Resources", "app.icns"), "icns");
  readOnly(app);
  return app;
}

/** Read-only through and through, as the store leaves its files. */
function readOnly(path: string): void {
  if (statSync(path).isDirectory()) {
    for (const child of readdirSync(path)) {
      readOnly(join(path, child));
    }
    chmodSync(path, 0o555);
  } else {
    chmodSync(path, 0o444);
  }
}

function macPlace(root: string, source: string, executable: string | undefined): BrowserAppPlace & { ran: string[][] } {
  const ran: string[][] = [];
  return {
    platform: "darwin",
    home: join(root, "home"),
    harnessHome: join(root, "harness"),
    source,
    ...(executable !== undefined ? { executable } : {}),
    identifiers: TEST_IDENTIFIERS,
    ran,
    run: async (command, args) => {
      const name = command.split("/").pop() ?? command;
      ran.push([name, ...args]);
      return name === "plutil" ? fakePlutil(args) : { code: 0, stdout: "Harness Browser is the default web browser\n", stderr: "" };
    },
  };
}

test("a system's command that ends without reading its stdin: its end is the run's, the input's EPIPE no failure", async () => {
  // more than a pipe holds: its writing is still under way when the command, which never reads it, has ended
  const input = "x".repeat(4 * 1024 * 1024);
  const failed = await systemRun(process.execPath, ["-e", "process.exit(3)"], input);
  assert.equal(failed.code, 3, "its own end");
  assert.match(failed.stderr, /^Command failed: /, "its failure as the run tells one with no output of its own");
  assert.deepEqual(await systemRun(process.execPath, ["-e", ""], input), { code: 0, stdout: "", stderr: "" });
});

test("the placed copies' identifiers: the real ones, but a test's or a stand's, set by its environment", () => {
  assert.deepEqual(browserAppPlace({ HOME: "/home/u" }).identifiers, { app: "io.github.thearchitect.harness.app", browser: "io.github.thearchitect.harness.browser" });
  assert.equal(browserAppPlace({ HOME: "/home/u", HARNESS_MACOS_APP_ID: "" }).identifiers.app, "io.github.thearchitect.harness.app", "an empty variable is none");
  assert.deepEqual(browserAppPlace({ HOME: "/home/u", ...TEST_IDENTIFIERS_ENV }).identifiers, TEST_IDENTIFIERS);
});

test("macOS: the bundle's app copied to ~/Applications, naming the harness it runs, registered; asked to be the default", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const place = macPlace(root, storeApp(root, "one"), "/profile/bin/harness");
  const asked = await makeDefaultBrowser(place);
  const path = join(root, "home", "Applications", "Harness Browser.app");
  assert.equal(browserAppPath(place), path);
  assert.deepEqual(asked, { ok: true, text: "Harness Browser is the default web browser" });
  assert.equal(readlinkSync(join(path, "Contents", "Resources", "harness")), "/profile/bin/harness");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), place.source);
  assert.equal(readFileSync(join(path, "Contents", "Resources", "app.icns"), "utf8"), "icns", "the bundle's resources with harness's own beside them");
  assert.equal(identifierIn(path), TEST_IDENTIFIERS.browser, "the place's identifier, never the bundle's");
  assert.deepEqual(place.ran, [
    ["plutil", "-replace", "CFBundleIdentifier", "-string", TEST_IDENTIFIERS.browser, join(root, "home", "Applications", ".Harness Browser.app.next", "Contents", "Info.plist")],
    ["lsregister", "-f", path],
    ["harness-browser", "--set-default"],
  ]);
  assert.ok(!existsSync(join(root, "home", "Applications", ".Harness Browser.app.next")), "nothing left beside it");
});

test("macOS: the hub's start places it, registered, not the default; keeps it current; a checkout's hub leaves it", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const path = join(root, "home", "Applications", "Harness Browser.app");
  const first = macPlace(root, storeApp(root, "one"), "/profile/bin/harness");
  assert.equal(await ensureBrowserApp(first), "placed");
  assert.equal(readlinkSync(join(path, "Contents", "Resources", "harness")), "/profile/bin/harness");
  assert.deepEqual(
    first.ran.filter((run) => run[0] !== "plutil"),
    [["lsregister", "-f", path]],
    "registered, never asked to be the default",
  );

  first.ran.length = 0;
  assert.equal(await ensureBrowserApp(first), "current");
  assert.deepEqual(first.ran, [["plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", join(path, "Contents", "Info.plist")]], "a current one is left as it is: its identifier read");
  // another identifier (a copy an earlier harness placed with the bundle's own): made again with the place's
  assert.equal(await ensureBrowserApp({ ...first, identifiers: { ...TEST_IDENTIFIERS, browser: "io.github.thearchitect.harness.browser.other" } }), "refreshed");
  assert.equal(identifierIn(path), "io.github.thearchitect.harness.browser.other");
  assert.equal(await ensureBrowserApp(first), "refreshed");
  assert.equal(await ensureBrowserApp(first), "current");
  // an update: another bundle's app, another harness
  const updated = macPlace(root, storeApp(root, "two"), "/profile/bin/harness");
  assert.equal(await ensureBrowserApp(updated), "refreshed");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), updated.source);
  assert.equal(await ensureBrowserApp(macPlace(root, updated.source ?? "", "/other/bin/harness")), "refreshed");
  assert.equal(readlinkSync(join(path, "Contents", "Resources", "harness")), "/other/bin/harness");
  // a checkout's hub (no launcher): what is placed stays
  assert.equal(await ensureBrowserApp(macPlace(root, storeApp(root, "three"), undefined)), "none");
  assert.equal(readFileSync(join(path, "Contents", "Resources", "source"), "utf8"), updated.source);
});

test("macOS: what a failed attempt left beside it, read-only as the store's, is removed by the next; an attempt that fails leaves nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const applications = join(root, "home", "Applications");
  const next = join(applications, ".Harness Browser.app.next");
  // what an earlier harness left: the store's Resources copied read-only, its link refused there
  mkdirSync(join(next, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(next, "Contents", "Resources", "app.icns"), "icns");
  readOnly(join(next, "Contents", "Resources"));
  const place = macPlace(root, storeApp(root, "one"), "/profile/bin/harness");
  assert.equal(await ensureBrowserApp(place), "placed");
  assert.ok(!existsSync(next), "nothing left beside it");

  // an attempt that fails half way (a bundle's app holding a file where harness puts its link): the placed one stays, nothing beside it
  const broken = join(root, "broken", "Harness Browser.app");
  mkdirSync(join(broken, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(broken, "Contents", "Resources", "app.icns"), "icns");
  writeFileSync(join(broken, "Contents", "Resources", "harness"), "not a link");
  readOnly(broken);
  await assert.rejects(ensureBrowserApp(macPlace(root, broken, "/profile/bin/harness")), /EEXIST/);
  assert.ok(!existsSync(next), "its copy removed");
  assert.equal(readFileSync(join(applications, "Harness Browser.app", "Contents", "Resources", "source"), "utf8"), place.source, "the placed one as it was");
});

/** What a launcher runs for an entry's Exec line (the Desktop Entry spec: %u is the link, or left out). */
function launched(entry: string, url: string | undefined): string[] {
  const exec = /^Exec=(.*)$/m.exec(entry)?.[1] ?? "";
  const words = exec.match(/"[^"]*"|\S+/g) ?? [];
  return words.flatMap((word) => (word === "%u" ? (url !== undefined ? [url] : []) : [word.startsWith('"') ? (JSON.parse(word) as string) : word]));
}

test("Linux: a desktop entry a launcher shows: with a link it opens it, without one it opens the browser", () => {
  const entry = desktopEntry("/a b/harness", undefined);
  assert.deepEqual(launched(entry, "https://example.com/"), ["/a b/harness", "browser", "run", "https://example.com/"]);
  assert.deepEqual(launched(entry, undefined), ["/a b/harness", "browser", "run"]);
  assert.doesNotMatch(entry, /NoDisplay/);
  assert.match(entry, /^Categories=Network;WebBrowser;$/m);
  assert.match(entry, /^Icon=web-browser$/m, "no icon of its browser: the theme's");
  assert.match(desktopEntry("/h", "/store/chromium/share/icons/hicolor/256x256/apps/chromium.png"), /^Icon=\/store\/chromium\/share\/icons\/hicolor\/256x256\/apps\/chromium\.png$/m);
});

test("Linux: the icon is the browser's own, found through its executable's real path, the largest there is; none without one", () => {
  const root = mkdtempSync(join(tmpdir(), "browser-icon-"));
  const browser = join(root, "store", "chromium");
  mkdirSync(join(browser, "bin"), { recursive: true });
  writeFileSync(join(browser, "bin", "chromium"), "#!/bin/sh\n");
  for (const size of ["48x48", "128x128"]) {
    mkdirSync(join(browser, "share", "icons", "hicolor", size, "apps"), { recursive: true });
    writeFileSync(join(browser, "share", "icons", "hicolor", size, "apps", "chromium.png"), "png");
  }
  // the system profile's link to it, as HARNESS_BROWSER names it
  mkdirSync(join(root, "profile", "bin"), { recursive: true });
  symlinkSync(join(browser, "bin", "chromium"), join(root, "profile", "bin", "chromium"));
  assert.equal(browserIcon(join(root, "profile", "bin", "chromium")), join(realpathSync(browser), "share", "icons", "hicolor", "128x128", "apps", "chromium.png"));
  assert.equal(browserIcon(join(root, "nowhere")), undefined);
  mkdirSync(join(root, "bare", "bin"), { recursive: true });
  writeFileSync(join(root, "bare", "bin", "chrome"), "");
  assert.equal(browserIcon(join(root, "bare", "bin", "chrome")), undefined);
});

test("Linux: a desktop entry running the harness, made the default by xdg-settings", async () => {
  const root = mkdtempSync(join(tmpdir(), "browser-app-"));
  const ran: string[][] = [];
  const place: BrowserAppPlace = {
    platform: "linux",
    home: join(root, "home"),
    harnessHome: join(root, "harness"),
    dataHome: join(root, "data"),
    executable: "/home/u/.nix-profile/bin/harness",
    identifiers: TEST_IDENTIFIERS,
    run: async (command, args) => {
      ran.push([command, ...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
  };
  const asked = await makeDefaultBrowser(place);
  assert.equal(asked.ok, true);
  const path = join(root, "data", "applications", "harness-browser.desktop");
  assert.equal(readFileSync(path, "utf8"), desktopEntry("/home/u/.nix-profile/bin/harness", undefined));
  assert.deepEqual(ran, [["xdg-settings", "set", "default-web-browser", "harness-browser.desktop"]]);
  assert.equal(await ensureBrowserApp(place), "current");
  assert.equal(await ensureBrowserApp({ ...place, executable: "/other/harness" }), "refreshed");
  assert.match(readFileSync(path, "utf8"), /Exec="\/other\/harness"/);
  // another browser (an update: its store path): its icon
  assert.equal(await ensureBrowserApp({ ...place, executable: "/other/harness", icon: "/new/chromium.png" }), "refreshed");
  assert.match(readFileSync(path, "utf8"), /^Icon=\/new\/chromium\.png$/m);
});

/**
 * A desktop bundle as the store has it: `bin/harness`; a Harness.app of its own executables (Harness,
 * kitty) and links into kitty (kitten), its kitty configuration; the icon; a profile's link to its
 * harness.
 */
function desktopBundle(root: string, name: string): { executable: string; bundle: string } {
  const bundle = join(root, "store", name);
  const kitty = join(root, "store", "kitty", "kitty.app");
  mkdirSync(join(kitty, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(kitty, "Contents", "MacOS", "kitten"), "#!/bin/sh\n");
  const app = bundleApp(bundle);
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(app, "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(app, "Contents", "MacOS", "Harness Launcher"), `harness of ${name}`);
  writeFileSync(join(app, "Contents", "MacOS", "kitty"), `kitty of ${name}`);
  symlinkSync(join(kitty, "Contents", "MacOS", "kitten"), join(app, "Contents", "MacOS", "kitten"));
  writeFileSync(join(app, "Contents", "Resources", "Harness.icns"), "icns");
  mkdirSync(join(bundle, "share", "harness", "macos", "kitty-config"), { recursive: true });
  writeFileSync(join(bundle, "share", "harness", "macos", "kitty-config", "kitty.conf"), "");
  mkdirSync(join(bundle, "bin"), { recursive: true });
  writeFileSync(join(bundle, "bin", "harness"), "#!/bin/sh\n");
  writeFileSync(join(bundle, "bin", "harness-open"), "#!/bin/sh\n");
  mkdirSync(join(bundle, "share", "icons", "hicolor", "256x256", "apps"), { recursive: true });
  writeFileSync(join(bundle, "share", "icons", "hicolor", "256x256", "apps", "harness.png"), "png");
  readOnly(bundle);
  // the profile: links to the bundle's commands
  const profile = join(root, "profile", "bin");
  mkdirSync(profile, { recursive: true });
  for (const command of ["harness", "harness-open"]) {
    symlinkSync(join(bundle, "bin", command), join(profile, command));
  }
  return { executable: join(profile, "harness"), bundle };
}

/** Where a bundle keeps its Harness.app: no `Applications/` of its own, which a profile's manager would copy. */
function bundleApp(bundle: string): string {
  return join(bundle, "share", "harness", "macos", "Harness.app");
}

/**
 * macOS's commands, standing in: `security` keeps keychains as JSON files (their password, their
 * certificate) and takes its passwords on stdin only; `openssl` writes the files it is asked for;
 * `codesign` records a signature in the bundle (`_CodeSignature/`: the certificate, kitty's
 * identifier given, the bundle's read from its Info.plist), checked against the requirement and the
 * identifier it names; `plutil` sets and reads a value (fakePlutil); `Harness Launcher --swap`
 * exchanges two directories; `lsregister` registers. Every call recorded, with what it was given on
 * stdin. The user's search list: the login keychain under `root`; with `listNeeded`, codesign finds
 * no identity in a keychain off it (macOS 26).
 */
function fakeMac(root: string): { run: SystemRun; ran: { command: string; args: string[]; input?: string }[]; searchList: string[]; failVerify: boolean; listNeeded: boolean; certificates: number } {
  const fake = { ran: [] as { command: string; args: string[]; input?: string }[], searchList: [join(root, "login.keychain-db")], failVerify: false, listNeeded: false, certificates: 0, run: undefined as unknown as SystemRun };
  const ok = (stdout = ""): { code: number; stdout: string; stderr: string } => ({ code: 0, stdout, stderr: "" });
  const fail = (stderr: string): { code: number; stdout: string; stderr: string } => ({ code: 1, stdout: "", stderr });
  const keychain = (path: string): { password: string; certificate?: string } => JSON.parse(readFileSync(path, "utf8")) as { password: string; certificate?: string };
  const signature = (app: string): string => join(app, "Contents", "_CodeSignature");
  fake.run = async (command, args, input) => {
    fake.ran.push({ command: command.split("/").pop() ?? command, args, ...(input !== undefined ? { input } : {}) });
    const name = command.split("/").pop();
    if (name === "security" && args[0] === "-i") {
      const words = (input ?? "").trim().match(/"[^"]*"|\S+/g)?.map((word) => word.replace(/^"|"$/g, "")) ?? [];
      const at = (flag: string): string => words[words.indexOf(flag) + 1] ?? "";
      const path = words.at(-1) ?? "";
      if (words[0] === "create-keychain") {
        writeFileSync(path, JSON.stringify({ password: at("-p") }));
        fake.searchList.push(path);
        return ok();
      } else if (words[0] === "unlock-keychain") {
        return existsSync(path) && keychain(path).password === at("-p") ? ok() : { code: 50, stdout: "", stderr: "security: SecKeychainUnlock: The user name or passphrase you entered is not correct.\nunlock-keychain: returned -25293\n" };
      } else if (words[0] === "import") {
        const target = at("-k");
        assert.ok(existsSync(words[1] ?? ""), "the identity it imports");
        fake.certificates += 1;
        writeFileSync(target, JSON.stringify({ ...keychain(target), certificate: String(fake.certificates).repeat(40).slice(0, 40) }));
        return ok("1 identity imported.\n");
      } else if (words[0] === "set-key-partition-list") {
        return keychain(path).password === at("-k") ? ok() : fail("set-key-partition-list: returned -25293");
      } else {
        return fail(`unknown: ${words[0]}`);
      }
    } else if (name === "security" && args[0] === "list-keychains") {
      if (args.includes("-s")) {
        fake.searchList = args.slice(args.indexOf("-s") + 1);
        return ok();
      } else {
        return ok(fake.searchList.map((path) => `    "${path}"\n`).join(""));
      }
    } else if (name === "security" && args[0] === "find-certificate") {
      const certificate = keychain(args.at(-1) ?? "").certificate;
      return certificate !== undefined ? ok(`SHA-1 hash: ${certificate}\nkeychain: "${args.at(-1)}"\n`) : fail("security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.");
    } else if (name === "security") {
      return ok(); // set-keychain-settings, delete-keychain
    } else if (name === "openssl") {
      for (const flag of ["-keyout", "-out"]) {
        const index = args.indexOf(flag);
        if (index >= 0) {
          writeFileSync(args[index + 1] ?? "", flag);
        } else {
          // not asked for
        }
      }
      return ok();
    } else if (name === "codesign" && args[0] === "--force" && fake.listNeeded && !fake.searchList.includes(args[args.indexOf("--keychain") + 1] ?? "")) {
      return fail(`${args[args.indexOf("--sign") + 1]}: no identity found`);
    } else if (name === "codesign" && args[0] === "--force") {
      const path = args.at(-1) ?? "";
      const certificate = args[args.indexOf("--sign") + 1] ?? "";
      const app = path.endsWith("/Contents/MacOS/kitty") ? dirname(dirname(dirname(path))) : path;
      mkdirSync(signature(app), { recursive: true });
      const identifier = args.includes("-i") ? args[args.indexOf("-i") + 1] : identifierIn(app);
      writeFileSync(join(signature(app), path === app ? "app" : "kitty"), `${certificate} ${identifier ?? ""}`);
      return ok();
    } else if (name === "codesign" && args[0] === "--verify") {
      const path = args.at(-1) ?? "";
      const app = path.endsWith("/Contents/MacOS/kitty") ? dirname(dirname(dirname(path))) : path;
      const requirement = args[args.indexOf("-R") + 1] ?? "";
      const certificate = /H"([0-9A-F]+)"/.exec(requirement)?.[1];
      const identifier = /identifier "([^"]+)"/.exec(requirement)?.[1];
      const kitty = existsSync(join(signature(app), "kitty")) ? readFileSync(join(signature(app), "kitty"), "utf8") : "";
      const whole = existsSync(join(signature(app), "app")) ? readFileSync(join(signature(app), "app"), "utf8") : "";
      const satisfied = kitty === `${certificate} ${identifier}` && whole === `${certificate} ${identifier}`;
      return !fake.failVerify && satisfied ? ok() : fail(`${path}: does not satisfy its designated Requirement`);
    } else if (name === "plutil") {
      return fakePlutil(args);
    } else if (name === "Harness Launcher" && args[0] === "--swap") {
      const [a, b] = [args[1] ?? "", args[2] ?? ""];
      renameSync(a, `${a}.swapping`);
      renameSync(b, a);
      renameSync(`${a}.swapping`, b);
      return ok();
    } else if (name === "lsregister") {
      return ok();
    } else {
      return fail(`not faked: ${command}`);
    }
  };
  return fake;
}

/** A macOS place for the Harness app: the bundle's, the fake system. */
function harnessPlace(root: string, executable: string, fake: { run: SystemRun }): BrowserAppPlace {
  const harness = harnessAppOf("darwin", executable);
  const browser = join(root, "browser", "Harness Browser.app");
  return { ...macPlace(root, existsSync(browser) ? browser : storeApp(root, "browser"), executable), ...(harness !== undefined ? { harness } : {}), openssl: "/store/openssl/bin/openssl", run: fake.run };
}

test("macOS: harness's signing made once — a keychain of its own off the search list, its password in a 0600 file and on stdin only, the key left nowhere — then opened as it was", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const { executable } = desktopBundle(root, "one");
  const fake = fakeMac(root);
  const place = harnessPlace(root, executable, fake);
  const macos = join(root, "harness", "macos");
  assert.equal((await ensureApps(place)).signing, "made");
  assert.equal(statSync(macos).mode & 0o777, 0o700);
  assert.equal(statSync(join(macos, "signing.password")).mode & 0o777, 0o600);
  assert.equal(statSync(join(macos, "signing.keychain-db")).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(macos).sort(), ["kitty-config", "signing.keychain-db", "signing.password"], "the key and the certificate's files gone");
  assert.deepEqual(fake.searchList, [join(root, "login.keychain-db")], "not in the search list");
  const password = readFileSync(join(macos, "signing.password"), "utf8").trim();
  assert.equal(Buffer.from(password, "base64").length, 24);
  assert.ok(
    fake.ran.every((run) => !run.args.some((arg) => arg.includes(password))),
    "the password never on a command line",
  );
  const req = fake.ran.find((run) => run.command === "openssl" && run.args[0] === "req")?.args ?? [];
  assert.deepEqual(req.slice(0, 9), ["req", "-x509", "-newkey", "rsa:3072", "-nodes", "-days", "36500", "-subj", "/CN=harness code signing"]);
  assert.ok(fake.ran.some((run) => run.command === "security" && (run.input ?? "").startsWith("import ") && run.input?.includes("-T /usr/bin/codesign")));
  assert.ok(fake.ran.some((run) => run.command === "security" && run.input === `set-key-partition-list -S apple-tool:,apple: -s -k ${password} "${join(macos, "signing.keychain-db")}"\n`));

  fake.ran.length = 0;
  assert.equal((await ensureApps(place)).signing, "current");
  assert.ok(!fake.ran.some((run) => run.command === "openssl" || (run.input ?? "").startsWith("create-keychain")), "made once");
  assert.equal(fake.certificates, 1);
});

test("macOS: Harness.app copied with its own executables, configured for this user, signed, checked, registered; current while its mark and signature hold; refreshed by an update or a new certificate; none in a bundle without it", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const { executable, bundle } = desktopBundle(root, "one");
  const harness = harnessAppOf("darwin", executable);
  assert.deepEqual(harness, { app: realpathSync(bundleApp(bundle)), kittyConfig: realpathSync(join(bundle, "share", "harness", "macos", "kitty-config")) });
  const fake = fakeMac(root);
  const place = harnessPlace(root, executable, fake);
  const path = join(root, "home", "Applications", "Harness.app");
  const link = join(root, "harness", "macos", "kitty-config");
  assert.deepEqual(await ensureApps(place), { signing: "made", harness: "placed", browser: "placed", kittyConfig: "placed" });
  assert.ok(lstatSync(join(path, "Contents", "MacOS", "Harness Launcher")).isFile() && lstatSync(join(path, "Contents", "MacOS", "kitty")).isFile(), "its executables real copies");
  assert.equal(readFileSync(join(path, "Contents", "MacOS", "kitty"), "utf8"), "kitty of one");
  assert.ok(lstatSync(join(path, "Contents", "MacOS", "kitten")).isSymbolicLink(), "kitten stays a link");
  assert.equal(readFileSync(join(path, "Contents", "Info.plist"), "utf8"), `LSEnvironment.KITTY_CONFIG_DIRECTORY=${link}\nCFBundleIdentifier=${TEST_IDENTIFIERS.app}`);
  assert.equal(readFileSync(join(path, "Contents", "_CodeSignature", "app"), "utf8").split(" ")[1], TEST_IDENTIFIERS.app, "its identifier written before the bundle is signed");
  assert.equal(readlinkSync(link), harness !== undefined && "app" in harness ? harness.kittyConfig : "");
  const keychain = JSON.parse(readFileSync(join(root, "harness", "macos", "signing.keychain-db"), "utf8")) as { certificate: string };
  const signs = fake.ran.filter((run) => run.command === "codesign" && run.args[0] === "--force");
  assert.deepEqual(
    signs.map((run) => run.args),
    [
      ["--force", "--timestamp=none", "--keychain", join(root, "harness", "macos", "signing.keychain-db"), "--sign", keychain.certificate, "-i", TEST_IDENTIFIERS.app, join(root, "home", "Applications", ".staging-Harness.app", "Contents", "MacOS", "kitty")],
      ["--force", "--timestamp=none", "--keychain", join(root, "harness", "macos", "signing.keychain-db"), "--sign", keychain.certificate, join(root, "home", "Applications", ".staging-Harness.app")],
    ],
    "kitty with the app's identifier, then the bundle without --deep",
  );
  assert.ok(fake.ran.some((run) => run.command === "codesign" && run.args.includes(`=identifier "${TEST_IDENTIFIERS.app}" and certificate leaf = H"${keychain.certificate}"`)), "checked against harness's requirement");
  assert.ok(fake.ran.some((run) => run.command === "lsregister" && run.args[1] === path), "registered");
  assert.ok(!fake.ran.some((run) => run.command === "Harness Launcher"), "nothing to swap with: moved in");
  assert.equal(readFileSync(join(root, "home", "Applications", ".Harness.app.source"), "utf8"), `${realpathSync(bundleApp(bundle))}\n${keychain.certificate}\n${link}\n`);
  assert.deepEqual(readdirSync(join(root, "home", "Applications")).sort(), [".Harness.app.source", "Harness Browser.app", "Harness.app"], "nothing left beside it");

  fake.ran.length = 0;
  assert.deepEqual(await ensureApps(place), { signing: "current", harness: "current", browser: "current", kittyConfig: "current" });
  assert.ok(!fake.ran.some((run) => run.command === "codesign" && run.args[0] === "--force"), "not signed again");

  // an update: another bundle — built beside it and swapped in at once
  const two = desktopBundle(join(root, "next"), "two");
  const updated = harnessPlace(root, two.executable, fake);
  fake.ran.length = 0;
  assert.equal((await ensureApps(updated)).harness, "refreshed");
  assert.equal(readFileSync(join(path, "Contents", "MacOS", "kitty"), "utf8"), "kitty of two");
  // the browser's copy names the new harness too: only Harness.app's own calls
  const order = fake.ran.filter((run) => run.command === "Harness Launcher" || (run.command === "lsregister" && run.args[1] === path)).map((run) => run.command);
  assert.deepEqual(order, ["Harness Launcher", "lsregister"], "swapped in, then registered");
  assert.deepEqual(fake.ran.find((run) => run.command === "Harness Launcher")?.args, ["--swap", join(root, "home", "Applications", ".staging-Harness.app"), path]);
  assert.ok(!existsSync(join(root, "home", "Applications", ".staging-Harness.app")), "the earlier build removed");

  // a placed copy whose signature no longer holds (an edited copy): made again, though its mark is the same
  rmSync(join(path, "Contents", "_CodeSignature", "kitty"));
  assert.equal((await ensureApps(updated)).harness, "refreshed");
  assert.equal((await ensureApps(updated)).harness, "current");

  // the same copy under the same identifier stays (an earlier harness's placing keeps its grants); another identifier makes it again
  const real = { app: appIdentifier({}), browser: browserIdentifier({}) };
  assert.equal((await ensureApps({ ...updated, identifiers: real })).harness, "refreshed");
  assert.equal(identifierIn(path), real.app);
  assert.equal((await ensureApps({ ...updated, identifiers: real })).harness, "current");
  assert.equal((await ensureApps(updated)).harness, "refreshed");
  assert.equal(identifierIn(path), TEST_IDENTIFIERS.app);

  // a server's bundle, or a checkout: no Harness app of its own, what is placed stays
  const bare = join(root, "bare");
  mkdirSync(join(bare, "bin"), { recursive: true });
  writeFileSync(join(bare, "bin", "harness"), "");
  assert.equal(harnessAppOf("darwin", join(bare, "bin", "harness")), undefined);
  assert.deepEqual(await ensureApps({ ...updated, harness: undefined }), { signing: "none", harness: "none", browser: "current", kittyConfig: "none" });
  assert.ok(existsSync(path));
});

// Two placings at once are two processes (the hub's start, `harness __apps`): apps.lock keeps them
// one after the other (packages/store/src/lock.test.ts proves the lock between processes; within one
// process it does not exclude), so each signing finds the list as the one before it left it.
test("macOS: where codesign finds no identity off the search list, each placing signs with ours in the list and off it after", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const one = desktopBundle(root, "one");
  const two = desktopBundle(join(root, "next"), "two");
  const fake = fakeMac(root);
  fake.listNeeded = true;
  const login = join(root, "login.keychain-db");
  const keychain = join(root, "harness", "macos", "signing.keychain-db");
  assert.equal((await ensureApps(harnessPlace(root, one.executable, fake))).harness, "placed");
  assert.equal((await ensureApps(harnessPlace(root, two.executable, fake))).harness, "refreshed");
  assert.equal(readFileSync(join(root, "home", "Applications", "Harness.app", "Contents", "MacOS", "kitty"), "utf8"), "kitty of two");
  const lists = fake.ran.filter((run) => run.command === "security" && run.args[0] === "list-keychains" && run.args.includes("-s")).map((run) => run.args.slice(run.args.indexOf("-s") + 1));
  // made (create-keychain adds it, taken off), then each signing joins and leaves in turn
  assert.deepEqual(lists, [[login], [login, keychain], [login], [login, keychain], [login]]);
  assert.deepEqual(fake.searchList, [login]);
});

test("macOS: a harness command without its bundle's Harness.app is told, naming where it looked; none to tell with the app beside it, or on Linux", () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  // the inner launcher's case: a harness alone in a bin/ of its own
  const bare = join(root, "bare");
  mkdirSync(join(bare, "bin"), { recursive: true });
  writeFileSync(join(bare, "bin", "harness"), "#!/bin/sh\n");
  const executable = join(bare, "bin", "harness");
  assert.equal(
    missingHarnessApp({ platform: "darwin", executable, ...optionalHarness(harnessAppOf("darwin", executable)) }),
    `${executable}: no Harness.app in its bundle (${join(realpathSync(bare), "share", "harness", "macos", "Harness.app")})`,
  );
  assert.equal(missingHarnessApp({ platform: "darwin", executable: join(root, "missing", "bin", "harness") }), `${join(root, "missing", "bin", "harness")}: no such command`);
  assert.match(missingHarnessApp({ platform: "darwin" }) ?? "", /^the harness command is not known here/);

  const desktop = desktopBundle(root, "one").executable;
  assert.equal(missingHarnessApp({ platform: "darwin", executable: desktop, ...optionalHarness(harnessAppOf("darwin", desktop)) }), undefined);
  assert.equal(missingHarnessApp({ platform: "linux", executable }), undefined);
});

/** A place's `harness`, when there is one. */
function optionalHarness(harness: ReturnType<typeof harnessAppOf>): { harness?: NonNullable<ReturnType<typeof harnessAppOf>> } {
  return harness !== undefined ? { harness } : {};
}

test("macOS: a signed copy that fails its check installs nothing — the placed copy and its mark stay, nothing beside it", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const { executable } = desktopBundle(root, "one");
  const fake = fakeMac(root);
  const place = harnessPlace(root, executable, fake);
  await ensureApps(place);
  const applications = join(root, "home", "Applications");
  const mark = readFileSync(join(applications, ".Harness.app.source"), "utf8");

  const two = desktopBundle(join(root, "next"), "two");
  fake.failVerify = true;
  const outcome = await ensureApps(harnessPlace(root, two.executable, fake));
  assert.match(typeof outcome.harness === "object" ? outcome.harness.failed : "", /does not satisfy harness's requirement/);
  assert.equal(outcome.kittyConfig, "skipped");
  assert.equal(readFileSync(join(applications, "Harness.app", "Contents", "MacOS", "kitty"), "utf8"), "kitty of one", "the placed copy as it was");
  assert.equal(readFileSync(join(applications, ".Harness.app.source"), "utf8"), mark);
  assert.ok(!existsSync(join(applications, ".staging-Harness.app")), "nothing beside it");

  // the first install failing: nothing placed at all
  const fresh = mkdtempSync(join(tmpdir(), "harness-app-"));
  const first = desktopBundle(fresh, "one");
  const failing = fakeMac(fresh);
  failing.failVerify = true;
  await ensureApps(harnessPlace(fresh, first.executable, failing));
  assert.ok(!existsSync(join(fresh, "home", "Applications", "Harness.app")), "never an unsigned copy");
});

test("macOS: a signing that cannot be used stops the chain — nothing placed, the rest skipped; one of its files without the other is never made over", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const { executable } = desktopBundle(root, "one");
  const fake = fakeMac(root);
  const place = harnessPlace(root, executable, fake);
  await ensureApps(place);
  const macos = join(root, "harness", "macos");
  const certificate = readFileSync(join(macos, "signing.keychain-db"), "utf8");

  // the password changed behind harness's back: the keychain does not open
  writeFileSync(join(macos, "signing.password"), "another\n");
  const two = desktopBundle(join(root, "next"), "two");
  const refused = await ensureApps(harnessPlace(root, two.executable, fake));
  assert.match(typeof refused.signing === "object" ? refused.signing.failed : "", /does not open with .*signing\.password/);
  assert.deepEqual([refused.harness, refused.browser, refused.kittyConfig], ["skipped", "skipped", "skipped"]);
  assert.equal(readFileSync(join(root, "home", "Applications", "Harness.app", "Contents", "MacOS", "kitty"), "utf8"), "kitty of one");

  // the password gone: the keychain is never made over
  rmSync(join(macos, "signing.password"));
  const alone = await ensureApps(place);
  assert.match(typeof alone.signing === "object" ? alone.signing.failed : "", /signing\.keychain-db is there without .*signing\.password/);
  assert.equal(readFileSync(join(macos, "signing.keychain-db"), "utf8"), certificate);

  // a bundle without openssl cannot make one
  const bare = mkdtempSync(join(tmpdir(), "harness-app-"));
  const first = desktopBundle(bare, "one");
  const outcome = await ensureApps({ ...harnessPlace(bare, first.executable, fakeMac(bare)), openssl: undefined });
  assert.match(typeof outcome.signing === "object" ? outcome.signing.failed : "", /no openssl/);
  assert.ok(!existsSync(join(bare, "home", "Applications", "Harness.app")));
});

test("Linux: the Harness app is a desktop entry running the profile's harness-open with the bundle's icon; current, refreshed by an update", async () => {
  const root = mkdtempSync(join(tmpdir(), "harness-app-"));
  const { executable, bundle } = desktopBundle(root, "one");
  const harness = harnessAppOf("linux", executable);
  const icon = join(realpathSync(bundle), "share", "icons", "hicolor", "256x256", "apps", "harness.png");
  assert.deepEqual(harness, { open: join(root, "profile", "bin", "harness-open"), icon });
  const place: BrowserAppPlace = { platform: "linux", home: join(root, "home"), harnessHome: join(root, "harness"), dataHome: join(root, "data"), executable, ...(harness !== undefined ? { harness } : {}), identifiers: TEST_IDENTIFIERS, run: async () => ({ code: 0, stdout: "", stderr: "" }) };
  assert.deepEqual(await ensureApps(place), { signing: "none", harness: "placed", browser: "placed", kittyConfig: "none" });
  const entry = readFileSync(join(root, "data", "applications", "harness.desktop"), "utf8");
  assert.equal(entry, harnessDesktopEntry(join(root, "profile", "bin", "harness-open"), icon));
  assert.deepEqual(launched(entry, undefined), [join(root, "profile", "bin", "harness-open")]);
  assert.match(entry, /^Name=Harness$/m);
  assert.match(entry, /^StartupWMClass=Harness$/m, "its windows: kitty's class as harness-open gives it");
  assert.doesNotMatch(entry, /NoDisplay/);
  assert.equal((await ensureApps(place)).harness, "current");
  assert.equal((await ensureApps({ ...place, harness: { open: join(root, "profile", "bin", "harness-open"), icon: "/new/harness.png" } })).harness, "refreshed");
});
