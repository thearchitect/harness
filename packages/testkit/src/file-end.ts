// A test file's end: once its tests are over, its process ends by itself. nix/check.sh preloads this
// module into every test file's process (`node --test --import`). It keeps where each timer that
// holds the process was made; when the file's tests are over it tells the watchdog (`ending`), whose
// ticks then hold nothing. A process that lives on in silence for the watchdog's bound is a hang of
// its own — a timer, a socket or a child of the product or the test holds it: what holds it, every
// timer left with where it was made, each socket, pipe and child process left with where it was made,
// its descriptor, its addresses and the process at its other end, and the processes below it are
// told, and the process ends failed. Before this, only the run's own guard (nix/check.sh) ended such
// a file, saying nothing.

import { createHook } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Server } from "node:net";
import { relative } from "node:path";
import { after } from "node:test";
import timers from "node:timers";
import { descendantsTable, watchdog } from "./watchdog.ts";
import { endStandsWithProcess } from "./stand/orphans.ts";

// stopped by a signal, the file's process ends its stands' browsers, which outlive their hubs
endStandsWithProcess();

/** A test's own bound of silence for a file's end (file-end.test.ts: its fixtures end in a few ticks). */
const ticks = Number(process.env.HARNESS_TEST_SILENT_TICKS ?? "");
if (ticks > 0) {
  watchdog.bound(ticks);
} else {
  // the watchdog's own bound
}

/** The timers alive, with where each was made: a fired timeout and a cleared timer leave. */
const made = new Map<NodeJS.Timeout, Error>();
const PROMISIFY = Symbol.for("nodejs.util.promisify.custom");

type Start = (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => NodeJS.Timeout;

function kept(start: Start, once: boolean): Start {
  const wrapped: Start = (callback, delay, ...args) => {
    const site = new Error("made");
    const timer = start(
      (...given: unknown[]) => {
        if (once) {
          made.delete(timer);
        } else {
          // an interval lives on until cleared
        }
        callback(...given);
      },
      delay,
      ...args,
    );
    made.set(timer, site);
    return timer;
  };
  // `util.promisify(setTimeout)` keeps working
  Object.assign(wrapped, { [PROMISIFY]: (start as unknown as Record<symbol, unknown>)[PROMISIFY] });
  return wrapped;
}

function cleared(clear: (timer?: NodeJS.Timeout | string | number) => void): (timer?: NodeJS.Timeout | string | number) => void {
  return (timer) => {
    if (typeof timer === "object") {
      made.delete(timer);
    } else {
      // an id or nothing: what it cleared is found destroyed when told
    }
    clear(timer);
  };
}

const setTimeoutKept = kept(timers.setTimeout as unknown as Start, true);
const setIntervalKept = kept(timers.setInterval as unknown as Start, false);
const clearTimeoutKept = cleared(timers.clearTimeout as (timer?: NodeJS.Timeout | string | number) => void);
const clearIntervalKept = cleared(timers.clearInterval as (timer?: NodeJS.Timeout | string | number) => void);
for (const target of [globalThis as unknown as Record<string, unknown>, timers as unknown as Record<string, unknown>]) {
  target.setTimeout = setTimeoutKept;
  target.setInterval = setIntervalKept;
  target.clearTimeout = clearTimeoutKept;
  target.clearInterval = clearIntervalKept;
}
// `import { setTimeout } from "node:timers"` gets them too
syncBuiltinESMExports();

/** The kinds of handle that hold a process by themselves and are made in its code: sockets, pipes, child processes. */
const HANDLES = new Set(["TCPWRAP", "TCPSERVERWRAP", "PIPEWRAP", "PIPESERVERWRAP", "PROCESSWRAP"]);

/** Where each such handle was made (its native object); one that is gone leaves with it. */
const handlesMade = new WeakMap<object, Error>();
createHook({
  init(_id, type, _trigger, resource) {
    if (HANDLES.has(type)) {
      handlesMade.set(resource, new Error("made"));
    } else {
      // a request, a timer, a promise: told otherwise, or never holding the process
    }
  },
}).enable();

/** Where a timer or a handle was made: the first frames outside this module and node's own. */
function site(error: Error): string {
  const frames = (error.stack ?? "")
    .split("\n")
    .slice(1)
    .map((line) => line.trim().replace(/^at /, ""))
    .filter((line) => !line.includes("node:") && !line.includes("(<anonymous>)") && !line.includes("/testkit/src/file-end.ts"))
    .slice(0, 3)
    .map((line) => line.replace(/file:\/\/(\/[^:)]+)/g, (_whole, path: string) => relative(process.cwd(), path)));
  return frames.length > 0 ? frames.join("\n      ") : "(where unknown)";
}

/** What holds the process: its resources, the parties of the system under test left up, the timers left with where each was made, the processes below it. */
function holding(silence: number, parties: string[]): string {
  const left = [...made].filter(([timer]) => !(timer as unknown as { _destroyed?: boolean })._destroyed && timer.hasRef());
  return [
    `the test file's tests are over, but its process did not end: silent for ${silence} ticks`,
    `what holds it: ${process.getActiveResourcesInfo().join(", ")}`,
    "parties left up (a teardown that did not end them, or did not run):",
    ...(parties.length > 0 ? parties : ["  (none)"]),
    "timers left:",
    ...(left.length > 0 ? left.map(([, error]) => `  a timer made at ${site(error)}`) : ["  (none: a socket, a server or a child process above)"]),
    "handles left:",
    ...handlesLeft(),
    "--- the processes",
    descendantsTable(),
  ].join("\n");
}

/** A handle's native object, as node keeps it under its owner (a socket, a server, a child process). */
type Native = {
  fd?: number;
  pid?: number;
  getsockname?(out: Address): number;
  getpeername?(out: Address): number;
};
type Address = { address?: string; port?: number };

/** A descriptor open in some process, as the system lists it. */
type Open = { pid: number; command: string; fd: string; type: string; device: string; name: string };

/** Each handle that holds the process: what it is, where it was made, its descriptor and addresses, the process at its other end. */
function handlesLeft(): string[] {
  const owners = (process as unknown as { _getActiveHandles(): object[] })._getActiveHandles();
  const table = openDescriptors();
  const lines = owners.flatMap((owner) => {
    const native = ((owner as { _handle?: Native | null })._handle ?? owner) as Native;
    const error = handlesMade.get(native);
    const where = error !== undefined ? `, made at ${site(error)}` : "";
    const kind = native.constructor.name;
    if (native.fd !== undefined && native.fd >= 0 && native.fd <= 2) {
      return [`  fd ${native.fd}: the process's own standard stream (its runner reads it)`];
    } else if (kind === "Process") {
      // on one line: an argument may be a script of several
      const command = ((owner as { spawnargs?: string[] }).spawnargs ?? []).join(" ").replace(/\s+/g, " ");
      return [`  a child process, pid ${String(native.pid)} (${command})${where}`];
    } else if (kind === "TCP" || kind === "Pipe") {
      const own: Address = {};
      const peer: Address = {};
      native.getsockname?.(own);
      native.getpeername?.(peer);
      const server = owner instanceof Server;
      const what = kind === "TCP" ? (server ? "a TCP server" : "a TCP socket") : server ? "a unix socket's server" : "a pipe or a unix socket";
      const addresses = own.port !== undefined ? `, ${shown(own)}${peer.port !== undefined ? ` → ${shown(peer)}` : ""}` : "";
      const other = server ? [] : [`    the other end: ${otherEnd(native.fd ?? -1, own, peer, table)}`];
      return [`  ${what}, fd ${String(native.fd)}${addresses}${where}`, ...other];
    } else {
      return [`  a ${owner.constructor.name}${where}`];
    }
  });
  return lines.length > 0 ? lines : ["  (none)"];
}

function shown(address: Address): string {
  return `${address.address?.includes(":") === true ? `[${address.address}]` : String(address.address)}:${String(address.port)}`;
}

/** The processes holding a descriptor's other end (this one among them, when it holds both). */
function otherEnd(fd: number, own: Address, peer: Address, table: Open[] | string): string {
  if (typeof table === "string") {
    return table; // the system's list could not be read: why
  } else {
    const mine = table.find((open) => open.pid === process.pid && open.fd === String(fd));
    // the processes found, or why there is no way to know
    let ends: Open[] | string;
    if (peer.port !== undefined) {
      // a TCP connection: the socket from its peer's address to this one's
      const reverse = `${shown(peer)}->${shown(own)}`;
      const inode = tcpInode(peer, own);
      ends = table.filter((open) => (process.platform === "linux" ? inode !== undefined && open.device === inode : open.name === reverse));
    } else if (mine === undefined) {
      ends = [];
    } else if (process.platform === "linux" && mine.device.startsWith("socket:")) {
      // a unix socket (a child's stdio): /proc names no peer, the kernel's socket table through ss does
      const peers = unixPeers();
      const peerInode = peers?.get(mine.device.slice("socket:[".length, -1));
      ends = peers === undefined ? "unknown on this system (unix socket)" : table.filter((open) => peerInode !== undefined && open.device === `socket:[${peerInode}]`);
    } else if (process.platform === "linux") {
      // a pipe: the same pipe:[inode] in another process
      ends = table.filter((open) => open.device === mine.device && open.device.startsWith("pipe:") && open !== mine);
    } else {
      // macOS: a pipe or unix socket names its peer's address (`->0x…`), the peer's device is that address
      const peerDevice = mine.name.startsWith("->") ? mine.name.slice(2) : undefined;
      ends = table.filter((open) => peerDevice !== undefined && open.device === peerDevice);
    }
    if (typeof ends === "string") {
      return ends;
    } else {
      const told = ends.map((open) => `pid ${open.pid}${open.pid === process.pid ? " (this process)" : ""} ${open.command} (fd ${open.fd})`);
      return told.length > 0 ? told.join(", ") : `not found${mine !== undefined ? ` (${mine.type} ${mine.name || mine.device})` : ""}`;
    }
  }
}

/**
 * Linux: each unix socket's inode to its peer's, from `ss -x` (iproute2's view of the kernel's
 * sock_diag); undefined where there is no ss to tell it (a build's sandbox).
 */
function unixPeers(): Map<string, string> | undefined {
  const listed = spawnSync("ss", ["-xaH"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (listed.error !== undefined || listed.status !== 0) {
    return undefined;
  } else {
    // `u_str ESTAB 0 0 <local address> <inode> <peer address> <peer's inode>`: from the end, an address may hold spaces
    const peers = new Map<string, string>();
    for (const fields of listed.stdout.split("\n").map((line) => line.trim().split(/\s+/))) {
      const inode = fields.at(-3);
      const peerInode = fields.at(-1);
      if (fields.length >= 8 && inode !== undefined && peerInode !== undefined && /^\d+$/.test(inode) && /^[1-9]\d*$/.test(peerInode)) {
        peers.set(inode, peerInode);
      } else {
        // a listening socket, or one with no peer (0)
      }
    }
    return peers;
  }
}

/** Linux: the inode of the loopback socket from `from` to `to` (/proc/net/tcp), as its descriptors name it. */
function tcpInode(from: Address, to: Address): string | undefined {
  if (process.platform !== "linux") {
    return undefined;
  } else {
    const end = (address: Address): string =>
      `${(address.address ?? "").split(".").reverse().map((part) => Number(part).toString(16).toUpperCase().padStart(2, "0")).join("")}:${(address.port ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
    const row = readOr("/proc/net/tcp")
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .find((fields) => fields[1] === end(from) && fields[2] === end(to));
    return row !== undefined ? `socket:[${row[9]}]` : undefined;
  }
}

function readOr(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/**
 * Every descriptor open on the machine, as far as this user can see: Linux's /proc (a descriptor's
 * link in `device`), macOS's lsof (its device and name). A string: why there is none.
 */
function openDescriptors(): Open[] | string {
  if (process.platform === "linux") {
    const pids = readdirSync("/proc").filter((name) => /^\d+$/.test(name));
    return pids.flatMap((pid) => {
      let fds: string[];
      try {
        fds = readdirSync(`/proc/${pid}/fd`);
      } catch {
        return []; // gone, or another user's
      }
      const command = readOr(`/proc/${pid}/comm`).trim();
      return fds.flatMap((fd) => {
        try {
          const link = readlinkSync(`/proc/${pid}/fd/${fd}`);
          return [{ pid: Number(pid), command, fd, type: link.replace(/:.*$/, ""), device: link, name: "" }];
        } catch {
          return []; // closed meanwhile
        }
      });
    });
  } else {
    const listed = spawnSync("/usr/sbin/lsof", ["-nP", "-F", "pcftdn"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (listed.error !== undefined) {
      return `unknown: lsof did not run (${listed.error.message})`;
    } else {
      // lsof's fields, one a line: a process (p, c), then each of its descriptors (f, t, d, n)
      const opens: Open[] = [];
      let pid = 0;
      let command = "";
      for (const line of listed.stdout.split("\n")) {
        const [field, value] = [line.slice(0, 1), line.slice(1)];
        const last = opens.at(-1);
        if (field === "p") {
          pid = Number(value);
        } else if (field === "c") {
          command = value;
        } else if (field === "f") {
          opens.push({ pid, command, fd: value, type: "", device: "", name: "" });
        } else if (last !== undefined && (field === "t" || field === "d" || field === "n")) {
          last[field === "t" ? "type" : field === "d" ? "device" : "name"] = value;
        } else {
          // an empty line, or a field not asked for
        }
      }
      return opens;
    }
  }
}

after(() => {
  watchdog.ending((silence, parties) => {
    process.exitCode = 1;
    // the report reaches the runner before the process goes; then the process goes at once, killed:
    // process.exit waits for the loop's workers, and the one that holds it may be blocked in the
    // system for good (an open of a pipe no one reads)
    process.stderr.write(`[watchdog] ${holding(silence, parties)}\n`, () => process.kill(process.pid, "SIGKILL"));
  });
});
