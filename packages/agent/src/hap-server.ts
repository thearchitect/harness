// The HAP server of one harness-agent: pi's RPC commands, responses and session events pass
// through as pi defines them (docs/rpc.md); harness requests (harness_*) are answered here. One
// ordered stream: a snapshot answered at some point is followed by every later event, which is
// what makes "snapshot + tail" consistent for a client the hub attaches mid-run.

import { type AgentSession, type AgentSessionEvent, type AgentSessionRuntime, type RpcCommand } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { byCodePoint } from "#protocol/order.ts";
import type { ForwardedRequest, HapEvent, HapRequest, HapRequestType, SessionView, SnapshotData } from "#protocol/hap.ts";
import type { AgentSettingGroup } from "#protocol/hub.ts";
import { clientRequestId, isHapRequest } from "#protocol/hap.ts";
import { contentText } from "@earendil-works/pi-ai";
import { TakenPrompts, type PromptDisposition } from "./taken.ts";
import { checkHapRequest } from "#protocol/schemas.ts";
import { PROTOCOL_VERSION } from "#protocol/version.ts";
import { HarnessError, toProtocolError } from "#protocol/errors.ts";
import { getBuiltinProviders } from "@earendil-works/pi-ai/providers/all";
import { applyGatePolicy } from "#extension/core/provider-gate.ts";
import { sessionSecrets } from "#extension/tools/secrets.ts";
import { JUNIOR_MODELS } from "#extension/magic-context/historian-choice.ts";
import type { HarnessController } from "#extension/index.ts";
import type { ProviderLimits } from "#protocol/limits.ts";
import type { InteractionHub } from "./interactions.ts";
import { login, loginProviders } from "./login.ts";
import { ensureTheme, createUiContext } from "./ui-context.ts";
import { ComponentBridge } from "./component-bridge.ts";
import { getTheme } from "./theme.ts";
import { laneMessages } from "#protocol/lanes.ts";
import { JournalTell } from "./journal.ts";
import type { Logger } from "#protocol/log.ts";
import { logSessionEvent } from "./agent-log.ts";
import { inventory, nameRoots, toolSchemaFindings, toolSchemaProblems, type ToolSchemaFinding } from "./inventory.ts";
import { INVENTORY_ENTRY, nextInventoryEntry, type InventoryEntryData } from "#protocol/inventory.ts";
import { customData, ENTRY_TYPES, isCustom, writeEntry } from "#protocol/documents/entries.ts";
import { ResourceWatch } from "./resource-watch.ts";
import { keepSession } from "./keep-session.ts";
import { treeRows, type TreeEntry } from "#protocol/tree.ts";
import { modelListing, setDefaultModel, setFavorite, setModelLevel } from "./favorites.ts";

type Output = (record: object) => void;

/**
 * pi's RPC commands harness accepts: a message while the model works is steering, the queue reaches
 * the model whole (piSettings), so follow-up and the queue modes are unknown commands here.
 */
type PiCommand = Exclude<RpcCommand, { type: "follow_up" | "set_steering_mode" | "set_follow_up_mode" }>;

/** What the operator does in a client (not its window's own business: reads, its size): that client is the one they work in. */
const OPERATOR_ACTIONS: ReadonlySet<HapRequestType> = new Set<HapRequestType>([
  "harness_prompt",
  "harness_interrupt",
  "harness_interaction_response",
  "harness_component_input",
  "harness_component_mouse",
]);

type ToolInFlight = { toolCallId: string; toolName: string; args: unknown; partialResult?: unknown };

export type HapServerOptions = {
  runtime: AgentSessionRuntime;
  controller: HarnessController;
  hub: InteractionHub;
  harnessVersion: string;
  output: Output;
  /** The number of the last record and the revision of the last whole value `output` wrote (hap-output.ts): a snapshot's `seq` and `rev`. */
  streamMarks(): { seq: number; rev: number };
  /** A frame of the agent's own client connection to its hub. */
  onNodeFrame(frame: unknown): void;
  /** The agent's log (agent-log.ts). */
  log: Logger;
  /** pi's agent directory (its settings and instructions are the session's too). */
  agentDir: string;
  /** Settings of a group the agent writes itself were written here (the panel's, the model lists'): the hub tells everyone. */
  settingsChanged(group: AgentSettingGroup, keys: string[]): void;
};

export class HapServer {
  private readonly runtime: AgentSessionRuntime;
  private readonly controller: HarnessController;
  private readonly hub: InteractionHub;
  private readonly harnessVersion: string;
  private readonly onNodeFrame: (frame: unknown) => void;
  private readonly output: Output;
  /** What the hub is told of the journal's writes (journal.ts). */
  private readonly journal: JournalTell;
  /** The leaf the last harness_session told (undefined: none told yet). */
  private toldLeaf: string | null | undefined;
  private readonly streamMarks: () => { seq: number; rev: number };
  private unsubscribe: (() => void) | undefined;
  private partialMessage: unknown;
  private readonly tools = new Map<string, ToolInFlight>();
  private readonly status: Record<string, string> = {};
  private readonly bridge: ComponentBridge;
  /** What changed of what the session loaded: shown until it reloads. */
  private readonly resources: ResourceWatch;
  private readonly agentDir: string;
  private readonly settingsChanged: (group: AgentSettingGroup, keys: string[]) => void;
  /** harness_prompt requests in their order of arrival (each one taken before the next sets its mode). */
  private prompts: Promise<unknown> = Promise.resolve();
  /** The operator's prompts until their messages enter the context: each told taken then (harness_taken). */
  private readonly taken = new TakenPrompts((request) => this.emit({ type: "harness_taken", request }));

  private readonly log: Logger;
  /** The tools' schema findings of the first bind, logged once hello is told: the hub takes no record before it. */
  private findingsBeforeHello: ToolSchemaFinding[] | undefined = [];

  constructor(options: HapServerOptions) {
    this.runtime = options.runtime;
    this.controller = options.controller;
    this.hub = options.hub;
    this.harnessVersion = options.harnessVersion;
    this.log = options.log;
    this.onNodeFrame = options.onNodeFrame;
    this.output = options.output;
    this.streamMarks = options.streamMarks;
    this.journal = new JournalTell(
      (bytes) => this.output({ type: "harness_journal", bytes }),
      (entry) => this.afterWrite(entry),
    );
    this.bridge = new ComponentBridge((event) => this.emit(event), getTheme);
    this.agentDir = options.agentDir;
    this.settingsChanged = options.settingsChanged;
    this.resources = new ResourceWatch((changed) => {
      this.controller.resourcesChanged(changed);
      if (changed.length > 0) {
        // what the session loaded changed: it reloads by itself, as Ctrl+R asks (the extension's /reload)
        this.log.info("resources_changed", { paths: changed.map((resource) => resource.path) });
        this.runCommand("/reload");
      } else {
        // loaded again, or back as it was: nothing to reload
      }
    });
  }

  private get session(): AgentSession {
    return this.runtime.session;
  }

  /** Records from the harness side (state, interactions, ui) go through here; statuses are kept for snapshots. */
  emit(event: HapEvent): void {
    if (event.type === "harness_ui" && event.method === "status") {
      if (event.text === undefined) {
        delete this.status[event.key];
      } else {
        this.status[event.key] = event.text;
      }
    } else {
      // kept only in the stream
    }
    this.output(event);
    if (event.type === "harness_state" && this.unsubscribe !== undefined) {
      // harness changes the model and thinking level too (model references), which pi reports to nobody
      this.tellSession();
    } else {
      // other records leave the session view as it is
    }
  }

  /** The session's view, told (harness_session): its leaf is the one told last. */
  private tellSession(): void {
    const session = this.view();
    this.toldLeaf = session.leaf;
    this.output({ type: "harness_session", session });
  }

  /** The session's view told when its leaf moved since it was last told (an entry appended, a move in the tree). */
  private tellLeaf(): void {
    if (this.toldLeaf !== undefined && this.session.sessionManager.getLeafId() !== this.toldLeaf) {
      this.tellSession();
    } else {
      // the leaf told already (or the agent not ready yet: its hello tells it)
    }
  }

  /**
   * An entry pi appended, told to the hub already (journal.ts): the leaf it moved to is told; an
   * operator's command recorded before the session's file is there keeps the file now (by the
   * invariant, a session with an entry is not empty; pi writes its file only with a conversation).
   */
  private afterWrite(entry: unknown): void {
    const manager = this.session.sessionManager;
    const message = (entry as { type?: unknown; message?: { role?: unknown } }).message;
    const file = manager.getSessionFile();
    if ((entry as { type?: unknown }).type === "message" && message?.role === "bashExecution" && file !== undefined && !existsSync(file)) {
      this.keep("operator_command");
    } else {
      // a conversation's entry: pi wrote it (or keeps it until the conversation)
    }
    this.tellUnwritten();
    this.tellLeaf();
  }

  /** Whether entries not written were told last (an empty list follows once the file is written). */
  private unwrittenTold = false;

  /** The entries pi holds while it has written no file; none once it has (the journal has them). */
  private unwritten(): unknown[] {
    const manager = this.session.sessionManager;
    const file = manager.getSessionFile();
    return file !== undefined && existsSync(file) ? [] : manager.getEntries();
  }

  /** The entries not written yet, told whole at each change; once the file is written, that they are gone. */
  private tellUnwritten(): void {
    const entries = this.unwritten();
    if (this.toldLeaf === undefined) {
      return; // the agent not ready yet: its snapshots tell them
    } else if (entries.length > 0 || this.unwrittenTold) {
      this.unwrittenTold = entries.length > 0;
      this.emit({ type: "harness_unwritten", entries });
    } else {
      // nothing unwritten, nor told
    }
  }

  /** The session's file written now if it is not yet (keep-session.ts); a file written is told to the hub. */
  private keep(why: "workspace" | "operator_command"): void {
    const manager = this.session.sessionManager;
    try {
      const kept = keepSession(manager);
      this.log.info("session_keep", { kept, why, file: manager.getSessionFile() });
      if (kept === "written") {
        this.journal.told(manager);
      } else {
        // there already, or no file of its own: nothing new to tell
      }
    } catch (error) {
      this.log.error("session_keep_failed", { file: manager.getSessionFile(), error: error instanceof Error ? error.message : String(error) });
    }
  }

  async start(): Promise<void> {
    ensureTheme();
    this.runtime.setRebindSession(async () => {
      // another session (a new one, a fork, a switch): its view, then its state, then its file as written
      await this.bind();
      this.tellSession();
      this.emit({ type: "harness_state", state: this.controller.state() });
      this.unwrittenTold = true; // the session before may have told some: told again, whole
      this.tellUnwritten();
      this.journal.told(this.session.sessionManager);
    });
    await this.bind();
    const session = this.view();
    this.toldLeaf = session.leaf;
    this.emit({ type: "harness_hello", protocol: PROTOCOL_VERSION, harness: this.harnessVersion, session });
    const findings = this.findingsBeforeHello ?? [];
    this.findingsBeforeHello = undefined;
    this.logToolSchemas(findings);
    this.emit({ type: "harness_state", state: this.controller.state() });
    // the file as pi opened it (a migration, a fork written before any method of the instance ran)
    this.journal.told(this.session.sessionManager);
  }

  private async bind(): Promise<void> {
    this.unsubscribe?.();
    this.partialMessage = undefined;
    this.tools.clear();
    const session = this.session;
    // its writes told to the hub from here (the instance's own methods, once per instance)
    this.journal.watch(session.sessionManager);
    this.unsubscribe = session.subscribe((event) => {
      logSessionEvent(this.log, event);
      this.onSessionEvent(event);
    });
    await session.bindExtensions({
      uiContext: createUiContext(this.hub, (event) => this.emit(event), getTheme, this.bridge),
      // harness always has the operator's interface: extensions draw for a terminal (the bridge)
      mode: "tui",
      commandContextActions: {
        waitForIdle: () => session.waitForIdle(),
        newSession: async (options) => this.runtime.newSession(options),
        fork: async (entryId, forkOptions) => ({ cancelled: (await this.runtime.fork(entryId, forkOptions)).cancelled }),
        // no summary of the branch left behind: context is magic-context's, the model is asked nothing
        navigateTree: async (targetId, options) => {
          const { cancelled } = await session.navigateTree(targetId, { summarize: false, label: options?.label });
          // a move in the tree is a new leaf: the clients draw its branch
          this.tellLeaf();
          return { cancelled };
        },
        switchSession: async (sessionPath, options) => this.runtime.switchSession(sessionPath, options),
        // `/reload`, `/packages`: what the session loaded, loaded again; the clients show what changed
        reload: async () => this.reloadResources(),
      },
      onError: (error) => {
        this.output({ type: "extension_error", extensionPath: error.extensionPath, event: error.event, error: error.error });
      },
    });
    // what this session loaded: its changes are told from here, and the session records the set
    this.resources.reset(session, this.agentDir);
    this.recordInventory();
    await this.giveHistorian();
  }

  /** magic-context's historian without a model gets one: of pi's providers signed in to, in that order, then of those with a key in the environment. */
  private async giveHistorian(): Promise<void> {
    const runtime = this.session.modelRuntime;
    const signedIn = (await runtime.listCredentials()).map((credential) => credential.providerId);
    const own: string[] = getBuiltinProviders();
    const others = own.filter((id) => Object.hasOwn(JUNIOR_MODELS, id));
    const connected = [...new Set([...signedIn, ...others])].filter((id) => own.includes(id) && runtime.hasConfiguredAuth(id));
    this.controller.giveHistorian(connected);
  }

  /** An extension's command, at once; its end is logged (`command_end`), its failure told. */
  private runCommand(text: string): void {
    const name = /^\/(\S+)/.exec(text)?.[1] ?? text;
    void this.session
      .prompt(text, { source: "rpc" })
      .then(() => this.log.info("command_end", { command: name }))
      .catch((error: unknown) => this.emit({ type: "harness_ui", method: "notify", level: "error", message: `/${name}: ${error instanceof Error ? error.message : String(error)}` }));
  }

  /** `/reload` and a change of the session's instruction set: what the session loaded, loaded again; the clients show what changed. */
  private async reloadResources(): Promise<void> {
    const session = this.session;
    try {
      await session.reload();
      this.resources.reset(session, this.agentDir);
      this.log.info("resources_reloaded", {});
      this.recordInventory();
      this.tellSession();
      this.emit({ type: "harness_ui", method: "notify", message: "reloaded", level: "info" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn("resources_reload_failed", { error: message });
      this.emit({ type: "harness_ui", method: "notify", message: `not reloaded: ${message}`, level: "error" });
    }
  }

  /**
   * What the session loaded, into the session (inventory.ts of the protocol): an entry when the set
   * differs from the last one recorded, never the model's; the clients get it from the journal, as
   * any entry. The tools whose schemas the standard finds something in are logged here, at the start
   * and at each reload (the extension leaves an invalid one undeclared at each run's start).
   */
  private recordInventory(): void {
    const manager = this.session.sessionManager;
    const findings = toolSchemaFindings(this.session.getAllTools(), new Set(this.session.getActiveToolNames()), nameRoots(this.session));
    if (this.findingsBeforeHello !== undefined) {
      this.findingsBeforeHello = findings; // the first bind: logged once hello is told (start)
    } else {
      this.logToolSchemas(findings);
    }
    const branch = manager.getBranch();
    const previous = customData<InventoryEntryData>(ENTRY_TYPES.inventory, branch.findLast((entry) => isCustom(ENTRY_TYPES.inventory, entry)));
    const talked = branch.some((entry) => entry.type === "message");
    const next = nextInventoryEntry(previous, inventory(this.session, this.controller, findings), talked);
    if (next !== undefined) {
      manager.appendCustomEntry(INVENTORY_ENTRY, writeEntry(ENTRY_TYPES.inventory, next));
    } else {
      // the set recorded last
    }
  }

  /** Each tool whose schema the standard finds something in, as a warning of the agent's log. */
  private logToolSchemas(findings: readonly ToolSchemaFinding[]): void {
    for (const finding of findings) {
      const { invalid, outsideCore } = toolSchemaProblems(finding);
      // `from`, not `source`: the record's own source (the agent) stays
      this.log.warn("tool_schema", { tool: finding.tool, from: finding.source, declared: invalid.length === 0, problems: [...invalid, ...outsideCore] });
    }
  }

  private onSessionEvent(event: AgentSessionEvent): void {
    switch (event.type) {
      case "message_start":
      case "message_update":
        if (event.message.role === "assistant") {
          this.partialMessage = event.message;
        } else {
          // only the assistant streams
        }
        break;
      case "message_end":
        this.partialMessage = undefined;
        break; // a user message is looked at below, after it is told
      case "tool_execution_start":
        this.tools.set(event.toolCallId, { toolCallId: event.toolCallId, toolName: event.toolName, args: event.args });
        break;
      case "tool_execution_update": {
        const tool = this.tools.get(event.toolCallId);
        if (tool !== undefined) {
          tool.partialResult = event.partialResult;
        } else {
          // an update of a call started before this agent bound the session
        }
        break;
      }
      case "tool_execution_end":
        this.tools.delete(event.toolCallId);
        break;
      default:
        break; // passed through below
    }
    if (event.type === "agent_start") {
      // a run starts: what the session loaded is compared again (a change the system's watch missed shows now)
      this.resources.recheck();
    } else {
      // not a run's start
    }
    this.output(toJsonEvent(event));
    if (event.type === "agent_start") {
      // the run a prompt started, if one did: its prompt is taken in it
      this.taken.runStarted();
    } else if (event.type === "message_end" && event.message.role === "user") {
      // an operator's prompt it is, told taken after its message
      this.taken.message(contentText(event.message.content, ""));
    } else if (event.type === "agent_settled") {
      // a prompt whose run ended without its message: taken with that run, after its end
      this.taken.runSettled();
    } else {
      // not a prompt's business
    }
    switch (event.type) {
      case "agent_start":
      case "agent_settled":
      case "queue_update":
      case "compaction_start":
      case "compaction_end":
      case "thinking_level_changed":
      case "session_info_changed":
      case "turn_end":
        this.tellSession();
        break;
      default:
        // the session view did not change but by its leaf (an entry appended meanwhile, an event that moved it)
        this.tellLeaf();
        break;
    }
  }

  view(): SessionView {
    const session = this.session;
    const context = session.getContextUsage();
    return {
      sessionId: session.sessionId,
      sessionFile: session.sessionFile,
      sessionName: session.sessionName,
      cwd: session.sessionManager.getCwd(),
      leaf: session.sessionManager.getLeafId(),
      model: session.model !== undefined ? { provider: session.model.provider, id: session.model.id, contextWindow: session.model.contextWindow } : undefined,
      thinkingLevel: session.thinkingLevel,
      activity: session.isCompacting ? "compacting" : session.isIdle ? "idle" : "running",
      queue: { steering: [...session.getSteeringMessages()] },
      usage: { costUsd: session.getSessionStats().cost, contextTokens: context?.tokens ?? undefined, contextPercent: context?.percent ?? undefined },
    };
  }

  /** One input line from the hub. */
  async handle(record: Record<string, unknown>): Promise<void> {
    if (isHapRequest(record as { type?: unknown })) {
      const request = record as HapRequest;
      const checked = checkHapRequest(request);
      try {
        if (!checked.ok) {
          throw new HarnessError("invalid_record", checked.error);
        } else {
          // a well-formed request
        }
        // the request by the id the client and the hub log it under; a prompt with its text
        this.log.info("request", { req: request.id, type: request.type, ...(request.type === "harness_prompt" ? { text: request.text, mode: request.mode } : {}) });
        const client = (request as ForwardedRequest).client;
        if (client !== undefined && OPERATOR_ACTIONS.has(request.type)) {
          // the client the operator works in: a component's terminal takes its size
          this.bridge.active(client);
        } else {
          // a client's own business (a read, a size), or no client's
        }
        if (request.type === "harness_snapshot") {
          // made and written in one step: the hub passes on what follows its answer, so an event written
          // between the two (an await apart) would be in neither
          this.output({ type: "harness_response", id: request.id, ok: true, data: this.snapshot() });
        } else {
          const data = await this.handleHarness(request);
          this.output({ type: "harness_response", id: request.id, ok: true, data });
        }
      } catch (error) {
        const failure = toProtocolError(error);
        this.log.warn("request_failed", { req: request.id, type: request.type, error: `${failure.code}: ${failure.message}` });
        this.output({ type: "harness_response", id: request.id, ok: false, error: failure });
      }
    } else if (record.type === "harness_hub") {
      this.onNodeFrame(record.frame);
    } else if (record.type === "harness_clients") {
      this.bridge.setClients(Array.isArray(record.componentBridge) ? record.componentBridge.map(String) : []);
    } else if (record.type === "harness_provider_gate") {
      applyGatePolicy({ proxy: record.proxy === true, direct: Array.isArray(record.direct) ? record.direct.map(String) : [] });
      this.output({ type: "harness_provider_gate", change: record.change });
    } else if (record.type === "harness_offers") {
      // the MCP servers other machines lend this session now
      this.controller.mcpOffers((record.machines ?? []) as { machine: string; servers: { name: string; description: string }[] }[]);
    } else if (record.type === "harness_settings") {
      // settings some agent wrote: the library's taken again here (the defaults and magic-context's are read at each use)
      this.log.info("settings_changed", { group: record.group, keys: record.keys });
      if (record.group === "agents") {
        void this.session.settingsManager.reload().catch((error: unknown) => this.log.warn("settings_reload_failed", { error: error instanceof Error ? error.message : String(error) }));
      } else {
        // read from their files at each use
      }
    } else if (record.type === "harness_limits") {
      // the latest limits of the hub's subscriptions, whoever's answer told them
      this.controller.subscriptionLimits((record.providers ?? {}) as ProviderLimits);
    } else if (record.type === "harness_keep") {
      // the session joined its hub's workspace: its file now, conversation or not (keep-session.ts)
      this.keep("workspace");
      this.tellUnwritten();
      this.tellLeaf();
    } else if (record.type === "harness_secrets_get" || record.type === "harness_secret_take") {
      // the hub's own question about the session's secrets: answered to it alone, the values never logged
      const id = String(record.id);
      const sessionId = this.session.sessionManager.getSessionId();
      try {
        const data =
          record.type === "harness_secrets_get"
            ? { values: sessionSecrets.values(sessionId, (record.names as unknown[]).map(String)) }
            : { name: sessionSecrets.keep(sessionId, String(record.name), String(record.value)) };
        this.log.info("hub_secrets", { req: id, type: record.type, ...(record.type === "harness_secrets_get" ? { names: record.names } : { name: data.name }) });
        this.output({ type: "harness_hub_answer", id, ok: true, data });
      } catch (error) {
        this.output({ type: "harness_hub_answer", id, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    } else if (record.type === "harness_tty_open") {
      // a client shows a task in a terminal: its screen as it is, its changes after it come as harness_tty
      const id = String(record.id);
      try {
        const data = await this.controller.tasks.ttyOpen(String(record.taskId));
        this.output({ type: "harness_hub_answer", id, ok: true, data });
      } catch (error) {
        this.output({ type: "harness_hub_answer", id, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    } else {
      const command = record as unknown as PiCommand;
      this.log.info("command", { req: command.id, type: command.type, ...(command.type === "prompt" || command.type === "steer" ? { text: (command as { message?: unknown }).message } : {}) });
      try {
        const response = await this.handlePi(command);
        if (response !== undefined) {
          this.output(response);
        } else {
          // prompt answers on its own after preflight
        }
      } catch (error) {
        this.output({ id: command.id, type: "response", command: command.type, success: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  private async handleHarness(request: HapRequest): Promise<unknown> {
    switch (request.type) {
      case "harness_snapshot":
        throw new Error("harness_snapshot is answered in handle(), in one step with its making");
      case "harness_prompt": {
        // one after another: a message's mode is taken with that message, before the next one sets its own
        const session = this.session;
        const from = request.from;
        if (from !== undefined) {
          // another session's message: marked with its sender, in turn with the operator's (a run it starts is active at once: the next one steers)
          const sent = this.prompts.then(() => ({ delivered: this.controller.messageFrom({ text: request.text, from, ...(request.mode !== undefined ? { mode: request.mode } : {}), ...(request.machine !== undefined ? { machine: request.machine } : {}) }) }));
          this.prompts = sent.catch(() => undefined);
          return sent;
        } else {
          // the operator's message
        }
        const name = /^\/(\S+)/.exec(request.text)?.[1];
        if (name !== undefined && session.extensionRunner.getRegisteredCommands().some((command) => command.invocationName === name)) {
          if (request.machine !== undefined) {
            this.controller.setOperatorMachine(request.machine);
          } else {
            // no machine told: the session's stays
          }
          // an extension's command runs at once, as in pi, and may stay open (a dialog): the session takes messages meanwhile
          this.runCommand(request.text);
          this.taken.accepted(clientRequestId(request), "handled", undefined);
          return { disposition: "handled" };
        } else {
          // a message: in turn
        }
        const turn = this.prompts.then(
          () =>
            new Promise<{ disposition: unknown }>((resolveResponse, reject) => {
              if (request.mode !== undefined) {
                this.controller.setNextMode(request.mode);
              } else {
                // no mode named: the text decides (a leading "!" asks for BUILD)
              }
              // the machine taken with its message, as its mode: the one before it keeps its own
              if (request.machine !== undefined) {
                this.controller.setOperatorMachine(request.machine);
              } else {
                // no machine told: the session's stays
              }
              let preflight = false;
              void session
                .prompt(request.text, {
                  images: request.images,
                  // steering whenever a run goes on as pi takes it (pi looks at it only then): a run that
                  // began while the message was prepared takes it, never refuses it
                  streamingBehavior: "steer",
                  source: "rpc",
                  preflightResult: (disposition) => {
                    preflight = true;
                    // queued: its text the last of pi's steering queue, as pi will take it
                    this.taken.accepted(clientRequestId(request), disposition as PromptDisposition, disposition === "queued" ? session.getSteeringMessages().at(-1) : undefined);
                    resolveResponse({ disposition });
                  },
                })
                .catch((error: unknown) => {
                  if (!preflight) {
                    reject(error);
                  } else {
                    // the run failed after it was accepted: the stream reports it
                  }
                });
            }),
        );
        this.prompts = turn.catch(() => undefined);
        return turn;
      }
      case "harness_set":
        this.controller.set({ madness: request.madness });
        if (request.model !== undefined) {
          await this.controller.setModelRef(request.model);
        } else {
          // the model stays
        }
        return this.controller.state();
      case "harness_interrupt":
        return { stopped: await this.controller.interrupt(request.reason) };
      case "harness_interaction_response":
        return { accepted: this.hub.answer(request.interactionId, request.answer) };
      case "harness_task_stop":
        await this.controller.tasks.stop(request.taskId, "operator", request.force === true);
        return {};
      case "harness_work_stop":
        await this.controller.tasks.stopWork();
        return {};
      case "harness_task_send":
        try {
          await this.controller.tasks.send(request.taskId, request.text);
          return {};
        } catch (error) {
          throw new HarnessError("not_found", error instanceof Error ? error.message : String(error));
        }
      case "harness_task_output":
        return await this.controller.tasks.output(request.taskId, { offset: request.offset, limit: request.limit });
      case "harness_tree": {
        // flat rows built here: the nested tree of a long session is too deep to send or walk
        const manager = this.session.sessionManager;
        const entries = manager.getEntries() as unknown as TreeEntry[];
        const labels = new Map<string, string>();
        for (const entry of entries) {
          const label = manager.getLabel(entry.id);
          if (label !== undefined) {
            labels.set(entry.id, label);
          } else {
            // no label
          }
        }
        return { rows: treeRows(entries, manager.getLeafId(), labels) };
      }
      case "harness_navigate": {
        const result = await this.session.navigateTree(request.entryId, { summarize: false });
        // another leaf: the clients draw its branch from their copies of the journal
        this.tellSession();
        return { editorText: result.editorText, cancelled: result.cancelled };
      }
      case "harness_login_providers":
        return { providers: loginProviders(this.session) };
      case "harness_login": {
        const outcome = await login(this.session, this.hub, request.provider, request.authType);
        await this.giveHistorian();
        return outcome;
      }
      case "harness_logout":
        await this.session.modelRuntime.logout(request.provider);
        return {};
      case "harness_report":
        return { text: await this.controller.report() };
      case "harness_instructions_set": {
        const { reload } = this.controller.setInstructions(request.name);
        if (reload) {
          // the session takes the set as its extensions load again: when idle (a run goes on with what it began with)
          void this.session.waitForIdle().then(() => this.reloadResources());
        } else {
          // the session's set as it is
        }
        return {};
      }
      case "harness_mc_get":
        return this.controller.mcGet();
      case "harness_mc_set": {
        const view = this.controller.mcSet(request.setting);
        this.settingsChanged("magic-context", [request.setting.key]);
        return view;
      }
      case "harness_model_select": {
        const selected = await this.controller.selectModel(request.choice);
        this.tellSession();
        return selected;
      }
      case "harness_favorite": {
        const listing = await setFavorite(this.session, this.controller, request.choice, request.on);
        this.settingsChanged("agents", ["enabledModels"]);
        return listing;
      }
      case "harness_model_level":
        // the defaults' write tells itself (the extension's controller)
        return setModelLevel(this.session, this.controller, request.choice);
      case "harness_model_default":
        return setDefaultModel(this.session, this.controller, request.choice);
      case "harness_complete":
        return { items: await complete(this.session.sessionManager.getCwd(), request.prefix) };
      case "harness_component_input":
        this.bridge.input(request.componentId, request.data);
        return {};
      case "harness_component_resize":
        this.bridge.resize(request.componentId, request.width, request.rows, (request as ForwardedRequest).client);
        return {};
      case "harness_component_mouse":
        this.bridge.mouse(request.componentId, request.event);
        return {};
      case "harness_secret_give":
        return { name: sessionSecrets.keep(this.session.sessionManager.getSessionId(), request.name, request.value) };
      default:
        throw new HarnessError("invalid_record", `unknown request ${String((request satisfies never as { type: string }).type)}`);
    }
  }

  private snapshot(): SnapshotData {
    const manager = this.session.sessionManager;
    const lane = this.controller.laneLive();
    const session = this.view();
    this.toldLeaf = session.leaf;
    const unwritten = this.unwritten();
    this.unwrittenTold = this.unwrittenTold || unwritten.length > 0;
    return {
      // what is written: its entries go through the hub (journal_read, journal_appended)
      journal: this.journal.of(manager),
      unwritten,
      partial: this.partialMessage !== undefined || this.tools.size > 0 ? { message: this.partialMessage, tools: [...this.tools.values()] } : undefined,
      session,
      state: this.controller.state(),
      interactions: this.hub.open(),
      status: { ...this.status },
      components: this.bridge.snapshot(),
      ...(lane !== undefined ? { lane } : {}),
      // taken and answered in one step: the last record and value written are the last ones it includes
      ...this.streamMarks(),
      // a foreground lane's next place, for the caller agent (lanes.ts laneMessages)
      messages: laneMessages(manager.getBranch()).length,
    };
  }

  /** pi's RPC commands, as pi's rpc mode handles them. */
  private async handlePi(command: PiCommand): Promise<object | undefined> {
    const session = this.session;
    const id = command.id;
    const ok = (data?: unknown) => (data === undefined ? { id, type: "response", command: command.type, success: true } : { id, type: "response", command: command.type, success: true, data });
    const fail = (message: string) => ({ id, type: "response", command: command.type, success: false, error: message });
    switch (command.type) {
      case "prompt": {
        if (command.streamingBehavior !== undefined && command.streamingBehavior !== "steer") {
          return fail(`no follow-up in harness: a message while the model works is steering (streamingBehavior "steer"), not ${String(command.streamingBehavior)}`);
        } else {
          // steering, or no run to queue behind
        }
        let preflight = false;
        void session
          .prompt(command.message, {
            images: command.images,
            streamingBehavior: command.streamingBehavior,
            source: "rpc",
            preflightResult: (disposition) => {
              preflight = true;
              this.output(ok({ disposition }));
            },
          })
          .catch((error: unknown) => {
            if (!preflight) {
              this.output(fail(error instanceof Error ? error.message : String(error)));
            } else {
              // reported in the stream
            }
          });
        return undefined;
      }
      case "steer":
        return ok({ disposition: await session.steer(command.message, command.images, { source: "rpc" }) });
      case "abort":
        // esc: the calls in flight end with the line of a stopped run, then the run stops
        this.controller.stopCalls();
        await session.abort();
        return ok();
      case "clear_queue":
        return ok({ steering: session.clearQueue().steering });
      case "new_session":
        return ok(await this.runtime.newSession(command.parentSession !== undefined ? { parentSession: command.parentSession } : undefined));
      case "get_state":
        return ok({
          model: session.model,
          thinkingLevel: session.thinkingLevel,
          isStreaming: session.isStreaming,
          isCompacting: session.isCompacting,
          sessionFile: session.sessionFile,
          sessionId: session.sessionId,
          sessionName: session.sessionName,
          messageCount: session.messages.length,
          pendingMessageCount: session.pendingMessageCount,
        });
      case "set_model": {
        const model = session.modelRuntime.getAvailableSnapshot().find((m) => m.provider === command.provider && m.id === command.modelId);
        if (model === undefined) {
          return fail(`Model not found: ${command.provider}/${command.modelId}`);
        } else {
          await session.setModel(model);
          this.tellSession();
          return ok(model);
        }
      }
      case "cycle_model":
        return fail("no next model in harness: the model list (ctrl+l) chooses");
      case "get_available_models":
        // with harness's: each model's thinking levels, the user's favorites as harness resolves them (favorites.ts)
        return ok(await modelListing(session, this.controller));
      case "set_thinking_level":
        session.setThinkingLevel(command.level);
        this.tellSession();
        return ok();
      case "cycle_thinking_level": {
        const level = session.cycleThinkingLevel();
        // clients show the level in their footers
        this.tellSession();
        return ok(level === undefined ? null : { level });
      }
      case "get_available_thinking_levels":
        return ok({ levels: session.getAvailableThinkingLevels() });
      case "compact":
      case "set_auto_compaction":
        // pi's compaction is never harness's: magic-context keeps the context
        return fail("context is managed by magic-context: pi's compaction is off in harness");
      case "set_auto_retry":
        session.setAutoRetryEnabled(command.enabled);
        return ok();
      case "abort_retry":
        session.abortRetry();
        return ok();
      case "bash": {
        const eventResult = await session.extensionRunner.emitUserBash({
          type: "user_bash",
          command: command.command,
          excludeFromContext: command.excludeFromContext ?? false,
          cwd: session.sessionManager.getCwd(),
        });
        const result =
          eventResult?.result !== undefined
            ? (session.recordBashResult(command.command, eventResult.result, { excludeFromContext: command.excludeFromContext }), eventResult.result)
            : await session.executeBash(command.command, undefined, { excludeFromContext: command.excludeFromContext, id, operations: eventResult?.operations });
        // recorded now, or at the end of the run in flight: the journal tells it
        return ok(result);
      }
      case "abort_bash":
        session.abortBash();
        return ok();
      case "get_session_stats":
        return ok(session.getSessionStats());
      case "export_html":
        // an absolute path: clients fetch it from the hub
        return ok({ path: resolve(session.sessionManager.getCwd(), await session.exportToHtml(command.outputPath)) });
      case "switch_session":
        return ok(await this.runtime.switchSession(command.sessionPath));
      case "fork": {
        const result = await this.runtime.fork(command.entryId);
        return ok({ text: result.selectedText, cancelled: result.cancelled });
      }
      case "clone": {
        const leafId = session.sessionManager.getLeafId();
        if (leafId === null) {
          return fail("Cannot clone session: no current entry selected");
        } else {
          return ok({ cancelled: (await this.runtime.fork(leafId, { position: "at" })).cancelled });
        }
      }
      case "get_fork_messages":
        return ok({ messages: session.getUserMessagesForForking() });
      case "get_entries": {
        let entries = session.sessionManager.getEntries();
        if (command.since !== undefined) {
          const index = entries.findIndex((entry) => entry.id === command.since);
          if (index === -1) {
            return fail(`Entry not found: ${command.since}`);
          } else {
            entries = entries.slice(index + 1);
          }
        } else {
          // all entries
        }
        return ok({ entries, leafId: session.sessionManager.getLeafId() });
      }
      case "get_tree":
        return ok({ tree: session.sessionManager.getTree(), leafId: session.sessionManager.getLeafId() });
      case "get_last_assistant_text":
        return ok({ text: session.getLastAssistantText() });
      case "set_session_name": {
        const name = command.name.trim();
        if (name === "") {
          return fail("Session name cannot be empty");
        } else {
          session.setSessionName(name);
          return ok();
        }
      }
      case "get_messages":
        return ok({ messages: session.messages });
      case "get_commands":
        return ok({
          commands: [
            ...session.extensionRunner.getRegisteredCommands().map((c) => ({ name: c.invocationName, description: c.description, source: "extension", sourceInfo: c.sourceInfo })),
            ...session.promptTemplates.map((t) => ({ name: t.name, description: t.description, source: "prompt", sourceInfo: t.sourceInfo })),
            ...session.resourceLoader.getSkills().skills.map((s) => ({ name: `skill:${s.name}`, description: s.description, source: "skill", sourceInfo: s.sourceInfo })),
          ],
        });
      default:
        return fail(`Unknown command: ${(command satisfies never as { type: string }).type}`);
    }
  }

  async dispose(): Promise<void> {
    // a run cut by the runtime's end below is the agent's stop, not the operator's
    this.controller.agentStopping();
    this.unsubscribe?.();
    this.resources.close();
    this.hub.endAll();
    await this.runtime.dispose();
  }
}

/** pi's JSON form of an event: a streaming update without the accumulated partial message (pi's json-event.ts). */
function toJsonEvent(event: AgentSessionEvent): object {
  if (event.type !== "message_update") {
    return event;
  } else {
    const inner = event.assistantMessageEvent as { type: string; partial?: { content: { type: string; id?: string; name?: string }[] }; contentIndex?: number };
    const { partial, ...delta } = inner;
    if (inner.type === "toolcall_start" && partial !== undefined && inner.contentIndex !== undefined) {
      const toolCall = partial.content[inner.contentIndex];
      return { type: "message_update", usage: (event.message as { usage?: unknown }).usage, assistantMessageEvent: { ...delta, id: toolCall?.id, toolName: toolCall?.name } };
    } else {
      return { type: "message_update", usage: (event.message as { usage?: unknown }).usage, assistantMessageEvent: delta };
    }
  }
}

/** Completion of paths on the agent's machine: entries of the prefix's directory that start with its last segment, by code point. */
export async function complete(cwd: string, prefix: string): Promise<string[]> {
  const typedDir = prefix.endsWith("/") ? prefix : dirname(prefix) === "." && !prefix.startsWith("./") ? "" : `${dirname(prefix)}/`;
  const stem = prefix.endsWith("/") ? "" : prefix.slice(typedDir.length);
  const dir = resolve(cwd, typedDir === "" ? "." : typedDir);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.name.startsWith(stem) && (stem.startsWith(".") || !entry.name.startsWith(".")))
      .sort((a, b) => byCodePoint(a.name, b.name))
      .slice(0, 100)
      .map((entry) => join(typedDir, entry.name) + (entry.isDirectory() ? "/" : ""));
  } catch {
    return []; // no such directory: nothing to complete
  }
}
