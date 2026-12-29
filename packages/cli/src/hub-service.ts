// `harness hub service …`: the user's hub as a macOS service (docs/operations/install.md, "The hub
// as a service on macOS"). launchd runs a LaunchAgent of harness's own,
// ~/Library/LaunchAgents/io.github.thearchitect.harness.hub.plist:
//
//   Harness --launch <the profile's harness> hub service run [--config F]
//
// `Harness` (the placed ~/Applications/Harness.app) stays the hub's parent, so the hub's tree
// answers to Harness for macOS's privacy checks (docs/architecture.md); the profile's link to
// harness, never a store path, so the next start runs the harness an update installed. `service
// run` waits while a window holds the hub (its socket answers), then runs `harness hub` through
// the user's login shell (`-l`, never `-i`: no terminal to be interactive in) — launchd's bare
// environment is not the one agents need — and ends with its code (75: `restart hub`, launchd
// starts it again). On Linux the service is systemd's (the NixOS module).

import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { constants as osConstants, homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { layoutOf } from "#protocol/layout.ts";
import { writeAtomic } from "#store/atomic.ts";
import { harnessAppPath, systemRun, type SystemRun } from "#hub/apps.ts";
import { socketAlive, socketPath } from "#hub/endpoints/unix.ts";
import { untilNoHolder } from "#hub/local.ts";

export const SERVICE_LABEL = "io.github.thearchitect.harness.hub";

/** The service's exit for a wrong command line, or on a system whose service is not harness's. */
const EXIT_USAGE = 2;

/** launchctl: the service is not loaded (`bootout`'s "No such process", `print`'s "Could not find service"). */
const NOT_LOADED = [3, 113];

/** Where the service lives on this machine, and what it runs. */
export type ServicePlace = {
  platform: NodeJS.Platform;
  /** The user's home ($HOME): its ~/Applications and ~/Library/LaunchAgents. */
  home: string;
  /** The harness home the service's hub serves. */
  harnessHome: string;
  /** HARNESS_HOME was set: the job keeps it (EnvironmentVariables). */
  harnessHomeSet: boolean;
  uid: number;
  /** The harness command as it was run (the bundle's wrapper sets HARNESS_EXECUTABLE). */
  executable?: string;
  run: SystemRun;
};

/** What launchd is told to run. */
export type ServiceJob = {
  label: string;
  programArguments: string[];
  environment?: Record<string, string>;
  /** The job's stdout and stderr. */
  log: string;
};

/** This machine's. */
export function servicePlace(env: NodeJS.ProcessEnv, harnessHome: string): ServicePlace {
  const executable = env.HARNESS_EXECUTABLE;
  return {
    platform: process.platform,
    home: env.HOME !== undefined && env.HOME !== "" ? env.HOME : homedir(),
    harnessHome,
    harnessHomeSet: env.HARNESS_HOME !== undefined && env.HARNESS_HOME !== "",
    uid: process.getuid?.() ?? 0,
    ...(executable !== undefined && executable !== "" ? { executable } : {}),
    run: systemRun,
  };
}

/** The LaunchAgent's file. */
export function servicePlistPath(home: string): string {
  return join(home, "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
}

/** The service's log: launchd's stdout and stderr of the job (the hub's own log is `harness logs`). */
export function serviceLog(harnessHome: string): string {
  return join(layoutOf(harnessHome).log, "hub-service.log");
}

/**
 * The harness the service runs: the command as it was run (a profile's link, which an update moves
 * to the new bundle), never a path inside the store, which would keep the service on this version.
 */
export function stableHarness(executable: string | undefined): string {
  if (executable === undefined) {
    throw new Error("harness hub service: run it through your profile's harness (…/bin/harness): this harness is not a bundle's");
  } else {
    const path = resolve(executable);
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      throw new Error(`harness hub service: ${path} is not there`);
    }
    // the store holds the bundle: <store>/<bundle>/bin/harness; a profile's link lies outside it
    // (its directories may resolve into the store: ~/.nix-profile/bin is a store path's)
    const store = dirname(dirname(dirname(real)));
    const ancestors: string[] = [];
    for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
      ancestors.push(dir);
    }
    if (!lstatSync(path).isSymbolicLink() || ancestors.some((dir) => realpathSync(dir) === store)) {
      throw new Error(`harness hub service: run it through your profile's harness (…/bin/harness), not ${path}: the service must reach the next update`);
    } else {
      return path;
    }
  }
}

/** The job of this place: Harness answering for `harness hub service run`. */
export function serviceJob(place: ServicePlace, config?: string): ServiceJob {
  const app = harnessAppPath({ platform: "darwin", home: place.home }) ?? "";
  const harness = stableHarness(place.executable);
  return {
    label: SERVICE_LABEL,
    programArguments: [join(app, "Contents", "MacOS", "Harness"), "--launch", harness, "hub", "service", "run", ...(config !== undefined ? ["--config", resolve(config)] : [])],
    ...(place.harnessHomeSet ? { environment: { HARNESS_HOME: place.harnessHome } } : {}),
    log: serviceLog(place.harnessHome),
  };
}

function xml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** The job as launchd's property list. */
export function servicePlist(job: ServiceJob): string {
  const string = (value: string): string => `<string>${xml(value)}</string>`;
  const environment =
    job.environment !== undefined
      ? [
          "  <key>EnvironmentVariables</key>",
          "  <dict>",
          ...Object.entries(job.environment).flatMap(([name, value]) => [`    <key>${xml(name)}</key>`, `    ${string(value)}`]),
          "  </dict>",
        ]
      : [];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    `  ${string(job.label)}`,
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...job.programArguments.map((argument) => `    ${string(argument)}`),
    "  </array>",
    ...environment,
    "  <key>RunAtLoad</key>",
    "  <true/>",
    "  <key>KeepAlive</key>",
    "  <dict>",
    "    <key>SuccessfulExit</key>",
    "    <false/>",
    "  </dict>",
    "  <key>ThrottleInterval</key>",
    "  <integer>2</integer>",
    "  <key>StandardOutPath</key>",
    `  ${string(job.log)}`,
    "  <key>StandardErrorPath</key>",
    `  ${string(job.log)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

/** Unloads the job; false when it was not loaded. */
async function bootout(place: ServicePlace): Promise<boolean> {
  const out = await place.run("/bin/launchctl", ["bootout", `gui/${place.uid}/${SERVICE_LABEL}`]);
  if (out.code === 0) {
    return true;
  } else if (NOT_LOADED.includes(out.code)) {
    return false;
  } else {
    throw new Error(`launchctl bootout: ${out.stderr.trim()}`);
  }
}

/** Writes the job and loads it (again, when it was loaded); its plist's path. */
export async function installService(place: ServicePlace, config?: string): Promise<string> {
  const app = harnessAppPath({ platform: "darwin", home: place.home }) ?? "";
  if (!existsSync(join(app, "Contents", "MacOS", "Harness"))) {
    throw new Error(`harness hub service: Harness.app is not placed (${app}): run harness once, or harness __apps`);
  } else {
    const job = serviceJob(place, config);
    const plist = servicePlistPath(place.home);
    mkdirSync(dirname(job.log), { recursive: true, mode: 0o700 });
    writeAtomic(plist, servicePlist(job), 0o644);
    await bootout(place);
    const loaded = await place.run("/bin/launchctl", ["bootstrap", `gui/${place.uid}`, plist]);
    if (loaded.code !== 0) {
      throw new Error(`launchctl bootstrap: ${loaded.stderr.trim()}`);
    } else {
      return plist;
    }
  }
}

/** Unloads the job and removes its plist: what was there. */
export async function removeService(place: ServicePlace): Promise<{ unloaded: boolean; removed: boolean }> {
  const unloaded = await bootout(place);
  const plist = servicePlistPath(place.home);
  const removed = existsSync(plist);
  rmSync(plist, { force: true });
  return { unloaded, removed };
}

export type ServiceStatus = {
  installed: boolean;
  loaded: boolean;
  /** launchd's state of the job (`running`, `not running`…), when loaded. */
  state?: string;
  pid?: number;
  /** The hub answers on its socket (the service's, or a window's). */
  answers: boolean;
};

/** What launchd and the socket say. */
export async function serviceStatus(place: ServicePlace): Promise<ServiceStatus> {
  const installed = existsSync(servicePlistPath(place.home));
  const printed = await place.run("/bin/launchctl", ["print", `gui/${place.uid}/${SERVICE_LABEL}`]);
  const answers = await socketAlive(socketPath(place.harnessHome));
  if (printed.code === 0) {
    const state = /^\s*state = (.+)$/m.exec(printed.stdout)?.[1]?.trim();
    const pid = /^\s*pid = (\d+)$/m.exec(printed.stdout)?.[1];
    return { installed, loaded: true, ...(state !== undefined ? { state } : {}), ...(pid !== undefined ? { pid: Number.parseInt(pid, 10) } : {}), answers };
  } else if (NOT_LOADED.includes(printed.code)) {
    return { installed, loaded: false, answers };
  } else {
    throw new Error(`launchctl print: ${printed.stderr.trim()}`);
  }
}

/** The status's lines. */
export function statusLines(place: ServicePlace, status: ServiceStatus): string[] {
  const launchd = !status.loaded ? "not loaded" : status.pid !== undefined ? `${status.state ?? "running"}, pid ${status.pid}` : `loaded, ${status.state ?? "not running"}`;
  return [
    `installed: ${status.installed ? servicePlistPath(place.home) : "no"}`,
    `launchd: ${launchd}`,
    `hub: ${status.answers ? `answers on ${socketPath(place.harnessHome)}` : "not answering"}`,
    `log: ${serviceLog(place.harnessHome)}`,
  ];
}

/** The user's login shell: the account's, else $SHELL. */
export function loginShell(): string {
  const user = userInfo();
  const executable = (path: string | undefined): path is string => {
    if (path === undefined || path === "") {
      return false;
    } else {
      try {
        accessSync(path, fsConstants.X_OK);
        return true;
      } catch {
        return false;
      }
    }
  };
  if (executable(user.shell ?? undefined)) {
    return user.shell ?? "";
  } else if (executable(process.env.SHELL)) {
    return process.env.SHELL ?? "";
  } else {
    throw new Error(`harness hub service: no login shell for ${user.username}`);
  }
}

/** A word for `-c` alike in sh, bash, zsh and fish: single quotes, nothing inside them that fish reads otherwise. */
function quoted(word: string): string {
  if (word.includes("'") || word.includes("\\")) {
    throw new Error(`harness hub service: ${word}: a path with ' or \\ cannot go through the login shell`);
  } else {
    return `'${word}'`;
  }
}

export type ServiceRun = {
  harnessHome: string;
  /** The harness the hub runs as (the profile's, as launchd started this one). */
  executable: string;
  shell: string;
  config?: string;
  /** Where TERM, INT and HUP come from (the process), passed on to the hub. */
  signals: NodeJS.EventEmitter;
  stderr: { write(text: string): unknown };
};

const PASSED_ON = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

/**
 * What launchd runs: after a window's hub, `harness hub` through the login shell; its code, or
 * 128+N for its signal N.
 */
export async function serviceRun(options: ServiceRun): Promise<number> {
  if (await socketAlive(socketPath(options.harnessHome))) {
    options.stderr.write("harness hub service: a harness window holds the hub; waiting for it to close\n");
    await untilNoHolder(options.harnessHome);
  } else {
    // nothing listens: the service's own
  }

  const command = ["exec", quoted(options.executable), "hub", ...(options.config !== undefined ? ["--config", quoted(resolve(options.config))] : [])].join(" ");
  const child = spawn(options.shell, ["-l", "-c", command], { stdio: "inherit", env: process.env });
  const forwards = PASSED_ON.map((signal) => {
    const forward = (): void => {
      child.kill(signal);
    };
    options.signals.on(signal, forward);
    return () => options.signals.off(signal, forward);
  });
  return await new Promise<number>((done) => {
    const end = (code: number): void => {
      for (const stop of forwards) {
        stop();
      }
      done(code);
    };
    child.on("error", (error) => {
      options.stderr.write(`harness hub service: ${options.shell}: ${error.message}\n`);
      end(1);
    });
    child.on("exit", (code, signal) => {
      if (code !== null) {
        end(code);
      } else if (signal !== null) {
        end(128 + (osConstants.signals[signal] ?? 0));
      } else {
        end(1);
      }
    });
  });
}

const USAGE = "usage: harness hub service install [--config F] | remove | status";

/** `harness hub service <run|install|remove|status>`. */
export async function hubService(harnessHome: string, args: string[]): Promise<void> {
  const [what, ...rest] = args;
  const place = servicePlace(process.env, harnessHome);
  if (place.platform !== "darwin") {
    process.stderr.write("harness hub service: macOS only; on Linux the hub's service is systemd's (the NixOS module, services.harness.hubs; docs/operations/install.md)\n");
    process.exit(EXIT_USAGE);
  } else {
    switch (what) {
      case "run": {
        const { values } = parseArgs({ args: rest, options: { config: { type: "string" } } });
        const code = await serviceRun({
          harnessHome,
          executable: stableHarness(place.executable),
          shell: loginShell(),
          ...(values.config !== undefined ? { config: values.config } : {}),
          signals: process,
          stderr: process.stderr,
        });
        process.exit(code);
        break;
      }
      case "install": {
        const { values } = parseArgs({ args: rest, options: { config: { type: "string" } } });
        const plist = await installService(place, values.config);
        process.stdout.write(`harness hub service: ${plist} written and loaded; its log ${serviceLog(harnessHome)}\n`);
        break;
      }
      case "remove": {
        const removed = await removeService(place);
        process.stdout.write(`harness hub service: ${removed.unloaded ? "unloaded" : "was not loaded"}; ${removed.removed ? `${servicePlistPath(place.home)} removed` : "no plist"}\n`);
        break;
      }
      case "status":
        process.stdout.write(`${statusLines(place, await serviceStatus(place)).join("\n")}\n`);
        break;
      default:
        process.stderr.write(`${USAGE}\n`);
        process.exit(EXIT_USAGE);
    }
  }
}
