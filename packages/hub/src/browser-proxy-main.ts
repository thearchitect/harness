// The machine's browser's own proxy (docs/operations/proxy.md): a gateway (gateway.ts) on the ports
// the browser was launched with, beside the browser under its holder (nix/browser-holder.c), which
// starts it again when it ends. It outlives the hub: the hub, while it runs, gives it its way —
// the operator's proxy, or off (the system's proxy of its environment, else straight) — and it keeps
// it in memory alone. Started without one, it holds what comes for a moment and then refuses it
// (`not_configured`): nothing goes past the proxy the operator chose.
//
//   browser-proxy --dir <the browser's run directory>
//
// It reads `ports` there (one a line), listens on each (a port taken: exit 3, the holder tries
// again), and on `proxy.sock` (0600, one client: the browser host) speaks JSON lines:
//   host → { config: { remote?: { url, direct } } }   the way from now on (no remote: off)
//          { exit: true }                             give way to a new one (exit 0: started again at once)
//   proxy → { hello: { version } }, then { state: { configured, failure? } } at each change
// Once it listens on every port and its socket it writes `ready` on stdout: the holder starts Chrome
// then (nix/browser-holder.c). Its stdin's end (the holder's: the browser ended) is its own. Its log: source `browser-proxy`, no
// site's address in it but a failed connection's target (`browser_proxy_failed`, with its step and
// the proxy's answer).

process.env.UV_THREADPOOL_SIZE ??= "64"; // names resolved for many sites at once (the pool is made at its first use)

import { chmodSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { LogFiles } from "./log-files.ts";
import { decodeRecord, encodeRecord, LineDecoder } from "#protocol/framing.ts";
import { layoutOf } from "#protocol/layout.ts";
import { systemProxy } from "#protocol/system-proxy.ts";
import { BROWSER_PROXY_VERSION, type BrowserProxyCommand, type BrowserProxyMessage } from "#protocol/browsers.ts";
import { Gateway } from "#proxy/gateway.ts";

/** How long a connection waits for the first way before it is refused: the tabs Chrome restores as it opens. */
const WAIT_FOR_CONFIG_MS = 10_000;

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { dir: { type: "string" } }, strict: true });
  const dir = values.dir;
  const home = process.env.HARNESS_HOME;
  if (dir === undefined || home === undefined) {
    process.stderr.write("browser-proxy --dir <run directory> (HARNESS_HOME set)\n");
    process.exit(2);
  } else {
    const log = new LogFiles(layoutOf(home).log, "browser-proxy");
    let client: Socket | undefined;
    const tell = (): void => {
      const failure = gateway.problem();
      client?.write(encodeRecord({ state: { configured: gateway.configured, ...(failure !== undefined ? { failure } : {}) } } satisfies BrowserProxyMessage));
    };
    const gateway = new Gateway({
      log: (event) => log.log(event.event.endsWith("failed") ? "warn" : "info", event.event, Object.fromEntries(Object.entries(event).filter(([key]) => key !== "event"))),
      system: systemProxy(process.env),
      changed: tell,
      now: Date.now,
      waitForMode: WAIT_FOR_CONFIG_MS,
    });
    const ports = readFileSync(join(dir, "ports"), "utf8")
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((port) => Number.isInteger(port) && port > 0);
    try {
      await gateway.listenAt(ports, "browser");
    } catch (error) {
      log.log("error", "browser_proxy_port_taken", { error: String(error) });
      process.exit(3);
    }

    const socketPath = join(dir, "proxy.sock");
    rmSync(socketPath, { force: true });
    const control = createServer((socket) => {
      if (client !== undefined) {
        socket.destroy(); // one client: the browser host
      } else {
        client = socket;
        socket.on("error", () => undefined);
        socket.on("close", () => (client = client === socket ? undefined : client));
        socket.write(encodeRecord({ hello: { version: BROWSER_PROXY_VERSION } } satisfies BrowserProxyMessage));
        tell();
        const decoder = new LineDecoder();
        socket.on("data", (chunk: Buffer) => {
          for (const line of decoder.push(chunk)) {
            const decoded = decodeRecord(line);
            const command = decoded.ok ? (decoded.record as BrowserProxyCommand) : undefined;
            if (command === undefined) {
              log.log("warn", "browser_proxy_malformed", {});
            } else if ("exit" in command) {
              log.log("info", "browser_proxy_give_way", {});
              void end(0);
            } else {
              const remote = command.config.remote;
              gateway.configure(remote !== undefined ? { enabled: true, url: remote.url, direct: remote.direct } : { enabled: false });
              log.log("info", "browser_proxy_configured", { via: remote !== undefined ? "remote" : "own" });
              tell();
            }
          }
        });
      }
    });
    await new Promise<void>((resolve) => control.listen(socketPath, resolve));
    chmodSync(socketPath, 0o600);
    log.log("info", "browser_proxy_start", { ports: ports.length });
    // listening: the holder starts Chrome now (its first start's stdout; /dev/null at a start again)
    process.stdout.write("ready\n");

    const end = async (code: number): Promise<void> => {
      control.close();
      rmSync(socketPath, { force: true });
      await gateway.close();
      log.log("info", "browser_proxy_end", {});
      log.close();
      process.exit(code);
    };
    process.stdin.resume();
    process.stdin.on("end", () => void end(0));
    process.stdin.on("error", () => void end(0));
    process.on("SIGTERM", () => void end(0));
  }
}

await main();
