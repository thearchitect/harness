// Harness.app as harness places it on macOS, on the built bundle with the system's own commands:
// harness's signing made in this test's home (its keychain, its certificate) and the copy signed
// with it, satisfying harness's requirement, its executables real copies; `Harness` with no flag
// runs the kitty beside it with the PATH kitty's wrapper gives; `Harness --launch` runs a command
// through the login shell, which becomes it, answers to macOS's privacy checks for it, passes its
// end on; `Harness --permissions` answers for itself
// whoever starts it, and tells the running macOS and every permission; `harness hub service` loads a launchd job of
// Harness --launch harness hub, which waits for a window's hub (in a GUI session of this user only: a build user
// has no launchd domain of its own); `Harness --swap` exchanges two directories.
// LaunchServices is never told (lsregister stands in): this machine's database is not the test's.
// Every copy carries the test identifiers (TEST_IDENTIFIERS), checked before each is run: the real
// ones are the operator's grants.

import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { layoutOf } from "#protocol/layout.ts";
import { checkSigning } from "#cli/doctor.ts";
import { ensureApps, harnessAppOf, systemRun, type BrowserAppPlace } from "#hub/apps.ts";
import { prepareHome } from "#store/home.ts";
import { SERVICE_LABEL, serviceLog, servicePlistPath } from "#cli/hub-service.ts";
import { socketPath } from "#hub/endpoints/unix.ts";
import { gone, until, untilValue } from "#testkit/wait.ts";
import { parsePermissionCheck, PERMISSION_SERVICES, sortPermissions } from "#protocol/permissions.ts";
import { unregisterApps } from "#testkit/stand/launch-services.ts";
import { refuseRealIdentifier, TEST_IDENTIFIERS, TEST_IDENTIFIERS_ENV } from "#testkit/stand/app-identifiers.ts";

const bundle = process.env.HARNESS_BUNDLE;
const execFileAsync = promisify(execFile);

/** A plist as JSON (plutil). */
function plist(path: string): Record<string, any> {
  return JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" })) as Record<string, any>;
}

/** A copy's `Harness Launcher`, to run: refused first when the copy carries a real identifier. */
function harnessIn(app: string): string {
  refuseRealIdentifier(app);
  return join(app, "Contents", "MacOS", "Harness Launcher");
}

/** The test identifier of Harness.app as a regular expression's text. */
const TEST_APP_ID = TEST_IDENTIFIERS.app.replaceAll(".", "\\.");

describe(
  "Harness.app placed and signed by harness",
  { skip: process.platform !== "darwin" ? "macOS only" : bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false },
  () => {
    const root = bundle ?? "";
    const manifest = JSON.parse(readFileSync(join(root, "share", "harness", "manifest.json"), "utf8")) as { bin: { openssl?: string; browserApp?: string; browserHolder: string } };
    const scratch = mkdtempSync(join(tmpdir(), "harness-app-"));
    const home = join(scratch, "home");
    const harnessHome = join(home, ".harness");
    const layout = layoutOf(harnessHome);
    const copy = join(home, "Applications", "Harness.app");
    const registered: string[] = [];
    const harness = harnessAppOf("darwin", join(root, "bin", "harness"));
    const place: BrowserAppPlace = {
      platform: "darwin",
      home,
      harnessHome,
      ...(harness !== undefined ? { harness } : {}),
      ...(manifest.bin.openssl !== undefined ? { openssl: manifest.bin.openssl } : {}),
      ...(manifest.bin.browserApp !== undefined ? { source: manifest.bin.browserApp } : {}),
      executable: join(root, "bin", "harness"),
      identifiers: TEST_IDENTIFIERS,
      run: async (command, args, input) => {
        if (command.endsWith("/lsregister")) {
          registered.push(args.at(-1) ?? "");
          return { code: 0, stdout: "", stderr: "" };
        } else {
          return await systemRun(command, args, input);
        }
      },
    };

    after(() => {
      // the keychain off this machine's lists, whatever the test came to
      spawnSync("/usr/bin/security", ["delete-keychain", layout.signingKeychain]);
    });

    test("placed: harness's signing made, the copy's executables real files, signed to harness's requirement, configured for this user; then current", async () => {
      mkdirSync(harnessHome, { recursive: true });
      prepareHome(harnessHome, "darwin");
      assert.deepEqual(await ensureApps(place), { signing: "made", harness: "placed", browser: "placed", kittyConfig: "placed" });
      assert.deepEqual(registered.sort(), [copy, join(home, "Applications", "Harness Browser.app")].sort());

      assert.ok(lstatSync(join(copy, "Contents", "MacOS", "Harness Launcher")).isFile());
      assert.ok(lstatSync(join(copy, "Contents", "MacOS", "kitty")).isFile());
      assert.ok(lstatSync(join(copy, "Contents", "MacOS", "kitten")).isSymbolicLink());

      const certificate = /SHA-1 hash: ([0-9A-F]{40})/.exec(execFileSync("/usr/bin/security", ["find-certificate", "-c", "harness code signing", "-Z", layout.signingKeychain], { encoding: "utf8" }))?.[1] ?? "";
      assert.match(certificate, /^[0-9A-F]{40}$/);
      assert.equal(plist(join(copy, "Contents", "Info.plist")).CFBundleIdentifier, TEST_IDENTIFIERS.app);
      assert.equal(plist(join(home, "Applications", "Harness Browser.app", "Contents", "Info.plist")).CFBundleIdentifier, TEST_IDENTIFIERS.browser);
      const requirement = `=identifier "${TEST_IDENTIFIERS.app}" and certificate leaf = H"${certificate}"`;
      for (const path of [copy, join(copy, "Contents", "MacOS", "kitty")]) {
        const verified = spawnSync("/usr/bin/codesign", ["--verify", "--deep", "-R", requirement, path], { encoding: "utf8" });
        assert.equal(verified.status, 0, `${path}: ${verified.stderr}`);
      }
      const designated = spawnSync("/usr/bin/codesign", ["-d", "-r", "-", copy], { encoding: "utf8" });
      assert.match(designated.stdout + designated.stderr, new RegExp(`designated => identifier "${TEST_APP_ID}" and certificate leaf = H"${certificate.toLowerCase()}"`));
      const kitty = spawnSync("/usr/bin/codesign", ["-d", "-v", join(copy, "Contents", "MacOS", "kitty")], { encoding: "utf8" });
      assert.match(kitty.stderr, new RegExp(`^Identifier=${TEST_APP_ID}$`, "m"));

      const info = plist(join(copy, "Contents", "Info.plist"));
      assert.equal(info.CFBundleExecutable, "Harness Launcher");
      assert.equal(info.LSEnvironment?.KITTY_CONFIG_DIRECTORY, layout.kittyConfig);
      assert.equal(readlinkSync(layout.kittyConfig), realpathSync(join(root, "share", "harness", "macos", "kitty-config")));
      assert.ok(checkSigning(harnessHome, false).every((finding) => finding.level === "ok"), JSON.stringify(checkSigning(harnessHome, false)));

      assert.deepEqual(await ensureApps(place), { signing: "current", harness: "current", browser: "current", kittyConfig: "current" });
    });

    test("Harness with no flag: the kitty beside it, with the PATH kitty's own wrapper gives", () => {
      const program = "import os; from kitty.constants import kitty_exe; print(os.environ['PATH']); print(kitty_exe())";
      const env = { ...process.env, HOME: home, PATH: "/usr/bin:/bin" };
      const ours = execFileSync(harnessIn(copy), ["+runpy", program], { env, encoding: "utf8" }).trim().split("\n");
      // the store's kitty through its wrapper: the PATH it gives
      const wrapper = join(dirname(readlinkSync(join(copy, "Contents", "MacOS", "kitten"))), "kitty");
      const theirs = execFileSync(wrapper, ["+runpy", program], { env, encoding: "utf8" }).trim().split("\n");
      assert.equal(ours[0], theirs[0]);
      assert.match(ours[0] ?? "", /^\/usr\/bin:\/bin:\/nix\/store\/\S+-kitty-[^/]+\/bin:/);
      assert.equal(ours[1], join(realpathSync(copy), "Contents", "MacOS", "kitty"), "kitty itself runs from the copy");
    });

    test("Harness --launch: the command through the login shell, which becomes it; answers for it (macOS's responsible process), LANG set when unset, its end passed on", async () => {
      const holder = manifest.bin.browserHolder;
      const launcher = harnessIn(copy);
      // the login shell $SHELL names (launchd gives a job the account's; a build user's is nologin): one that tells how it was run
      const told = join(scratch, "shell-told");
      const shell = join(scratch, "login shell");
      writeFileSync(shell, `#!/bin/sh\nprintf '%s\\n' "$@" > '${told}'\nexec /bin/sh "$@"\n`, { mode: 0o755 });
      const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "LANG")), SHELL: shell };

      // through the holder's --spawn, which disclaims: the launched Harness answers for itself, as a launchd job does
      const probe = spawnSync(holder, ["--spawn", launcher, "--launch", "/bin/sh", "-c", `echo $PPID; exec ${holder} --responsible $$`], { env, encoding: "utf8" });
      assert.equal(probe.status, 0, probe.stderr);
      const [parent, responsible] = probe.stdout.trim().split("\n");
      assert.equal(responsible, parent, "the command's parent is Harness (the shell became it), and it answers to Harness");

      assert.equal(execFileSync(launcher, ["--launch", "/bin/sh", "-c", "echo $LANG"], { env, encoding: "utf8" }).trim(), "en_US.UTF-8");
      assert.deepEqual(readFileSync(told, "utf8").trim().split("\n"), ["-l", "-c", "exec '/bin/sh' '-c' 'echo $LANG'"], "a login shell, never an interactive one, the words quoted");
      assert.equal(execFileSync(launcher, ["--launch", "/bin/echo", "two words", "$HOME", "*"], { env, encoding: "utf8" }).trim(), "two words $HOME *", "every word as it is");
      assert.equal(spawnSync(launcher, ["--launch", "/bin/sh", "-c", "exit 75"], { env }).status, 75, "restart hub's code");
      assert.equal(spawnSync(launcher, ["--launch", "/bin/sh", "-c", "kill -TERM $$"], { env }).status, 128 + 15);

      // a TERM to Harness reaches the command
      const waiting = execFileAsync(launcher, ["--launch", "/bin/sh", "-c", `echo started > ${join(scratch, "waiting")}; exec tail -f /dev/null`], { env });
      await until(() => existsSync(join(scratch, "waiting")), "the command started");
      waiting.child.kill("SIGTERM");
      await assert.rejects(waiting, (error: { code?: number }) => error.code === 128 + 15);

      const refused = spawnSync(launcher, ["--launch", "/bin/echo", "it's"], { env, encoding: "utf8" });
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /Harness: it's: a word with ' or \\ cannot go through the login shell/);
    });

    test("Harness --permissions: answers for itself whoever starts it; its check tells every permission, in their order", () => {
      const launcher = harnessIn(copy);
      // started from under this test's responsible process (its terminal, the build's daemon): re-spawned disclaimed
      const probe = spawnSync(launcher, ["--permissions", "responsible"], { encoding: "utf8" });
      assert.equal(probe.status, 0, probe.stderr);
      const disclaimed = JSON.parse(probe.stdout) as { pid: number; responsible: number };
      assert.equal(disclaimed.responsible, disclaimed.pid, "the checked process answers for itself");
      // the same mode without the re-spawn answers to whoever started it: what the re-spawn is for
      const own = JSON.parse(execFileSync(launcher, ["--permissions-own", "responsible"], { encoding: "utf8" })) as { pid: number; responsible: number };
      assert.notEqual(own.responsible, own.pid);

      const checked = spawnSync(launcher, ["--permissions", "check"], { encoding: "utf8" });
      assert.equal(checked.status, 0, checked.stderr);
      const { system, permissions } = parsePermissionCheck(checked.stdout);
      const macos = execFileSync("/usr/bin/sw_vers", ["-productVersion"], { encoding: "utf8" }).trim();
      assert.ok(system !== undefined && `${system.macos}.`.startsWith(`${macos}.`), `the running macOS told: ${system?.macos} of ${macos}`);
      assert.deepEqual(
        permissions.map((permission) => permission.service),
        sortPermissions(permissions).map((permission) => permission.service),
        "in the order shown",
      );
      assert.deepEqual([...new Set(permissions.map((permission) => permission.service))], [...PERMISSION_SERVICES]);
      assert.deepEqual(
        permissions.filter((permission) => permission.service === "Automation").slice(0, 2).map((permission) => [permission.target, permission.name]),
        [
          ["com.apple.systemevents", "System Events"],
          ["com.apple.finder", "Finder"],
        ],
      );
      assert.equal(spawnSync(launcher, ["--permissions"]).status, 2);
      assert.equal(spawnSync(launcher, ["--permissions", "request", "Teleport"]).status, 2);
    });

    test("harness hub service: install, status, remove — launchd runs Harness Launcher --launch the profile's harness hub, its child the hub's node itself, which waits for the window's hub and answers to Harness", async (t) => {
      const uid = process.getuid?.() ?? 0;
      const domain = spawnSync("/bin/launchctl", ["print", `gui/${uid}`]);
      const label = spawnSync("/bin/launchctl", ["print", `gui/${uid}/${SERVICE_LABEL}`]);
      if (domain.status !== 0) {
        t.skip(`no launchd GUI domain for uid ${uid} (a build user): the service is not run`);
        return;
      } else if (label.status === 0) {
        t.skip(`${SERVICE_LABEL} is loaded already (this user's own service): never replaced by a test`);
        return;
      } else {
        // a GUI session of this user, its service not there
      }

      // the profile's link to the bundle's harness; a harness home of its own, short for its socket
      const profile = join(scratch, "profile", "bin", "harness");
      mkdirSync(dirname(profile), { recursive: true });
      symlinkSync(join(root, "bin", "harness"), profile);
      const serviceHome = mkdtempSync("/tmp/hsv-");
      // a window holds the hub there: launchd's job never runs a hub of its own (its HOME is the user's)
      const { run, hubLock } = layoutOf(serviceHome);
      mkdirSync(run, { recursive: true });
      writeFileSync(hubLock, `${process.pid}\n`);
      const window = createServer((socket) => socket.end());
      await new Promise<void>((done) => window.listen(socketPath(serviceHome), done));
      t.after(async () => {
        spawnSync("/bin/launchctl", ["bootout", `gui/${uid}/${SERVICE_LABEL}`]);
        await new Promise<void>((done) => window.close(() => done()));
        rmSync(serviceHome, { recursive: true, force: true });
      });
      const env = { ...process.env, HOME: home, HARNESS_HOME: serviceHome };
      // asynchronously: the test's "window" answers the status's look at its socket meanwhile
      refuseRealIdentifier(copy); // launchd runs its Harness
      const service = async (what: string): Promise<string> => (await execFileAsync(profile, ["hub", "service", what], { env, encoding: "utf8" })).stdout;

      await service("install");
      const job = plist(servicePlistPath(home));
      assert.deepEqual(job.ProgramArguments, [join(copy, "Contents", "MacOS", "Harness Launcher"), "--launch", profile, "hub"]);
      assert.deepEqual(job.EnvironmentVariables, { HARNESS_HOME: serviceHome });
      assert.equal(job.StandardErrorPath, serviceLog(serviceHome));
      await until(() => existsSync(serviceLog(serviceHome)) && readFileSync(serviceLog(serviceHome), "utf8").includes("a harness window holds the hub; waiting for it to close"), "the service waiting for the window's hub");

      const status = await service("status");
      assert.match(status, new RegExp(`^installed: ${servicePlistPath(home)}$`, "m"));
      assert.match(status, /^launchd: running, pid \d+$/m);
      assert.match(status, /^hub: answers on /m);
      const pid = Number.parseInt(/pid (\d+)/.exec(status)?.[1] ?? "", 10);
      // Harness's child is the hub's node itself (the login shell and the launcher exec'd it), waiting; it answers to Harness: launchd's job itself
      const child = await untilValue(() => spawnSync("/usr/bin/pgrep", ["-P", String(pid)], { encoding: "utf8" }).stdout.trim().split("\n")[0] || undefined, "Harness's child");
      const tree = execFileSync("/bin/ps", ["-o", "pid=,ppid=,args=", "-p", `${pid},${child}`], { encoding: "utf8" });
      t.diagnostic(`the service's tree:\n${tree}`);
      assert.match(execFileSync("/bin/ps", ["-o", "args=", "-p", child], { encoding: "utf8" }).trim(), /^\S+\/bin\/node \S+\/cli\.js hub$/, "no process between Harness and the hub");
      assert.equal(spawnSync("/usr/bin/pgrep", ["-P", child], { encoding: "utf8" }).stdout.trim(), "", "the waiting hub runs nothing");
      assert.equal(execFileSync(manifest.bin.browserHolder, ["--responsible", child], { encoding: "utf8" }).trim(), String(pid));

      await service("remove");
      // launchd finishes a bootout while the job's process ends: unloaded once it ended
      await until(() => spawnSync("/bin/launchctl", ["print", `gui/${uid}/${SERVICE_LABEL}`]).status === 113, "the job unloaded");
      assert.ok(!existsSync(servicePlistPath(home)), "its plist removed");
      await until(() => gone(pid), "the job's Harness ended");
    });

    test("Harness --swap: two directories exchanged", () => {
      const one = join(scratch, "one");
      const two = join(scratch, "two");
      mkdirSync(one);
      mkdirSync(two);
      writeFileSync(join(one, "name"), "one");
      writeFileSync(join(two, "name"), "two");
      execFileSync(harnessIn(copy), ["--swap", one, two]);
      assert.equal(readFileSync(join(one, "name"), "utf8"), "two");
      assert.equal(readFileSync(join(two, "name"), "utf8"), "one");
    });
  },
);

// The bundle's real harness-setup, as an install and a home-manager activation run it, in a home of
// its own: it places and signs Harness.app, then finds it current. A harness command away from its
// bundle (the fault it had: the inner launcher's store path) fails, naming where it looked, instead
// of placing nothing in silence. Its apps are unregistered from LaunchServices and its keychains
// deleted, whatever it came to; Finder's services are not flushed (the Quick Action placed first).
describe(
  "harness-setup on the bundle: Harness.app placed and signed; a harness command without it beside it fails, naming where it looked",
  { skip: process.platform !== "darwin" ? "macOS only" : bundle === undefined ? "needs a bundle: HARNESS_BUNDLE=$(nix build --print-out-paths)" : false },
  () => {
    const root = bundle ?? "";
    const scratch = mkdtempSync(join(tmpdir(), "harness-setup-"));
    const keychains: string[] = [];

    /** A home of its own: the user's Finder Quick Action placed already; nothing of this process's harness in its environment. */
    function home(name: string): { home: string; harnessHome: string; env: NodeJS.ProcessEnv } {
      const path = join(scratch, name);
      const services = join(path, "Library", "Services");
      mkdirSync(services, { recursive: true });
      execFileSync("/bin/cp", ["-RL", join(root, "share", "harness", "macos", "Harness.workflow"), join(services, "Harness.workflow")]);
      execFileSync("/bin/chmod", ["-R", "u+w", services]);
      const harnessHome = join(path, ".harness");
      keychains.push(layoutOf(harnessHome).signingKeychain);
      const env = { PATH: "/usr/bin:/bin", HOME: path, HARNESS_HOME: harnessHome, LANG: "en_US.UTF-8", USER: process.env.USER ?? "", LOGNAME: process.env.LOGNAME ?? "", TMPDIR: process.env.TMPDIR ?? tmpdir(), ...TEST_IDENTIFIERS_ENV };
      return { home: path, harnessHome, env };
    }

    after(() => {
      for (const keychain of keychains) {
        spawnSync("/usr/bin/security", ["delete-keychain", keychain]);
      }
      unregisterApps(scratch);
      rmSync(scratch, { recursive: true, force: true });
    });

    test("placed and signed to harness's requirement, then current: a second run changes nothing", () => {
      const { home: path, harnessHome, env } = home("home");
      const layout = layoutOf(harnessHome);
      const copy = join(path, "Applications", "Harness.app");
      const setup = join(root, "bin", "harness-setup");

      const first = spawnSync(setup, [], { env, encoding: "utf8" });
      assert.equal(first.status, 0, first.stdout + first.stderr);
      for (const line of ["Harness signing: made", "Harness: placed", "Harness Browser: placed", "Harness kitty configuration: placed", "Finder: the Harness Quick Action is up to date"]) {
        assert.match(first.stdout, new RegExp(`^${line}$`, "m"), first.stdout + first.stderr);
      }
      assert.ok(existsSync(join(copy, "Contents", "MacOS", "Harness Launcher")));
      assert.ok(existsSync(layout.signingKeychain));
      assert.ok(existsSync(layout.signingPassword));
      const certificate = /SHA-1 hash: ([0-9A-F]{40})/.exec(execFileSync("/usr/bin/security", ["find-certificate", "-c", "harness code signing", "-Z", layout.signingKeychain], { encoding: "utf8" }))?.[1] ?? "";
      assert.match(certificate, /^[0-9A-F]{40}$/);
      const designated = spawnSync("/usr/bin/codesign", ["-d", "-r", "-", copy], { encoding: "utf8" });
      assert.match(designated.stdout + designated.stderr, new RegExp(`designated => identifier "${TEST_APP_ID}" and certificate leaf = H"${certificate.toLowerCase()}"`));
      assert.equal(plist(join(path, "Applications", "Harness Browser.app", "Contents", "Info.plist")).CFBundleIdentifier, TEST_IDENTIFIERS.browser);

      const source = join(path, "Applications", ".Harness.app.source");
      const before = { copy: statSync(copy), source: readFileSync(source, "utf8"), sourceTime: statSync(source).mtimeMs, keychain: readFileSync(layout.signingKeychain) };
      const second = spawnSync(setup, [], { env, encoding: "utf8" });
      assert.equal(second.status, 0, second.stdout + second.stderr);
      for (const line of ["Harness signing: current", "Harness: current", "Harness Browser: current", "Harness kitty configuration: current"]) {
        assert.match(second.stdout, new RegExp(`^${line}$`, "m"), second.stdout + second.stderr);
      }
      const now = statSync(copy);
      assert.deepEqual([now.ino, now.mtimeMs], [before.copy.ino, before.copy.mtimeMs], "the copy as it was");
      assert.equal(readFileSync(source, "utf8"), before.source);
      assert.equal(statSync(source).mtimeMs, before.sourceTime);
      assert.ok(readFileSync(layout.signingKeychain).equals(before.keychain), "the keychain as it was");
    });

    test("a harness command away from its bundle: __apps fails, naming the Harness.app it looked for", () => {
      const { env } = home("bare-home");
      const bare = join(scratch, "bare", "bin", "harness");
      mkdirSync(dirname(bare), { recursive: true });
      execFileSync("/bin/cp", [join(root, "bin", "harness"), bare]);
      const run = spawnSync(bare, ["__apps"], { env, encoding: "utf8" });
      assert.notEqual(run.status, 0, run.stdout + run.stderr);
      const looked = join(realpathSync(join(scratch, "bare")), "share", "harness", "macos", "Harness.app");
      assert.ok(run.stderr.includes(`Harness: ${bare}: no Harness.app in its bundle (${looked})`), run.stdout + run.stderr);
    });
  },
);
