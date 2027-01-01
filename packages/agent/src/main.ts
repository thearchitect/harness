// harness-agent: one pi session in its own process, driven over HAP on fd 3 (a socket pair the hub
// opens; stdout and stderr stay free for diagnostics, so no stray print can corrupt the stream).
//
//   harness-agent --cwd <dir> [--session-file <path> | --session-id <id>] [--parent-session <path>]
//
// A new session takes the id the hub gave it (--session-id); its tab is there before the agent. A
// subagent's launch comes in HARNESS_SUBAGENT (JSON), taken out of the environment at once: the
// processes it starts (tools, Claude, a harness with its own hub) are no subagents.
//
// Exits on EOF of the stream or SIGTERM: it stops its tasks, disposes the runtime, writes its last
// records and ends its side of the stream (channel.ts: half-open), then exits.

import { parseArgs } from "node:util";
import { registerLazyBedrockProvider } from "@earendil-works/pi-ai/lazy-bedrock-provider";
import { registerLazyOAuthFlows } from "@earendil-works/pi-ai/lazy-oauth";
import { openChannel, stderrNow } from "./channel.ts";
import { HapOutput } from "./hap-output.ts";
import { decodeRecord, LineDecoder } from "#protocol/framing.ts";
import type { HapEvent } from "#protocol/hap.ts";
import type { AgentSettingGroup } from "#protocol/hub.ts";
import { AGENT_DIR_ENV, layoutOf } from "#protocol/layout.ts";
import { errorFields } from "#protocol/log.ts";
import { agentLogger } from "./agent-log.ts";
import { SUBAGENT_ENV, type HarnessState, type StartedSubagent } from "#protocol/state.ts";
import { HubChildren } from "./children.ts";
import { createHarnessExtension } from "#extension/index.ts";
import { HapServer } from "./hap-server.ts";
import { InteractionHub } from "./interactions.ts";
import { bundleLayout, dataDir } from "./paths.ts";
import { createHarnessRuntime } from "./runtime.ts";
import { mcEnv, mcForce, mcPaths } from "#extension/magic-context/config.ts";
import { installProviderGate, onGateRefusal } from "#extension/core/provider-gate.ts";

async function main(): Promise<void> {
  // pi-ai's Bedrock and login flows load on first use by literal imports: in the bundle, chunks of its own
  registerLazyBedrockProvider();
  registerLazyOAuthFlows();
  // every connection of the process through the hub's gateway, before anything connects
  installProviderGate();

  const { values } = parseArgs({
    options: {
      cwd: { type: "string" },
      "session-file": { type: "string" },
      "session-id": { type: "string" },
      "parent-session": { type: "string" },
      stdio: { type: "boolean" },
    },
  });
  const launched = process.env[SUBAGENT_ENV];
  delete process.env[SUBAGENT_ENV];
  const subagent = launched !== undefined ? (JSON.parse(launched) as StartedSubagent) : undefined;
  const cwd = values.cwd ?? process.cwd();
  const home = dataDir();
  const layout = layoutOf(home);
  // the library reads its directory (settings, auth, models, MCP servers) from here, extensions included
  process.env[AGENT_DIR_ENV] = layout.agent;
  // harness's own magic-context, apart from any other on the machine: its data and configuration in the home
  Object.assign(process.env, mcEnv(layout));
  process.env.PI_SKIP_VERSION_CHECK = "1";
  process.env.PI_CACHE_RETENTION ??= "long";
  process.chdir(cwd);

  const channel = openChannel(values.stdio === true);
  // a hub that does not take what the agent writes ends the agent, its reason told (the hub's crash reason reads it)
  const output = new HapOutput(channel.sink, (bytes) => {
    stderrNow(`[harness-agent] connection_overrun: ${bytes} bytes waited for the hub`);
    process.exit(1);
  });
  const write = (record: object): void => output.write(record);

  const log = agentLogger(write);
  onGateRefusal((host) => log.warn("provider_direct_refused", { host }));
  // an error nothing caught ends the agent; its stack goes to stderr at once (the hub's log of the
  // agent has it even though the process exits next), then to the stream's log if it still can
  const fatal = (event: string, error: unknown): void => {
    stderrNow(`[harness-agent] ${event}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    log.error(event, errorFields(error));
    process.exit(1);
  };
  process.on("uncaughtException", (error) => fatal("uncaught", error));
  process.on("unhandledRejection", (reason) => fatal("unhandled_rejection", reason));

  let server: HapServer | undefined;
  const pending: HapEvent[] = [];
  const emit = (event: HapEvent): void => {
    if (server !== undefined) {
      server.emit(event);
    } else {
      pending.push(event); // state published while the runtime starts: sent after hello
    }
  };

  // the session's timers told while the runtime starts (its session's start restores them): the
  // hub reads nothing before hello, and each record is the whole set, so the last of each session goes after it
  let helloSaid = false;
  const timersBeforeHello = new Map<string, object>();
  const tellTimers = (session: string, file: string, timers: { taskId: string; at: number }[]): void => {
    const record = { type: "harness_timers", session, file, timers };
    if (helloSaid) {
      write(record);
    } else {
      timersBeforeHello.set(session, record);
    }
  };

  const hub = new InteractionHub(emit, log);
  const children = new HubChildren((frame) => write({ type: "harness_hub", frame }));
  // settings this agent wrote of a group it writes itself: the hub tells every client and agent
  const settingsChanged = (group: AgentSettingGroup, keys: string[]): void =>
    void children.request("settings_changed", { group, keys }).catch((error: unknown) => log.warn("settings_changed_failed", { group, keys, ...errorFields(error) }));
  const { factory, controller } = createHarnessExtension({
    interactions: hub,
    log,
    publishState: (state: HarnessState) => emit({ type: "harness_state", state }),
    publishLane: (lane, record, key) => emit({ type: "harness_lane", lane, record, ...(key !== undefined ? { key } : {}) }),
    dataDir: home,
    children,
    hub: children,
    settingsChanged,
    subagent,
    ...(values["parent-session"] !== undefined ? { parentSession: values["parent-session"] } : {}),
    // for the hub alone: it keeps the latest of each subscription and tells every agent (harness_limits)
    tellLimits: (provider, limits, at) => write({ type: "harness_limits_told", provider, limits, at }),
    // for the hub alone: it starts the session's agent at a timer's time (hub/schedules.json)
    tellTimers,
    // for the hub alone: it gives a task's terminal to the clients that show it (tty_open)
    tellTty: (taskId, change) => write({ type: "harness_tty", taskId, change }),
    // pi tells how the prompt went once it is queued or its run has begun (never after the run)
    steer: (text) =>
      new Promise<void>((resolve) => {
        runtime.session.prompt(text, { streamingBehavior: "steer", expandPromptTemplates: false, source: "extension", preflightResult: () => resolve() }).then(
          () => resolve(),
          (error: unknown) => {
            log.error("steer_failed", errorFields(error));
            resolve();
          },
        );
      }),
  });

  // magic-context reads its configuration as the runtime loads it: live compaction alone, said before
  try {
    mcForce(mcPaths(cwd, layout));
  } catch (error) {
    log.warn("magic_context_forced", errorFields(error));
  }

  const bundle = bundleLayout();
  const runtime = await createHarnessRuntime({
    cwd,
    agentDir: layout.agent,
    sessionsDir: layout.sessions,
    sessionFile: values["session-file"],
    sessionId: values["session-id"],
    parentSession: values["parent-session"],
    extensionFactories: [factory],
    extensionPaths: bundle.extensionPaths,
    skillPaths: bundle.skillPaths,
    openUrl: (url) => emit({ type: "harness_ui", method: "open_url", url }),
    takeSessionInstructions: (entries) => controller.takeSessionInstructions(entries),
  });
  for (const diagnostic of runtime.takeUnreportedDiagnostics()) {
    process.stderr.write(`[harness-agent] ${diagnostic.type}: ${diagnostic.message}\n`);
    log.log(diagnostic.type === "error" ? "error" : "warn", "diagnostic", { kind: diagnostic.type, message: diagnostic.message });
  }
  const session = runtime.session;
  log.info("agent_start", {
    harness: bundle.version,
    node: process.version,
    pid: process.pid,
    cwd,
    sessionFile: session.sessionFile,
    sessionId: session.sessionId,
    model: session.model !== undefined ? `${session.model.provider}/${session.model.id}` : undefined,
    extensions: bundle.extensionPaths.length,
    ...(bundle.skipped.length > 0 ? { skippedPackages: bundle.skipped } : {}),
  });

  server = new HapServer({ runtime, controller, hub, harnessVersion: bundle.version, output: write, streamMarks: () => ({ seq: output.seq, rev: output.rev }), onNodeFrame: (frame) => children.receive(frame), log, agentDir: layout.agent, settingsChanged });
  await server.start();
  for (const event of pending.splice(0)) {
    server.emit(event);
  }
  children.ready();
  helloSaid = true;
  for (const record of timersBeforeHello.values()) {
    write(record);
  }
  timersBeforeHello.clear();

  let stopping = false;
  const shutdown = async (code: number): Promise<void> => {
    if (stopping) {
      return;
    } else {
      stopping = true;
      await controller.tasks.stopAll();
      await server?.dispose();
      // the last records reach the hub before the process ends: what waits for it, then the channel's end
      await output.flushed();
      await channel.close();
      process.exit(code);
    }
  };

  const decoder = new LineDecoder();
  const onLine = (line: string): void => {
    const decoded = decodeRecord(line);
    if (decoded.ok) {
      void server?.handle(decoded.record);
    } else {
      write({ type: "harness_response", id: "", ok: false, error: { code: "invalid_record", message: decoded.error } });
    }
  };
  const input = channel.input;
  input.on("data", (chunk: Buffer) => decoder.push(chunk).forEach(onLine));
  input.on("end", () => {
    decoder.end().forEach(onLine);
    void shutdown(0);
  });
  process.on("SIGTERM", () => void shutdown(143));
  process.on("SIGHUP", () => void shutdown(129));
}

main().catch((error: unknown) => {
  stderrNow(`[harness-agent] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  process.exit(1);
});
