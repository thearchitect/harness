/**
 * harness - the machine's browser beyond its hub (docs/operations/browser.md): its holder
 * (nix/browser-holder.c) runs Chrome and keeps its pipe, and the browser's proxy beside it; the host
 * reaches the pipe through the holder's socket while the hub runs. The hub stopped, restarted or
 * updated, the browser stays: its tabs, its pages, its way out.
 *
 * The run directory (`run/browser/`, 0700) holds one launch's state — the state of processes, not a
 * document of harness — removed by the holder when Chrome ends:
 *   holder.sock, holder.pid, chrome.pid, holder.version, chrome.stderr   the holder's
 *   proxy-command   the browser's proxy's argv (NUL-separated), read at each of its starts
 *   ports           the browser's proxy's ports, one a line (its launch flag names the first)
 *   hub-session     the browser sessions of the hub that holds it now (S, then the extension's link's)
 *   model-tabs      the targets of the models' tabs, one a line: closed when the next hub comes
 *
 * Where the holder runs: in a session of processes of its own (a signal to the hub's group never
 * reaches it; launchd stops a job by its group); on Linux with the user's service manager, as a
 * service of its own (`systemd-run --user`): a hub's service stopped kills what is in its control
 * group, and a process cannot move itself out of a system service's group into the user's. Without
 * one (a server, a container) it stays in the hub's group and ends with its service (told:
 * `browser_holder_unscoped`).
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { appPath } from "#protocol/app-root.ts";
import { layoutOf } from "#protocol/layout.ts";
import type { Runtime } from "./browser.ts";
import { Chrome } from "./chrome.ts";
import { enforce, launchArgs, seed } from "./profile-policy.ts";
import { prepareBrowserProxy } from "./proxy-link.ts";

/** The holder's interface this harness speaks (nix/browser-holder.c HOLDER_VERSION). */
export const HOLDER_VERSION = "1";
/** How long a holder just started may take to listen (a moment; a loaded machine, seconds). */
const LISTEN_LIMIT_MS = 30_000;

export type HolderPlace = {
  dir: string;
  socket: string;
  holderPid: string;
  chromePid: string;
  version: string;
  proxyCommand: string;
  ports: string;
  hubSession: string;
  modelTabs: string;
  /** The holder's log (protocol/log.ts, source `browser-holder`): a file a day. */
  log: string;
};

export function holderPlace(home: string): HolderPlace {
  const layout = layoutOf(home);
  const dir = layout.browserRun;
  return {
    dir,
    socket: join(dir, "holder.sock"),
    holderPid: join(dir, "holder.pid"),
    chromePid: join(dir, "chrome.pid"),
    version: join(dir, "holder.version"),
    proxyCommand: join(dir, "proxy-command"),
    ports: join(dir, "ports"),
    hubSession: join(dir, "hub-session"),
    modelTabs: join(dir, "model-tabs"),
    log: join(layout.log, "browser-holder"),
  };
}

/** The holder to run: the stand's, the bundle's app's own copy, else the checkout's from the manifest. */
export function holderExecutable(env: NodeJS.ProcessEnv, manifestHolder: string | undefined): string | undefined {
  const own = appPath("libexec", "harness-browser-holder");
  return env.HARNESS_BROWSER_HOLDER ?? (existsSync(own) ? own : manifestHolder);
}

/** A number of a file of the run directory, or undefined. */
export function readPid(path: string): number | undefined {
  try {
    const pid = Number(readFileSync(path, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The holder's socket, connected; undefined when no holder runs (none started, or its browser ended
 * without its files removed: they are removed now).
 */
export async function connectHolder(place: HolderPlace): Promise<Socket | undefined> {
  if (!existsSync(place.socket)) {
    // a holder whose browser just ended removes its socket first, then the rest: it is waited for
    await holderGone(place);
    return undefined;
  } else {
    return new Promise((resolve) => {
      const socket = connect(place.socket);
      socket.once("connect", () => {
        socket.removeAllListeners("error");
        resolve(socket);
      });
      socket.once("error", (error: NodeJS.ErrnoException) => {
        if ((error.code === "ECONNREFUSED" || error.code === "ENOENT") && !alive(readPid(place.holderPid))) {
          // a holder that ended without its last word (killed with the machine's shutdown): its state goes
          rmSync(place.dir, { recursive: true, force: true });
        } else {
          // a holder that is there but would not take us: left as it is
        }
        resolve(undefined);
      });
    });
  }
}

/** Settles once no holder's state is left in the run directory (its holder ended, or none was there). */
async function holderGone(place: HolderPlace): Promise<void> {
  if (!existsSync(place.dir) || !alive(readPid(place.holderPid))) {
    return; // no holder, or one that died without its last word (its state is the next launch's to replace)
  } else {
    let watcher: ReturnType<typeof watch> | undefined;
    let timer: NodeJS.Timeout | undefined;
    await new Promise<void>((resolve) => {
      watcher = watch(dirname(place.dir), () => (existsSync(place.dir) ? undefined : resolve()));
      // an ending holder takes a moment; one that hangs is not waited for longer than a launch would be
      timer = setTimeout(resolve, LISTEN_LIMIT_MS);
      if (!existsSync(place.dir)) {
        resolve();
      } else {
        // its end comes
      }
    });
    watcher?.close();
    clearTimeout(timer);
  }
}

function alive(pid: number | undefined): boolean {
  if (pid === undefined) {
    return false;
  } else {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
}

export type HolderLaunch = {
  holder: string;
  place: HolderPlace;
  chrome: { executable: string; args: string[] };
  env: NodeJS.ProcessEnv;
  log: (level: "info" | "warn" | "error", event: string, fields: Record<string, unknown>) => void;
};

/**
 * Starts a holder with Chrome and waits until it listens: its socket, connected. A holder that ends
 * before, or does not listen in time, is an error saying so.
 */
export async function launchHolder(launch: HolderLaunch): Promise<Socket> {
  const { place } = launch;
  mkdirSync(place.dir, { recursive: true, mode: 0o700 });
  mkdirSync(place.log, { recursive: true, mode: 0o700 });
  const holderArgs = ["--dir", place.dir, "--log", place.log];
  const command = [...holderArgs, "--", launch.chrome.executable, ...launch.chrome.args];
  const listening = listened(place);
  const scoped = userServiceManager(launch.env);
  let ended: Promise<string> = new Promise(() => undefined);
  if (scoped !== undefined && startAsService(launch, scoped, command)) {
    launch.log("info", "browser_holder_start", { scope: "user-service" });
  } else {
    if (scoped !== undefined) {
      launch.log("warn", "browser_holder_unscoped", { why: "systemd-run --user failed: the browser ends with the hub's service" });
    } else if (process.platform === "linux") {
      launch.log("warn", "browser_holder_unscoped", { why: "no service manager of the user: the browser ends with the hub's service" });
    } else {
      // macOS: a session of processes of its own is out of the reach of the hub's job
    }
    const child = spawn(launch.holder, command, { env: launch.env, stdio: "ignore", detached: true });
    child.unref();
    ended = new Promise((resolve) => {
      child.once("error", (error) => resolve(`${launch.holder} did not start: ${error.message}`));
      child.once("exit", (code, signal) => resolve(`the browser's holder ended (${signal ?? `exit ${String(code)}`}): its log ${place.log}`));
    });
    launch.log("info", "browser_holder_start", { pid: child.pid, scope: "session" });
  }
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => (timer = setTimeout(() => resolve(`the browser's holder did not listen in ${LISTEN_LIMIT_MS / 1000} s: its log ${place.log}`), LISTEN_LIMIT_MS)));
  try {
    const outcome = await Promise.race([listening.ready.then(() => undefined), ended, late]);
    if (outcome !== undefined) {
      throw new Error(outcome);
    } else {
      const socket = await connectHolder(place);
      if (socket === undefined) {
        throw new Error(`the browser's holder listens but does not take the host: its log ${place.log}`);
      } else {
        return socket;
      }
    }
  } finally {
    clearTimeout(timer);
    listening.stop();
  }
}

/** Settles once the holder's socket is there. */
function listened(place: HolderPlace): { ready: Promise<void>; stop: () => void } {
  let stop: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    const watcher = watch(place.dir, () => {
      if (existsSync(place.socket)) {
        resolve();
      } else {
        // another file of the launch
      }
    });
    stop = () => watcher.close();
    if (existsSync(place.socket)) {
      resolve();
    } else {
      // its socket comes in a moment
    }
  });
  return { ready, stop };
}

/**
 * The machine's browser, held: the one its holder runs, or a holder started with it (seeded when new;
 * `url` opened beside the tabs it restores), in a window whenever a screen is there. The host's own
 * browser session (S) made and kept in `hub-session`; what the hub before it left — its S, its
 * models' tabs — taken away first. `fresh`: started now.
 */
export async function holdProfile(dir: string, options: { url?: string }, runtime: Runtime): Promise<{ chrome: Chrome; fresh: boolean }> {
  const place = holderPlace(runtime.home);
  let socket = await connectHolder(place);
  const fresh = socket === undefined;
  if (socket === undefined) {
    if (runtime.holder === undefined) {
      throw new Error("no holder of the browser here (nix/browser-holder.c): a bundle has one");
    } else {
      const seeded = seed("persistent", dir);
      enforce("persistent", dir);
      const screen = await runtime.screen();
      // a launch's state from scratch (what a holder that died left says nothing of this one), the proxy's first
      rmSync(place.dir, { recursive: true, force: true });
      mkdirSync(place.dir, { recursive: true, mode: 0o700 });
      // always through its own proxy (its way the hub's, or its own): never a way the flag cannot hold
      const proxy = await prepareBrowserProxy(place);
      const args = launchArgs("persistent", { dir, window: screen !== undefined, platform: process.platform, sandbox: runtime.sandbox, proxy });
      socket = await launchHolder({
        holder: runtime.holder,
        place,
        chrome: { executable: runtime.executable, args: [...args, ...(options.url !== undefined ? [options.url] : [])] },
        env: { ...runtime.env, ...screen?.env },
        log: runtime.log,
      });
      runtime.log("info", "browser_launch", { kind: "persistent", dir, pid: readPid(place.chromePid), window: screen !== undefined, ...(seeded !== undefined ? { seeded } : {}), held: true });
    }
  } else {
    runtime.log("info", "browser_attach", { kind: "persistent", dir, pid: readPid(place.chromePid) });
  }
  const chrome = Chrome.attach(socket, readPid(place.chromePid));
  const left = readLines(place.hubSession);
  const { sessionId } = (await chrome.sendRoot("Target.attachToBrowserTarget")) as { sessionId: string };
  chrome.useBrowserSession(sessionId);
  writeFileSync(place.hubSession, `${sessionId}\n`, { mode: 0o600 });
  if (left.length > 0) {
    // the hub before let go without a word (it crashed): its sessions, and what attached in them, go
    await Promise.all(left.map((session) => chrome.sendRoot("Target.detachFromTarget", { sessionId: session }).catch(() => undefined)));
    runtime.log("info", "browser_session_left", { dir });
  } else {
    // the hub before let go in order, or none was here
  }
  const tabs = readLines(place.modelTabs);
  await Promise.all(tabs.map((targetId) => chrome.send("Target.closeTarget", { targetId }).catch(() => undefined)));
  rmSync(place.modelTabs, { force: true });
  if (tabs.length > 0) {
    runtime.log("info", "browser_model_tabs_left", { dir, closed: tabs.length });
  } else {
    // no model's tab left behind
  }
  return { chrome, fresh };
}

/** Lets go of the browser in order: the host's session detached, its record removed; the browser stays. */
export async function letGo(chrome: Chrome, runtime: Pick<Runtime, "home">): Promise<void> {
  const place = holderPlace(runtime.home);
  const sessions = readLines(place.hubSession);
  if (chrome.alive) {
    await Promise.all(sessions.map((session) => chrome.sendRoot("Target.detachFromTarget", { sessionId: session }).catch(() => undefined)));
  } else {
    // its browser ended, or no session was made
  }
  rmSync(place.hubSession, { force: true });
  rmSync(place.modelTabs, { force: true });
  await chrome.release();
}

/** Another session of the host's own of the browser target, for the next hub to detach if this one cannot. */
export function noteSession(home: string, sessionId: string): void {
  const place = holderPlace(home);
  writeFileSync(place.hubSession, [...readLines(place.hubSession), sessionId].map((line) => `${line}\n`).join(""), { mode: 0o600 });
}

/** The models' tabs, for the next hub to close if this one cannot (holder.ts `model-tabs`). */
export function writeModelTabs(home: string, targets: Iterable<string>): void {
  const place = holderPlace(home);
  const lines = [...targets];
  if (lines.length > 0 && existsSync(place.dir)) {
    writeFileSync(place.modelTabs, `${lines.join("\n")}\n`, { mode: 0o600 });
  } else {
    rmSync(place.modelTabs, { force: true });
  }
}

/**
 * Without a hub (`harness browser run`): the browser its holder runs brought to the front, `url` in a
 * new tab in front. False: no holder runs (the browser is closed); another client holding it (a hub
 * after all) is an error.
 */
export async function frontThroughHolder(home: string, url: string | undefined): Promise<boolean> {
  const socket = await connectHolder(holderPlace(home));
  if (socket === undefined) {
    return false;
  } else {
    const chrome = Chrome.attach(socket, undefined);
    try {
      if (url !== undefined) {
        const { targetId } = (await chrome.send("Target.createTarget", { url })) as { targetId: string };
        await chrome.send("Target.activateTarget", { targetId });
      } else {
        const { targetInfos } = (await chrome.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string }[] };
        const page = targetInfos.find((target) => target.type === "page");
        if (page !== undefined) {
          await chrome.send("Target.activateTarget", { targetId: page.targetId });
        } else {
          await chrome.send("Target.createTarget", { url: "about:blank", newWindow: true });
        }
      }
      return true;
    } catch (error) {
      throw new Error(`the browser's holder did not take it (a hub holds the browser): ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await chrome.release();
    }
  }
}

/**
 * Closes the browser its holder runs as Chrome closes (its session and preferences written), and
 * waits for the holder's end. False: none runs. A test's and a stand's (a hub never closes the
 * operator's browser).
 */
export async function closeHeld(home: string): Promise<boolean> {
  const socket = await connectHolder(holderPlace(home));
  if (socket === undefined) {
    return false;
  } else {
    const chrome = Chrome.attach(socket, undefined);
    await chrome.close();
    return true;
  }
}

function readLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch {
    return [];
  }
}


/** The user's service manager where this process can reach it (Linux): the environment its client needs. */
function userServiceManager(env: NodeJS.ProcessEnv): { systemdRun: string; env: NodeJS.ProcessEnv } | undefined {
  if (process.platform !== "linux" || env.HARNESS_BROWSER_SCOPE === "session") {
    return undefined;
  } else {
    const runtime = `/run/user/${process.getuid?.() ?? 0}`;
    const systemdRun = ["/run/current-system/sw/bin/systemd-run", "/usr/bin/systemd-run", "/bin/systemd-run"].find((path) => existsSync(path));
    return existsSync(join(runtime, "bus")) && systemdRun !== undefined
      ? { systemdRun, env: { ...env, XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` } }
      : undefined;
  }
}

/**
 * The holder as a service of the user's (its own control group): its environment through a file of
 * the run directory (no value on a command line), which it removes once read. False: it did not start.
 */
function startAsService(launch: HolderLaunch, manager: { systemdRun: string; env: NodeJS.ProcessEnv }, command: string[]): boolean {
  const envFile = join(launch.place.dir, "env");
  writeFileSync(
    envFile,
    Object.entries(launch.env)
      .filter((entry): entry is [string, string] => entry[1] !== undefined)
      .map(([name, value]) => `${name}=${value}\0`)
      .join(""),
    { mode: 0o600 },
  );
  const unit = `harness-browser-${randomBytes(4).toString("hex")}`;
  const started = spawnSync(manager.systemdRun, ["--user", "--quiet", "--collect", `--unit=${unit}`, "--", launch.holder, "--env-file", envFile, ...command], { env: manager.env, encoding: "utf8" });
  if (started.status === 0) {
    return true;
  } else {
    rmSync(envFile, { force: true });
    launch.log("warn", "browser_holder_service_failed", { unit, status: started.status, error: (started.stderr ?? String(started.error ?? "")).trim().slice(-500) });
    return false;
  }
}
