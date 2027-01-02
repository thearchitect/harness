/**
 * harness - the extension inside every harness-agent.
 *
 * Modes (PLAN/BUILD per message) and madness; the change gate
 * (core/authorize.ts) that asks the operator through the `gate` interaction; the system prompt
 * (core/prompt.ts); the run's chip and "… finished" banner; "/-"; the bundled tools (tools/) and
 * MCP servers; the session's tasks and journal (tasks/). The extension knows nothing of hubs,
 * clients or transports: it talks to the operator through the host (host.ts) and publishes its
 * HarnessState there. How things look is presentation/'s.
 */

import { abortToolCalls, type AgentMessage } from "@earendil-works/pi-agent-core";
import type { BeforeAgentStartEventResult, ExtensionAPI, ExtensionContext, ExtensionFactory, InputEventResult, McpServerConfig, NormalizedBuildSystemPromptOptions, SessionEntry } from "@earendil-works/pi-coding-agent";
import { appPath, entry } from "#protocol/app-root.ts";
import { errorFields } from "#protocol/log.ts";
import type { ChangedResource, HarnessState, Lane, RunMode, SubagentLaunch } from "#protocol/state.ts";
import { INSTRUCTIONS_MESSAGE_TYPE, instructionsMessage, instructionsText } from "./core/instructions.ts";
import { MOVED_MESSAGE_TYPE, movedMessage, movedSession } from "./core/moved.ts";
import type { ExtensionHost } from "./host.ts";
import type { TtySnapshot } from "#protocol/tty.ts";
import { createAuthorizer, isScratchPath, scratchWorkspaceRoot, type Authorize } from "./core/authorize.ts";
import { Interrupts, STOPPED_OWN_END, stopLine } from "./core/interrupts.ts";
import { orphanCalls, orphanResult, projectSession } from "./core/session-projection.ts";
import { OutputStores } from "./tasks/output-stores.ts";
import { modeOfText, modeSelector, type RunCause } from "#protocol/modes.ts";
import { lentServerName } from "#protocol/machine.ts";
import { activeInstructions, CURRENT_SETS, DEFAULT_INSTRUCTIONS, fillValues, instructions, instructionsStatus, isCurrentSet, sessionInstructions, useInstructions } from "./core/instruction-sets.ts";
import { assembleSystemPrompt, systemPromptProblem } from "./core/prompt.ts";
import { defaultsFile, saveDefault, saveModelLevel, type Defaults } from "./core/settings.ts";
import { problemText } from "#protocol/documents/document.ts";
import { ENTRY_TYPES, writeEntry } from "#protocol/documents/entries.ts";
import { layoutOf } from "#protocol/layout.ts";
import { agentPackagesOf, bundledMcpServers, bundledSkills, depsReport, hereOf, lspToolchain, type Here } from "./deps.ts";
import { readManifest } from "./manifest.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { TELEGRAM_SERVER, TELEGRAM_SETUP_SKILL, TELEGRAM_SKILL } from "#protocol/telegram.ts";
import { claudeCommand, preflight } from "./claude/launch.ts";
import { registerClaudeCode } from "./providers/claude-code/provider.ts";
import { joinThinking, resolveModelRef, splitThinking, type ThinkingSuffix } from "#protocol/model-ref.ts";
import type { MagicContextSetting, MagicContextView, ModelChoice } from "#protocol/hap.ts";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { historianChoice } from "./magic-context/historian-choice.ts";
import { mcCompactionOff, mcGiveHistorian, mcHistorianMissing, mcPaths, mcRefresh, mcSet, mcView, type McPaths, type ResolveRef } from "./magic-context/config.ts";
import { entryRenderers, type FinishedEntryData, type ModeEntryData, type SystemPromptEntryData } from "./presentation/modes.ts";
import { lastModelRef, ModelRefs } from "./models/refs.ts";
import { StateStore } from "./state/store.ts";
import { ENTRY, ownSubagentMark, sentFrom, type PrefixChangeEntry, type SentFrom, type TaskEntryData } from "#protocol/entry-types.ts";
import { PrefixWatch } from "./core/prefix-change.ts";
import { withThinkingTitles } from "./core/thinking-titles.ts";
import { HUB_SETTINGS } from "#protocol/documents/kinds.ts";
import { DocumentFile } from "#store/document-file.ts";
import { codexEventLimits, responseLimits, SubscriptionLimits } from "./core/subscription-limits.ts";
import type { LimitedProvider, Limits, ProviderLimits } from "#protocol/limits.ts";

/** The status line of the subscription's limits, and how often its countdown is drawn again. */
const LIMITS_STATUS = "limits";
const LIMITS_TICK_MS = 60_000;
import { commandLogRetentionDays, lspOn, thinkingTitlesOn } from "#protocol/settings-catalog.ts";
import { lastData, sessionCost, storedState, type StoredEntry } from "#protocol/stored-view.ts";
import { Commands } from "./tasks/command.ts";
import { Timers } from "./tasks/timer.ts";
import { receiveExtensionEvents } from "./tasks/extensions.ts";
import { Journal, runModeOf } from "./tasks/journal.ts";
import { Subagents } from "./tasks/subagent.ts";
import { TaskBook } from "./tasks/tasks.ts";
import { registerTaskTools } from "./tasks/tools.ts";
import { registerAskSecret } from "./tools/ask_secret.ts";
import { registerSecretSubstitution } from "./tools/secret-substitution.ts";
import { registerSecretTools } from "./tools/secret-tools.ts";
import { registerAskUser } from "./tools/ask_user.ts";
import { BashCalls, registerBuiltins, type BuiltinsDeps } from "./tools/builtins.ts";
import { registerPackages } from "./packages/command.ts";
import { registerDisplayFile } from "./tools/display_file.ts";
import { registerBanner } from "./tools/banner.ts";
import { bannerKitOf } from "./banner/draw.ts";
import { registerAnswerLimit } from "./tools/answer-limit.ts";
import { isLspTool, registerLsp } from "./tools/lsp/index.ts";
import { checkToolSchema } from "./core/tool-schemas.ts";
import { registerProjectTree } from "./tools/project_tree.ts";
import { sendFileRenderers } from "./presentation/display_file.ts";
import { SettingsOwners, settingsTools } from "./tools/settings.ts";
import { registerSkillGate } from "./core/skill-tools.ts";
import { AtomicSettingsStorage, piSettings } from "#store/pi-files.ts";
import { TASK_TOOLS, taskRenderers, taskToolRenderers } from "./presentation/task.ts";
import { taskEnded, type TaskStopper } from "#protocol/tasks.ts";

/** The skill that opens the harness_settings tools (core/skill-tools.ts). */
const SETTINGS_SKILL = "harness-settings";

/** At most this many characters of a session's first line sign its messages to other sessions. */
const SENDER_NAME_MAX = 40;

/** The status line of a session on another instruction set than the default one. */
const INSTRUCTIONS_STATUS = "instructions";

/** Bundled MCP servers registered disabled: listed in /mcp, started only when enabled there. */
const DISABLED_MCP_SERVERS = new Set(["playwright", "chromium-devtools"]);

/** What the host drives: the agent maps HAP requests onto these. */
export type HarnessController = {
  /** The mode of the next prompt a client sends (harness_prompt names it explicitly). */
  setNextMode(mode: RunMode): void;
  /** The machine the operator's message came from (harness_prompt's, the hub's word): the session's from now on, named by the selectors of its runs. */
  setOperatorMachine(machine: string): void;
  /**
   * Another session's message (harness_prompt `from`): a `harness-message` marked with its sender,
   * as from the operator — it starts a run (in `mode`, else the session's) or steers the one going on.
   */
  messageFrom(message: { text: string; from: SentFrom; mode?: RunMode; machine?: string }): "start" | "steer";
  set(change: { madness?: boolean }): void;
  /** Selects the model a reference (plan 6.2) names now; the session follows the reference. */
  setModelRef(ref: string): Promise<{ resolved: string }>;
  /**
   * The session's model chosen in a list: a reference it follows, or an exact model, with its
   * thinking level; a home without a default model takes it as the default.
   */
  selectModel(choice: ModelChoice): Promise<{ resolved: string }>;
  /** The model new sessions start with (`provider/family[:level]` or `provider/id[:level]`), none before the first choice. */
  defaultModel(): string | undefined;
  /** The operator made a model the default of new sessions (not a subagent: it never writes the user's defaults). */
  setDefaultModel(pattern: string): void;
  /** The level each model (`provider/family` or `provider/id`) was last set to in a model list. */
  modelLevels(): Record<string, string>;
  /** A model list set a model's level: kept for the lists of every session (not a subagent's: it never writes the user's defaults). */
  setModelLevel(model: string, level: string): void;
  /**
   * Chooses the session's instruction set: recorded in it; `reload`: the session's extensions load again to take it, after the run if one
   * goes on. Remembered for new sessions as madness is (not by a subagent: it never writes the
   * user's defaults).
   */
  setInstructions(name: string): { reload: boolean };
  /**
   * Makes the set of the session about to open the active one (core/instruction-sets.ts), before its
   * extensions load: its record; one without takes its agent's (a subagent's) or new sessions'.
   * Answers what went wrong, if anything.
   */
  takeSessionInstructions(entries: readonly StoredEntry[]): string | undefined;
  /** magic-context's settings of the panel (its models with the references behind them). */
  mcGet(): MagicContextView;
  mcSet(setting: MagicContextSetting): MagicContextView;
  /** A historian without a model gets one of the providers connected now, in the order of their logins, and the operator is told (not a subagent's). */
  giveHistorian(connected: readonly string[]): void;
  /** "/-": steers the reason, then stops the long calls in flight; resolves to how many calls stopped. */
  interrupt(reason: string): Promise<number>;
  /** esc: the calls in flight stopped, each its result ending with the line of a stopped run, before the run is aborted; how many stopped. */
  stopCalls(): number;
  /** The agent is about to stop (its process ends): a run it cuts ends as the agent's stop, not the operator's (FinishedEntryData.stopped). */
  agentStopping(): void;
  /** The latest limits of the hub's subscriptions (the hub's harness_limits): the status line of the session's model's provider. */
  subscriptionLimits(providers: ProviderLimits): void;
  /** The MCP servers other machines lend now (the hub's harness_offers): registered as `<server>-on-<machine>`. */
  mcpOffers(machines: { machine: string; servers: { name: string; description: string }[] }[]): void;
  /** What changed of what the session loaded (the agent watches it): shown above the editor until a reload. */
  resourcesChanged(changed: ChangedResource[]): void;
  /** The dependencies report: the bundle, Claude Code, bundled versions. */
  report(): Promise<string>;
  /** The MCP servers the bundle registers (by name). */
  bundledMcpServers(): string[];
  /** The foreground subagent's run in flight: its lane and the message it is writing. */
  laneLive(): { lane: Lane; streaming: unknown } | undefined;
  state(): HarnessState;
  /** The operator's control of the session's tasks. */
  tasks: TaskControl;
};

/** What the operator does to a task (a client): stop it, write to it, read a command's output; the agent's end stops them all. */
export type TaskControl = {
  /** `force`: a command stopped already and still running is killed (SIGKILL); a subagent is stopped as always. */
  stop(id: string, by: TaskStopper, force?: boolean): Promise<void>;
  /** A command's stdin as given; a subagent's steering. */
  send(id: string, text: string): Promise<void>;
  /** A task in a terminal's screen as a window loads it (tty_open), its changes after it told through the host (tellTty). */
  ttyOpen(id: string): Promise<TtySnapshot & { exited?: number }>;
  stopAll(): Promise<void>;
  /** A subagent's work stopped by the agent that gave it: its run and every task of it, their ends told to nobody. */
  stopWork(): Promise<void>;
};

type Live = { pi: ExtensionAPI; ctx: ExtensionContext | undefined };

export function createHarnessExtension(host: ExtensionHost): { factory: ExtensionFactory; controller: HarnessController } {
  const store = new StateStore((state) => host.publishState(state));
  // what other machines lend this session (harness_offers), and what of it is registered
  let offers: { machine: string; servers: { name: string; description: string }[] }[] = [];
  const lent = new Set<string>();
  // the tool calls running now: a lent server that goes leaves when they ended (a call in flight gets its refusal's reason, not pi's closing)
  let toolsRunning = 0;
  /**
   * The machine the operator writes from (the last operator's message's, as the hub told it; a
   * subagent's: its agent's operator's): the selector of every run names it, an event's run too.
   */
  let operatorMachine: string | undefined;
  // the instructions' text the model was sent during the run a reload waits for, by file
  const sentInstructions = new Map<string, string | undefined>();
  const interrupts = new Interrupts();
  /** Stops the calls in flight, each to end with `line`: those that stop themselves first, then pi stops every other one; how many stopped. */
  const stopCalls = (line: string): number => {
    const stoppedOwn = interrupts.interruptAll(line);
    const stoppedByPi = abortToolCalls(line, interrupts.ids(), STOPPED_OWN_END);
    return stoppedOwn.length + stoppedByPi.length;
  };
  // the agent's process is ending: the run it cuts is the agent's stop (harness-finished `stopped`)
  let agentStopping = false;
  // the session's tasks live as long as the agent process: a reload keeps them
  const book = new TaskBook((tasks) => {
    store.update({ tasks });
    refreshSettled();
  });
  const journal = new Journal();
  /**
   * Whether nothing of the session's work is in flight (state.ts settled): no run, nothing waiting
   * for one, no task with a result holding it. Looked at after each change of any of them.
   */
  const refreshSettled = (): void => {
    const ctx = live?.ctx;
    if (ctx === undefined) {
      // between extension instances (a reload): as it was
    } else {
      // a subagent's timer holds its work (its agent waits for it); a session's own holds nothing: the hub wakes it
      const settled = ctx.isIdle() && !journal.busy() && !book.holdsWork(host.subagent !== undefined);
      if (settled !== store.current.settled) {
        store.update({ settled });
      } else {
        // unchanged
      }
    }
  };
  journal.onChange((event) => {
    if (event?.task !== undefined && taskEnded(event.task)) {
      book.told(event.task.id);
    } else {
      // not a task's end
    }
    refreshSettled();
  });
  // the sessions' stores of output: this session's written here, its lines kept the hub's period of
  // commands' logs (its settings, read below) and removed at its opening
  const logRetentionDays = (): number => commandLogRetentionDays(hubSettings.read());
  const outputs = new OutputStores({ dir: layoutOf(host.dataDir).commandOutput, log: host.log, retentionDays: logRetentionDays });
  const commands = new Commands({ book, journal, log: host.log, outputs, tellTty: (taskId, change) => host.tellTty(taskId, change) });
  // the session's timers: the hub keeps what waits, to start the session's agent at its time (a
  // subagent's tells none: its agent follows it, and its timers end when that agent follows it again)
  const timers = new Timers({
    book,
    journal,
    tell: (waiting) => {
      const manager = live?.ctx?.sessionManager;
      const file = manager?.getSessionFile();
      if (host.subagent !== undefined || manager === undefined || file === undefined) {
        // a subagent's, no session yet, or one kept in memory alone: nothing for the hub to start
      } else {
        host.tellTimers(manager.getSessionId(), file, waiting);
      }
    },
  });
  // the bash calls running: the operator's /background hands them over as tasks
  const bashCalls = new BashCalls();
  const subagents = new Subagents({
    book,
    journal,
    mode: () => store.current.mode,
    children: host.children,
    madness: () => store.current.madness,
    operatorMachine: () => operatorMachine,
    publishLane: ({ lane, record, key }) => host.publishLane(lane, record, key),
    sessionsDir: layoutOf(host.dataDir).sessions,
  });
  const layout = layoutOf(host.dataDir);
  let live: Live | undefined;
  // the subscriptions' limits under the field: told by the providers' own answers, this agent's and,
  // through the hub, every other agent's of the hub (core/subscription-limits.ts); they outlive a reload
  const limits = new SubscriptionLimits();
  // the time to each reset counts down between answers, while a session is on; the timer holds nothing open
  let limitsTicker: NodeJS.Timeout | undefined;
  /** Draws the limits of the session's model's provider, and counts down from now on. */
  const showLimits = (ctx: ExtensionContext): void => {
    ctx.ui.setStatus(LIMITS_STATUS, limits.line(ctx.model?.provider, Date.now()));
    if (limitsTicker === undefined) {
      limitsTicker = setInterval(() => (live?.ctx !== undefined ? showLimits(live.ctx) : undefined), LIMITS_TICK_MS);
      limitsTicker.unref();
    } else {
      // counting down already
    }
  };
  /** An answer of this agent told its provider's limits: shown at once, and told to the hub for every other agent. */
  const tellLimits = (ctx: ExtensionContext, provider: LimitedProvider, told: Limits): void => {
    const at = Date.now();
    if (limits.tell(provider, told, at)) {
      host.tellLimits(provider, told, at);
      showLimits(ctx);
    } else {
      // the hub told later ones already
    }
  };
  // the defaults of new sessions: a problem of their file in this session's notifications
  const defaultsPath = defaultsFile(layout.defaults, (problem) => live?.ctx?.ui.notify(`harness: ${problemText(problem)}`, problem.problem === "newer" ? "warning" : "error"));
  // the hub's settings, only read here: their hub writes them, sets a broken file aside and tells its problems
  const hubSettings = new DocumentFile(HUB_SETTINGS, layout.hubSettings, { shared: true, report: () => undefined });
  let nextMode: RunMode | undefined;
  /** The mode the operator's message asks for its run, until that run starts. */
  let requestedMode: RunMode | undefined;
  /** What started the run going on, when no message of the operator's did: a selector steered into it names it again. */
  let runCause: RunCause | undefined;
  let modelRefs: ModelRefs | undefined;
  const launch = host.subagent;
  /** What was wrong with the set the session named: in its status line until another set is chosen (recordInstructions). */
  let instructionsProblem: string | undefined;

  /** The tasks the session's records hold as running: followed again, or ended with the agent that ran them. */
  function restoreTasks(ctx: ExtensionContext): void {
    const records: TaskEntryData[] = book.restore(ctx);
    commands.restore(records);
    timers.restore(records);
    // told to the session open when it fails, never to `ctx`: a reload may have made it stale by then
    void subagents.restore(records).catch((error: unknown) => {
      host.log.warn("subagents_restore_failed", errorFields(error));
      live?.ctx?.ui.notify(`subagents not followed again: ${error instanceof Error ? error.message : String(error)}`, "warning");
    });
  }

  /** magic-context's files for the session, and how a reference resolves with its catalog. */
  function mc(): { paths: McPaths; resolve: ResolveRef } {
    const ctx = live?.ctx;
    if (ctx === undefined) {
      throw new Error("no session yet");
    } else {
      const catalog = ctx.modelRegistry.getAll().map((model) => ({ provider: model.provider, id: model.id }));
      return {
        paths: mcPaths(ctx.cwd, layout),
        resolve: (ref) => {
          const resolved = resolveModelRef(ref, catalog);
          return resolved.ok ? { ok: true, model: `${resolved.model.provider}/${resolved.model.id}` } : { ok: false, message: resolved.message };
        },
      };
    }
  }

  /**
   * The session runs on the active instruction set (taken before its extensions loaded): the state
   * and the status line say which; the session records it unless it has a record (one of a set this
   * harness has not, told when the set was taken, stays as it is), so a later choice of new
   * sessions' set never moves it.
   */
  /**
   * A subagent's session is marked as one, once, its first harness entry (the hub's index keeps its
   * folder out of the history of folders); a mark a fork copied from another session is not its own.
   */
  function recordSubagent(pi: ExtensionAPI, ctx: ExtensionContext): void {
    const session = ctx.sessionManager.getSessionId();
    if (launch === undefined) {
      // an operator's agent: its session is the operator's
    } else if (ctx.sessionManager.getEntries().some((entry) => ownSubagentMark(entry, session) !== undefined)) {
      // marked already
    } else {
      pi.appendEntry(ENTRY.subagent, writeEntry(ENTRY_TYPES.subagent, { name: launch.name, ...(host.parentSession !== undefined ? { parent: host.parentSession } : {}), session }));
    }
  }

  /**
   * The name this session signs its messages to other sessions with: a subagent's `@name`, the
   * session's name, its first message's first line, or the start of its id.
   */
  function senderName(ctx: ExtensionContext): string {
    const first = ctx.sessionManager
      .getBranch()
      .flatMap((entry) => (entry.type === "message" && entry.message.role === "user" ? [entry.message.content] : []))
      .map((content) => (typeof content === "string" ? content : content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(" ")))
      .map((text) => text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "")
      .find((line) => line !== "");
    if (launch !== undefined) {
      return `@${launch.name}`;
    } else if (ctx.sessionManager.getSessionName() !== undefined) {
      return ctx.sessionManager.getSessionName() ?? "";
    } else if (first !== undefined) {
      return first.length > SENDER_NAME_MAX ? `${first.slice(0, SENDER_NAME_MAX - 1)}…` : first;
    } else {
      return ctx.sessionManager.getSessionId().slice(0, 8);
    }
  }

  /**
   * The selector of the run going on (the system prompt applies its mode policy): its mode, the
   * session's role, the operator's machine, what started the run, and the session whose message
   * started or steers it (`from`).
   */
  function selectorMessage(from: SentFrom | undefined): { customType: string; content: string; display: false; details: ModeEntryData } {
    const mode = store.current.mode;
    return {
      customType: ENTRY.modeSelector,
      content: modeSelector(mode, launch !== undefined ? { kind: "subagent", name: launch.name, parent: launch.parent } : { kind: "agent" }, runCause, operatorMachine, from?.name),
      display: false,
      details: { mode, ...(runCause !== undefined ? { cause: runCause } : {}), ...(operatorMachine !== undefined ? { machine: operatorMachine } : {}) },
    };
  }

  function recordInstructions(pi: ExtensionAPI, ctx: ExtensionContext): void {
    const set = activeInstructions();
    const recorded = ctx.sessionManager.getBranch().some((entry) => entry.type === "custom" && entry.customType === ENTRY.instructions);
    if (!recorded) {
      pi.appendEntry(ENTRY.instructions, writeEntry(ENTRY_TYPES.instructions, { name: set.name }));
    } else {
      // recorded already
    }
    store.update({ instructions: set.name });
    // the set the session or new sessions named and this harness has not: its status line says so (state a client gets whenever it attaches)
    ctx.ui.setStatus(INSTRUCTIONS_STATUS, instructionsProblem !== undefined ? `instructions: ${instructionsProblem}` : instructionsStatus(set));
  }

  /** The model of new sessions: changed only when the operator makes one the default (and set by the first choice of a home without one). */
  function rememberModel(pattern: string): void {
    try {
      saveDefault(defaultsPath, "model", pattern);
      host.settingsChanged("defaults", ["model"]);
    } catch (error) {
      live?.ctx?.ui.notify(`harness: model not saved for new sessions: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  }

  function rememberDefault<K extends keyof Defaults>(key: K, value: Defaults[K]): void {
    try {
      saveDefault(defaultsPath, key, value);
      host.settingsChanged("defaults", [key]);
    } catch (error) {
      live?.ctx?.ui.notify(`harness: ${key} not saved for new sessions: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
  }

  const controller: HarnessController = {
    setNextMode(mode) {
      nextMode = mode;
    },

    setOperatorMachine(machine) {
      operatorMachine = machine;
    },

    messageFrom({ text, from, mode, machine }) {
      const pi = live?.pi;
      const ctx = live?.ctx;
      if (pi === undefined || ctx === undefined) {
        throw new Error("the session is not open yet: no message is taken");
      } else {
        if (machine !== undefined) {
          operatorMachine = machine;
        } else {
          // no machine told: the session's stays
        }
        const message = { customType: ENTRY.sent, content: text, display: true, details: { from } };
        if (ctx.isIdle()) {
          // it starts a run, in the mode it names (else the session's), its selector naming its sender (before_agent_start)
          requestedMode = mode;
          pi.sendMessage(message, { triggerTurn: true });
          return "start";
        } else {
          // into the run going on, in its mode: a selector naming its sender before it
          pi.sendMessage(selectorMessage(from), { triggerTurn: true, deliverAs: "steer" });
          pi.sendMessage(message, { triggerTurn: true, deliverAs: "steer" });
          return "steer";
        }
      }
    },

    set(change) {
      const current = store.current;
      const next: Partial<HarnessState> = {};
      if (change.madness !== undefined && change.madness !== current.madness) {
        live?.pi.appendEntry(ENTRY.madness, writeEntry(ENTRY_TYPES.madness, { enabled: change.madness }));
        rememberDefault("madness", change.madness);
        next.madness = change.madness;
      } else {
        // madness unchanged
      }
      store.reset({ ...current, ...next });
    },

    setInstructions(name) {
      if (!isCurrentSet(name)) {
        throw new Error(`no instruction set ${name} (${CURRENT_SETS.join(", ")})`);
      } else if (live?.ctx === undefined) {
        throw new Error("no session yet");
      } else {
        if (launch === undefined) {
          // new sessions start with the last choice, as with madness
          rememberDefault("instructions", name);
        } else {
          // a subagent never writes the user's defaults
        }
        const chosen = instructions(name);
        if (chosen.name === activeInstructions().name) {
          return { reload: false };
        } else {
          // recorded first: the session's extensions, loading again, take it from the active set
          live.pi.appendEntry(ENTRY.instructions, writeEntry(ENTRY_TYPES.instructions, { name: chosen.name }));
          useInstructions(chosen);
          store.update({ instructions: name, ...(live.ctx.isIdle() ? {} : { reloadPending: true }) });
          return { reload: true };
        }
      }
    },

    takeSessionInstructions(entries) {
      const name = sessionInstructions(entries, () => {
        if (launch !== undefined) {
          return launch.instructions ?? DEFAULT_INSTRUCTIONS;
        } else {
          return defaultsPath.read().instructions ?? DEFAULT_INSTRUCTIONS;
        }
      });
      if (!isCurrentSet(name)) {
        useInstructions(instructions(DEFAULT_INSTRUCTIONS));
        instructionsProblem = `the session's instruction set ${name} is not in this harness (${CURRENT_SETS.join(", ")}): it runs on ${DEFAULT_INSTRUCTIONS}`;
        return instructionsProblem;
      } else {
        useInstructions(instructions(name));
        instructionsProblem = undefined;
        return undefined;
      }
    },

    async setModelRef(ref) {
      if (live?.ctx === undefined || modelRefs === undefined) {
        throw new Error("no session yet");
      } else {
        const outcome = await modelRefs.apply(live.ctx, ref);
        if (!outcome.ok) {
          throw new Error(outcome.message);
        } else {
          return { resolved: outcome.resolved };
        }
      }
    },

    async selectModel(choice) {
      const ctx = live?.ctx;
      let selected: { resolved: string; pattern: string };
      if (ctx === undefined || modelRefs === undefined) {
        throw new Error("no session yet");
      } else if ("ref" in choice) {
        const { base, thinking } = splitThinking(choice.ref);
        const pattern = joinThinking(base, choice.thinking ?? thinking);
        selected = { ...(await controller.setModelRef(pattern)), pattern };
      } else {
        const outcome = await modelRefs.selectExact(ctx, choice.provider, choice.id, choice.thinking as ThinkingSuffix | undefined);
        if (!outcome.ok) {
          throw new Error(outcome.message);
        } else {
          selected = { resolved: outcome.resolved, pattern: joinThinking(`${choice.provider}/${choice.id}`, choice.thinking) };
        }
      }
      if (launch === undefined && controller.defaultModel() === undefined) {
        rememberModel(selected.pattern); // a home's first choice: the default from now on
      } else {
        // the default stays: only the operator changes it
      }
      return { resolved: selected.resolved };
    },

    defaultModel() {
      return defaultsPath.read().model;
    },

    setDefaultModel(pattern) {
      if (launch === undefined) {
        rememberModel(pattern);
      } else {
        throw new Error("a subagent's session keeps no default model: it is the user's");
      }
    },

    modelLevels() {
      return defaultsPath.read().modelLevels ?? {};
    },

    setModelLevel(model, level) {
      if (launch === undefined) {
        saveModelLevel(defaultsPath, model, level);
        host.settingsChanged("defaults", ["modelLevels"]);
      } else {
        throw new Error("a subagent's session keeps no model levels: they are the user's");
      }
    },

    mcGet() {
      return mcView(mc().paths);
    },

    mcSet(setting) {
      const { paths, resolve } = mc();
      return mcSet(paths, setting, resolve);
    },

    giveHistorian(connected) {
      const ctx = live?.ctx;
      if (ctx === undefined || launch !== undefined || connected.length === 0) {
        return; // no session, a subagent, or no provider to choose of: a login comes first
      } else {
        try {
          const { paths, resolve } = mc();
          if (mcHistorianMissing(paths)) {
            const models = ctx.modelRegistry.getAll();
            const choice = historianChoice(connected, {
              resolve: (ref) => {
                const resolved = resolve(ref);
                return resolved.ok ? resolved.model : undefined;
              },
              levels: (name) => {
                const model = models.find((candidate) => `${candidate.provider}/${candidate.id}` === name);
                return model !== undefined ? getSupportedThinkingLevels(model) : undefined;
              },
            });
            const given = choice !== undefined ? mcGiveHistorian(paths, choice, resolve) : undefined;
            if (given !== undefined) {
              ctx.ui.notify(`magic-context: ${given} compresses old history (its historian); another model: /panel mc.historian`, "info");
            } else if (choice === undefined) {
              ctx.ui.notify("magic-context: its historian has no model, so old history is not compressed: choose one in /panel mc.historian", "warning");
            } else {
              // another agent gave it one meanwhile
            }
          } else {
            // chosen, or turned off
          }
        } catch (error) {
          ctx.ui.notify(`magic-context's historian got no model: ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
      }
    },

    async interrupt(reason) {
      // the message queued first: the request that follows the stopped calls carries it
      await host.steer(reason);

      return stopCalls(stopLine({ by: "interrupt", comment: reason.trim().replace(/\.$/, "") }));
    },

    stopCalls() {
      return stopCalls(stopLine({ by: "run" }));
    },

    agentStopping() {
      agentStopping = true;
    },

    subscriptionLimits(providers) {
      limits.take(providers);
      if (live?.ctx !== undefined) {
        showLimits(live.ctx);
      } else {
        // drawn when the session starts
      }
    },

    mcpOffers(machines) {
      offers = machines;
      if (live !== undefined) {
        lend(live.pi);
      } else {
        // registered when the extension loads
      }
    },

    resourcesChanged(changed) {
      if (changed.length === 0) {
        // a reload makes the list empty: nothing is pending any more, the model has read nothing since
        sentInstructions.clear();
        store.update({ changed, reloadPending: false });
      } else {
        store.update({ changed });
      }
    },

    async report() {
      const bundle = readManifest();
      const claude = await preflight(claudeCommand());
      return [
        "manifest" in bundle ? `harness ${bundle.manifest.harness}` : `harness (no bundle manifest: ${bundle.problem})`,
        `Claude Code: ${claude.ok ? `${claude.version}, logged in with a Claude subscription` : claude.message}`,
        ...("manifest" in bundle ? depsReport(bundle.manifest, []).split("\n").slice(1) : []),
      ].join("\n");
    },

    laneLive() {
      const foreground = subagents.foreground();
      return foreground !== undefined ? { lane: foreground.lane.lane, streaming: foreground.lane.streaming ?? null } : undefined;
    },
    bundledMcpServers() {
      const bundle = readManifest();
      return "manifest" in bundle ? Object.keys(bundledMcpServers(bundle.manifest, hereOf())) : [];
    },
    state() {
      return store.current;
    },

    tasks: {
      async stop(id, by, force = false) {
        const task = book.get(id);
        if (task === undefined) {
          throw new Error(`no task ${id}`);
        } else if (task.kind === "command") {
          commands.stop(id, by, force);
        } else if (task.kind === "timer") {
          timers.stop(id, by);
        } else {
          await subagents.stop(id, by);
        }
      },
      async send(id, text) {
        const task = book.get(id);
        if (task === undefined) {
          throw new Error(`no task ${id}`);
        } else if (task.kind === "command") {
          commands.send(id, text);
        } else if (task.kind === "timer") {
          throw new Error(`${id} is a timer: it takes no input`);
        } else {
          await subagents.send(id, text, "operator");
        }
      },
      async ttyOpen(id) {
        return await commands.ttySnapshot(id);
      },
      async stopAll() {
        // the session's timers stay its own, waiting: the hub starts its agent at their time
        timers.detach();
        await Promise.all([commands.stopAll(), subagents.stopAll()]);
      },
      async stopWork() {
        // a subagent's work, stopped by the agent that gave it: its calls and its run, then every task of it (their ends told to nobody)
        stopCalls(stopLine({ by: "run" }));
        live?.ctx?.abort();
        const running = book.list().filter((task) => !taskEnded(task));
        for (const task of running) {
          if (task.kind === "command") {
            commands.stop(task.id, "agent");
          } else if (task.kind === "timer") {
            timers.stop(task.id, "agent");
          } else {
            await subagents.stop(task.id, "agent");
          }
        }
      },
    },
  };

  /**
   * The MCP servers other machines lend this session (the hub's harness_offers), registered as
   * `<server>-on-<machine>` (pi's server names: letters, digits, `-`, `_`): each the bridge
   * (cli/mcp-bridge.ts) to that machine's server. What is lent comes at once; what is no longer
   * lent goes once the tool calls running now ended (lend again at their end).
   */
  const lend = (pi: ExtensionAPI): void => {
    const wanted = new Map(
      offers.flatMap(({ machine, servers }) =>
        servers.map((server): [string, McpServerConfig] => [
          lentServerName(server.name, machine),
          {
            description: fillValues(activeInstructions().prompt.lent_server, { MACHINE: machine, DESCRIPTION: server.description }, "prompt.lent_server"),
            command: process.execPath,
            args: [entry("mcp-bridge"), machine, server.name],
            env: { HARNESS_HOME: "${HARNESS_HOME}", HARNESS_CALLER: "${HARNESS_CALLER}" },
            timeout: 120,
            exposure: "codemode",
          },
        ]),
      ),
    );
    for (const name of [...lent]) {
      if (wanted.has(name)) {
        // still lent
      } else if (toolsRunning > 0) {
        // a call in flight may be its: it ends with the reason its machine's hub tells, then the server goes
      } else {
        pi.unregisterMcpServer(name);
        lent.delete(name);
      }
    }
    for (const [name, config] of wanted) {
      if (!lent.has(name)) {
        try {
          pi.registerMcpServer(name, config);
          lent.add(name);
        } catch (error) {
          live?.ctx?.ui.notify(`harness: ${name} is not available: ${error instanceof Error ? error.message : String(error)}`, "error");
        }
      } else {
        // registered already
      }
    }
  };

  const factory: ExtensionFactory = (pi) => {
    live = { pi, ctx: undefined };
    const refs = new ModelRefs(pi, (model) => store.update({ model }));
    modelRefs = refs;

    const authorizeChange: Authorize = createAuthorizer({
      interactions: host.interactions,
      mode: () => store.current.mode,
      madness: () => store.current.madness,
      steer: (text) => void host.steer(text),
      ...(launch !== undefined ? { by: launch.name } : {}),
    });
    // toolCallId -> the operator's comment on an approved change: opens the tool's result
    const gateComments = new Map<string, string>();
    const authorizeWithComment: Authorize = async (ctx, request) => {
      const decision = await authorizeChange(ctx, request);
      if (decision.kind === "allowed" && decision.comment !== undefined) {
        gateComments.set(request.toolCallId, decision.comment);
      } else {
        // blocked, or allowed without a comment
      }
      return decision;
    };

    registerExtensionParts(pi, host, { interrupts, agentDir: layout.agent, commands, mode: () => store.current.mode, calls: bashCalls, outputs }, authorizeWithComment);
    // a reload registers again what machines lend now (the registry is the new extension's)
    lent.clear();
    toolsRunning = 0;
    lend(pi);
    pi.on("tool_execution_start", () => {
      toolsRunning += 1;
    });
    pi.on("tool_execution_end", () => {
      toolsRunning = Math.max(0, toolsRunning - 1);
      if (toolsRunning === 0) {
        // what went while they ran leaves now
        lend(pi);
      } else {
        // others still run
      }
    });
    // a run's end ends its calls, however they ended
    pi.on("agent_end", () => {
      toolsRunning = 0;
      lend(pi);
    });
    // harness's settings from the agent, on the operator's request: the harness-settings skill opens the tools
    const settingsOwners = new SettingsOwners({
      hub: host.hub,
      settingsChanged: (group, keys) => host.settingsChanged(group, keys),
      mode: () => store.current.mode,
      defaults: defaultsPath,
      hubSettings,
      library: new AtomicSettingsStorage(process.cwd(), layout.agent),
      mc,
      session: { name: () => pi.getSessionName(), rename: (name) => pi.setSessionName(name) },
    });
    let settingsSkill: { path: string | undefined } | undefined;
    registerSkillGate(pi, {
      skill: SETTINGS_SKILL,
      path: () => {
        settingsSkill ??= { path: skillsOn(readManifest(), launch !== undefined).includes(SETTINGS_SKILL) ? activeInstructions().skillPaths(layout.run)[SETTINGS_SKILL] : undefined };
        return settingsSkill.path;
      },
      allowed: launch === undefined,
      gated: { kind: "tools", tools: settingsTools(settingsOwners) },
    });
    // the operator's Telegram writes as him: his own skill, his rules of its use, opens its tools
    const telegramSkill = join(layout.agent, "skills", TELEGRAM_SKILL, "SKILL.md");
    const telegramBundle = readManifest();
    registerSkillGate(pi, {
      skill: TELEGRAM_SKILL,
      path: () => (existsSync(telegramSkill) ? telegramSkill : undefined),
      missing: { path: telegramSkill, writtenBy: TELEGRAM_SETUP_SKILL },
      allowed: launch === undefined,
      gated: { kind: "server", name: TELEGRAM_SERVER, config: () => telegramServerConfig(telegramBundle, hereOf()) },
    });
    registerTaskTools(pi, {
      book,
      journal,
      commands,
      timers,
      outputs,
      bashCalls,
      subagents,
      interrupts,
      agentDir: layout.agent,
      mode: () => store.current.mode,
      model: (ctx) => store.current.model?.ref ?? (ctx.model !== undefined ? `${ctx.model.provider}/${ctx.model.id}` : undefined),
      subagent: launch !== undefined,
      hub: host.hub,
      operatorMachine: () => operatorMachine,
      senderName,
    });
    const offExtensionEvents = receiveExtensionEvents(pi, journal, (message) => {
      console.error(`[harness] ${message}`);
      live?.ctx?.ui.notify(`[harness] ${message}`, "warning");
    });
    // Claude Code on the user's subscription as models of pi (a session's, or a subagent's)
    registerClaudeCode(pi, { runDir: layout.run, bridge: claudeBridgeCommand(), interactions: host.interactions });

    let cycleStart: number | undefined;
    let baselineCost = 0;
    let systemPromptShown = false;
    let compactionOffReported = false;

    // pi's compaction and its summaries of a branch left behind are never harness's, whatever
    // magic-context's own settings: magic-context keeps the context, the model is asked for nothing else
    pi.on("session_before_compact", () => ({ cancel: true }));
    pi.on("session_before_tree", (event) => (event.preparation.userWantsSummary ? { cancel: true } : undefined));

    pi.on("session_start", async (_event, ctx) => {
      live = { pi, ctx };
      nextMode = undefined;
      cycleStart = undefined;
      baselineCost = 0;
      systemPromptShown = false;
      compactionOffReported = false;
      gateComments.clear();
      interrupts.clear();
      store.reset(launch !== undefined ? restoreChildState(store.current, launch) : restoreState(pi, ctx, defaultsPath, store.current));
      // the machine the operator wrote from last, as the session's records keep it (a run an event starts names it)
      operatorMachine = lastData<ModeEntryData>(ctx.sessionManager.getBranch(), ENTRY_TYPES.mode)?.machine ?? operatorMachine;
      recordSubagent(pi, ctx);
      recordInstructions(pi, ctx);
      outputs.attach(ctx.sessionManager.getSessionId());
      book.attach(pi);
      journal.attach(pi, ctx);
      restoreTasks(ctx);
      // a fork into another folder: the model learns where its history's paths were (moved.ts)
      try {
        const moved = movedSession(ctx.sessionManager.getHeader(), ctx.sessionManager.getCwd(), ctx.sessionManager.getEntries() as { type?: string; customType?: string; details?: unknown }[]);
        if (moved !== undefined) {
          pi.sendMessage({ customType: MOVED_MESSAGE_TYPE, content: movedMessage(moved), display: true, details: moved }, { deliverAs: "nextTurn" });
        } else {
          // no fork into another folder, or told already
        }
      } catch (error) {
        ctx.ui.notify(`harness: the session's earlier folder could not be told to the model: ${error instanceof Error ? error.message : String(error)}`, "warning");
      }
      // magic-context's models derived from references are derived again (the newest of their families)
      if (launch === undefined) {
        try {
          const { paths, resolve } = mc();
          for (const notice of mcRefresh(paths, resolve)) {
            ctx.ui.notify(`magic-context: ${notice}`, "info");
          }
        } catch (error) {
          ctx.ui.notify(`magic-context's models not derived again: ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
      } else {
        // a subagent leaves magic-context's models to its session
      }
      // the session's model reference resolves again; a new session takes the default model, a
      // family's reference or an exact model (a subagent's model comes with each of its tasks: its
      // agent sets it)
      const defaultModel = defaultsPath.read().model;
      const fresh = !ctx.sessionManager.getBranch().some((entry) => entry.type === "message");
      const take = launch === undefined && fresh && defaultModel !== undefined && lastModelRef(ctx) === undefined;
      if (take && defaultModel !== undefined) {
        // before the session takes its first prompt
        const outcome = await refs.select(ctx, defaultModel);
        if (!outcome.ok) {
          ctx.ui.notify(`default model ${defaultModel}: ${outcome.message}`, "warning");
        } else {
          // selected
        }
      } else {
        // it awaits the model's change: a reload meanwhile makes this instance's pi and ctx stale,
        // and the next instance refreshes on its own start
        void refs.refresh(ctx).catch((error: unknown) => host.log.warn("model_refresh_failed", errorFields(error)));
      }
    });

    pi.on("model_select", (_event, ctx) => {
      refs.selected(ctx);
    });

    pi.on("thinking_level_select", (event, ctx) => {
      // the reference the session follows takes the level (Shift+Tab): it is what resolves again;
      // the default model stays
      refs.thinkingSelected(ctx, event.level);
    });

    pi.on("session_tree", (_event, ctx) => {
      store.reset(launch !== undefined ? restoreChildState(store.current, launch) : restoreState(pi, ctx, defaultsPath, store.current));
      restoreTasks(ctx);
      prefixes.reset(); // another branch: its context starts anew
    });

    // the model's context: a projection of the operator's transcript (core/session-projection.ts), on the
    // messages magic-context's handler left (it runs first: pi's order); an orphan call's result is read
    // once from its command's output in the session's store and kept, so every request projects it the
    // same. The calls a dead agent left are read as the session starts, before its first run
    const orphanResults = new Map<string, string>();
    const readOrphans = (messages: readonly AgentMessage[], branch: SessionEntry[]): void => {
      for (const orphan of orphanCalls(messages, branch).filter((candidate) => !orphanResults.has(candidate.id))) {
        orphanResults.set(orphan.id, orphanResult(outputs, orphan));
      }
    };
    pi.on("session_start", (_event, ctx) => {
      const branch = ctx.sessionManager.getBranch();
      readOrphans(branch.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])), branch);
    });
    pi.on("context", (event, ctx) => {
      const branch = ctx.sessionManager.getBranch();
      readOrphans(event.messages, branch);
      return { messages: projectSession(event.messages, branch, orphanResults) };
    });

    // a cache miss's causes: what of each request's prefix changed since the one before (core/prefix-change.ts)
    const prefixes = new PrefixWatch();
    pi.on("session_start", () => prefixes.reset());
    pi.on("session_compact", () => prefixes.reset());
    pi.on("before_provider_request", (event, ctx) => {
      const change = prefixes.request(event.payload);
      if (change !== undefined) {
        pi.appendEntry<PrefixChangeEntry>(ENTRY.prefixChange, writeEntry(ENTRY_TYPES.prefixChange, change));
      } else {
        // the prefix as it was, or nothing to compare with
      }
      // the hub's setting, read at each request: a change of it counts from the next one
      const titles = ctx.model?.provider === "anthropic" && thinkingTitlesOn(hubSettings.read());
      return titles ? withThinkingTitles(event.payload) : undefined;
    });

    pi.on("after_provider_response", (event, ctx) => {
      const told = responseLimits(event.headers, Date.now());
      if (told !== undefined) {
        tellLimits(ctx, told.provider, told.limits);
      } else {
        // an answer that tells no limits: another provider, an API key
      }
    });
    pi.on("provider_stream_event", (event, ctx) => {
      const told = codexEventLimits(event.data);
      if (told !== undefined) {
        tellLimits(ctx, "openai-codex", told);
      } else {
        // not Codex's limits
      }
    });
    // another model shows at once what is known of its provider's limits
    pi.on("model_select", (_event, ctx) => showLimits(ctx));
    pi.on("session_start", (_event, ctx) => showLimits(ctx));

    pi.on("session_shutdown", async (event) => {
      live = undefined;
      clearInterval(limitsTicker);
      limitsTicker = undefined;
      offExtensionEvents();
      // tasks outlive a /reload (they are the host's); another session does not inherit them
      if (event.reason === "reload") {
        // its timers wait again as the next instance restores the tasks
        timers.detach();
        book.detach();
        journal.detach(true);
      } else if (event.reason === "new" || event.reason === "resume" || event.reason === "fork") {
        book.detach();
        journal.detach(false);
        void controller.tasks.stopAll();
      } else {
        // quit: the subagents waited for stop; the host stops the commands as the agent exits; the
        // timers wait in the session (the hub keeps them)
        timers.detach();
        await subagents.stopAll();
      }
    });

    pi.on("input", (event): InputEventResult => {
      // Extension-originated prompts (gate comments, task notifications) pass through verbatim.
      if (event.source === "extension") {
        return { action: "continue" };
      } else {
        const marked = modeOfText(event.text);
        const requested = nextMode ?? marked.mode;
        nextMode = undefined;
        if (event.streamingBehavior === undefined) {
          // the mode of the run this message starts: decided as it starts (before_agent_start)
          requestedMode = requested;
        } else {
          // steering continues the run in its mode
          pi.appendEntry<ModeEntryData>(ENTRY.mode, writeEntry(ENTRY_TYPES.mode, { mode: store.current.mode, ...(operatorMachine !== undefined ? { machine: operatorMachine } : {}) }));
        }
        return marked.text === event.text ? { action: "continue" } : { action: "transform", text: marked.text };
      }
    });

    pi.on("before_agent_start", async (event, ctx): Promise<BeforeAgentStartEventResult> => {
      // the run's mode, one for the whole run: an event's that starts it, else the operator's request
      const run = runModeOf(event, requestedMode ?? store.current.mode);
      requestedMode = undefined;
      runCause = run.cause;
      store.update({ mode: run.mode });
      const machine = operatorMachine !== undefined ? { machine: operatorMachine } : {};
      pi.appendEntry<ModeEntryData>(ENTRY.mode, writeEntry(ENTRY_TYPES.mode, { mode: run.mode, ...(run.cause !== undefined ? { cause: run.cause } : {}), ...machine }));
      cycleStart = Date.now();
      baselineCost = sessionCost(ctx.sessionManager.getEntries());
      const workspaceRoot = await scratchWorkspaceRoot(ctx);
      // the tools declared this run, one list for the whole run, made at its start: the lsp_* tools
      // while the hub's switch is on (read at each run's start); no tool whose schema is invalid
      // (core/tool-schemas.ts: a model API refuses the whole request for one), whoever declares it and
      // however pi activated it again (a reload, a late registration) — the session's resources tell it
      const lsp = lspOn(hubSettings.read());
      {
        const active = pi.getActiveTools();
        const tools = pi.getAllTools();
        // only what may be declared is checked: a tool codemode alone reaches sends no schema to a model
        const invalid = new Set(tools.filter((tool) => (active.includes(tool.name) || isLspTool(tool.name)) && checkToolSchema(tool.parameters).invalid.length > 0).map((tool) => tool.name));
        const lspTools = tools.map((tool) => tool.name).filter(isLspTool);
        const declared = [...active.filter((name) => !isLspTool(name)), ...(lsp ? lspTools : [])].filter((name) => !invalid.has(name));
        if (declared.length !== active.length || declared.some((name) => !active.includes(name))) {
          pi.setActiveTools(declared);
        } else {
          // as the switch and the schemas say already
        }
      }
      // the project's settings alone, never the global ones
      const noBeautifulCode = (piSettings(ctx.cwd, layout.agent).getProjectSettings() as Record<string, unknown>)["noBeautifulCodeAnymore"] === true;
      const { foreignCustomPrompt } = assembleSystemPrompt(event.systemPromptOptions, {
        activeTools: pi.getActiveTools(),
        workspaceRoot,
        addedTools: agentPackagesOf(readManifest()),
        skills: skillsOn(readManifest(), launch !== undefined),
        lsp: pi.getActiveTools().some(isLspTool),
        noBeautifulCode,
      });
      if (foreignCustomPrompt) {
        ctx.ui.notify("[harness] SYSTEM.md (or another extension's customPrompt) appended after the harness preamble.", "info");
      } else {
        // the harness prompt alone
      }
      // another session's message that starts the run: the selector names its sender
      const from = event.messageType === "custom" ? sentFrom(event.message as { role?: unknown; customType?: unknown; details?: unknown }) : undefined;
      return { message: selectorMessage(from) };
    });

    pi.on("agent_start", (_event, ctx) => {
      // the events waiting for a run of this mode join it
      journal.runStarted(store.current.mode);
      // a run whose system prompt is not harness's own instructions is refused before its first
      // request (pi awaits agent_start before it calls the model): the session tells why, the model
      // is not called — checked here, apart from the prompt's making, which may be what failed
      const problem = systemPromptProblem(ctx.getSystemPrompt());
      if (problem !== undefined) {
        console.error(`[harness] run refused: ${problem}`);
        pi.appendEntry(ENTRY.refused, writeEntry(ENTRY_TYPES.refused, { reason: problem }));
        ctx.abort();
      } else {
        // harness's own instructions
      }
      if (launch === undefined && !compactionOffReported && mcCompactionOff(mc().paths)) {
        compactionOffReported = true;
        ctx.ui.notify("[harness] harness runs on magic-context: its compaction.enabled=false is not supported (pi's compaction is off in harness); the context is not managed until it is on again", "error");
      } else {
        // magic-context keeps the context, a subagent's session, or already reported this session
      }
      if (!systemPromptShown) {
        systemPromptShown = true;
        pi.appendEntry<SystemPromptEntryData>(
          ENTRY.systemPrompt,
          writeEntry(ENTRY_TYPES.systemPrompt, {
            text: ctx.getSystemPrompt(),
            model: ctx.model !== undefined ? `${ctx.model.provider}/${ctx.model.id}` : "unknown",
          }),
        );
      } else {
        // shown once per session
      }
    });

    pi.on("agent_settled", (_event, ctx) => {
      if (ctx.isIdle()) {
        const now = Date.now();
        const durationMs = cycleStart !== undefined ? now - cycleStart : undefined;
        const costUsd = durationMs !== undefined ? sessionCost(ctx.sessionManager.getEntries()) - baselineCost : undefined;
        const leaf = ctx.sessionManager.getLeafEntry();
        const interrupted =
          leaf?.type === "message" && leaf.message.role === "assistant" && (leaf.message.stopReason === "aborted" || leaf.message.stopReason === "error");
        pi.appendEntry<FinishedEntryData>(
          ENTRY.finished,
          writeEntry(ENTRY_TYPES.finished, {
            mode: store.current.mode,
            model: ctx.model !== undefined ? `${ctx.model.provider}/${ctx.model.id}` : undefined,
            effort: ctx.thinkingLevel,
            finishedAt: now,
            durationMs,
            costUsd,
            interrupted,
            ...(agentStopping ? { stopped: "agent" as const } : {}),
          }),
        );
        // the first event waiting for another mode starts its run now
        journal.runSettled();
      } else {
        // a message queued as it ended keeps the run going: the banner comes when it settles
      }
    });

    pi.on("tool_call", async (event, ctx) => {
      if (event.toolName === "write" || event.toolName === "edit") {
        const path = (event.input as { path?: unknown }).path;
        if (typeof path !== "string" || path === "") {
          return { block: true, reason: `${event.toolName} blocked: File path is required` };
        } else {
          const decision = await authorizeWithComment(ctx, {
            tool: event.toolName,
            toolCallId: event.toolCallId,
            paths: [path],
            lines: [`${event.toolName}: ${path}`],
          });
          switch (decision.kind) {
            case "allowed":
              return undefined;
            case "blocked":
              return { block: true, terminate: decision.terminate, reason: decision.reason };
            default:
              throw new Error(`unknown change decision: ${JSON.stringify(decision satisfies never)}`);
          }
        }
      } else {
        return undefined; // no file change: a command runs as written, recorded whole (tools/record.ts)
      }
    });

    // An approved change's comment opens its result (the model sees it next to the change) and
    // stays in the details, from which every client draws it.
    pi.on("tool_result", (event) => {
      const comment = gateComments.get(event.toolCallId);
      if (comment === undefined || event.isError) {
        return undefined;
      } else {
        gateComments.delete(event.toolCallId);
        const details = typeof event.details === "object" && event.details !== null ? event.details : {};
        return {
          content: [{ type: "text", text: `✻ your comment: ${comment}` }, ...(event.content ?? [])],
          details: { ...details, gateComment: comment },
        };
      }
    });

    pi.registerCommand("madness", {
      description: "Toggle full write/edit permission bypass; new sessions start with the last choice",
      handler: async (_args, ctx) => {
        controller.set({ madness: !store.current.madness });
        ctx.ui.notify(store.current.madness ? "madness mode enabled: permission gates disabled" : "madness mode disabled: permission gates restored", "info");
      },
    });

    // The session runs it by itself at every change of what it loaded (the agent's resource watch), and
    // Ctrl+R too: idle, it reloads at once; during a run the instructions' new text reaches the model at
    // its next step — each text once — and one reload follows the run, however many changes came.
    pi.registerCommand("reload", {
      description: "Reload this session's extensions, skills, prompts, context files and settings (a change reloads by itself)",
      handler: async (_args, ctx) => {
        if (!ctx.isIdle()) {
          const sent = (path: string): boolean => sentInstructions.has(path) && sentInstructions.get(path) === instructionsText(path);
          const fresh = store.current.changed.filter((resource) => resource.kind === "instructions" && !sent(resource.absolute));
          if (fresh.length > 0) {
            for (const resource of fresh) {
              sentInstructions.set(resource.absolute, instructionsText(resource.absolute));
            }
            pi.sendMessage(
              { customType: INSTRUCTIONS_MESSAGE_TYPE, content: instructionsMessage(fresh), display: true, details: { paths: fresh.map((resource) => resource.path) } },
              { deliverAs: "steer" },
            );
          } else {
            // the model has their text: nothing to send now
          }
          if (store.current.reloadPending) {
            return; // a reload waits for this run's end already
          } else {
            store.update({ reloadPending: true });
          }
        } else {
          // idle: at once
        }
        // after the run: a session reloads only when idle
        await ctx.waitForIdle();
        // the end of this handler: what follows runs on the new extensions (the host tells the outcome)
        await ctx.reload();
      },
    });

    pi.registerCommand("-", {
      description: "Stop the running tool calls (bash, MCP, scripts; the subagent in the foreground) and steer the message",
      handler: async (args, ctx) => {
        const text = args.trim();
        if (text === "") {
          ctx.ui.notify("Usage: /- <message>", "warning");
        } else {
          const stopped = await controller.interrupt(text);
          ctx.ui.notify(stopped > 0 ? `stopped ${stopped} call(s) — message steered to the model` : "message steered to the model", "info");
        }
      },
    });

    // the last of harness's tool_call handlers: the gates, their dialogs and refusals see `$NAME`, a
    // blocked call never gets the value
    registerSecretSubstitution(pi);

    pi.registerEntryRenderer<ModeEntryData>(ENTRY.mode, entryRenderers.mode);
    pi.registerEntryRenderer<FinishedEntryData>(ENTRY.finished, entryRenderers.finished);
    pi.registerEntryRenderer<SystemPromptEntryData>(ENTRY.systemPrompt, entryRenderers.systemPrompt);
    pi.registerEntryRenderer(ENTRY.modelRef, entryRenderers.modelRef as never);

    // a subagent's task in the foreground: its transcript is drawn below the call, which shows only the call;
    // every task tool's result is its YAML whole
    pi.registerToolRenderer((toolName, next) => (toolName === "task_start" ? (taskRenderers as never) : TASK_TOOLS.has(toolName) ? taskToolRenderers(next()) : next()));
    // send_file is gone (display_file shows any file): its rows in journals draw as display_file's card
    pi.registerToolRenderer((toolName, next) => (toolName === "send_file" ? (sendFileRenderers as never) : next()));
  };

  return { factory, controller };
}

/** How Claude Code runs the bridge to this agent: this process's node on the CLI's claude-bridge.ts. */
function claudeBridgeCommand(): string[] {
  return [process.execPath, entry("claude-bridge")];
}

/**
 * The skills harness brings: the instruction set's `web-research`, `testing` and `system-config`;
 * `harness-settings` and `telegram-setup` only to the agent the operator talks to (never a subagent);
 * `server` only on a hub its configuration declares a shared server (HARNESS_SERVER from the hub); a
 * bundled tool's skill only when the tool is installed (`documents`), and those generated from bundled
 * tools (the manifest's, files of the bundle: cage's, git review's, agent-desktop's where it is
 * installed); none the package turned off (nix `skills`: the
 * manifest's disabledSkills).
 */
function skillNamesOf(bundle: ReturnType<typeof readManifest>, subagent: boolean): { own: string[]; generated: Record<string, string> } {
  const disabled = new Set("manifest" in bundle ? (bundle.manifest.disabledSkills ?? []) : []);
  const own = [
    "web-research",
    "testing",
    "system-config",
    // only the agent the operator talks to changes settings: a subagent never gets the skill or its tools
    ...(subagent ? [] : [SETTINGS_SKILL]),
    // Telegram is set up with the operator: never by a subagent, whose server is never registered
    ...(subagent ? [] : [TELEGRAM_SETUP_SKILL]),
    ...(process.env.HARNESS_SERVER === "1" ? ["server"] : []),
    ...bundledSkills(bundle),
  ];
  const generated = "manifest" in bundle ? bundle.manifest.skills : {};
  return {
    own: own.filter((name) => !disabled.has(name)),
    generated: Object.fromEntries(Object.entries(generated).filter(([name]) => !disabled.has(name))),
  };
}

/** The names of the skills on: the prompt's rules of the bundled skills follow them. */
function skillsOn(bundle: ReturnType<typeof readManifest>, subagent: boolean): string[] {
  const { own, generated } = skillNamesOf(bundle, subagent);
  return [...own, ...Object.keys(generated)];
}

/** The SKILL.md files pi loads: the instruction set's laid out under `runDir`, then the generated ones. */
function skillPathsOf(bundle: ReturnType<typeof readManifest>, runDir: string, subagent: boolean): string[] {
  const { own, generated } = skillNamesOf(bundle, subagent);
  const laidOut = activeInstructions().skillPaths(runDir);
  return [
    ...own.map((name) => {
      const path = laidOut[name];
      if (path === undefined) {
        throw new Error(`harness: the instruction set ${activeInstructions().name} has no skill ${name}`);
      } else {
        return path;
      }
    }),
    ...Object.values(generated),
  ];
}

/** The Telegram server as pi takes it (whether it is lent is its machine's hub's), where the bundle has it and the store this machine's session. */
function telegramServerConfig(bundle: ReturnType<typeof readManifest>, here: Here): McpServerConfig | undefined {
  const server = "manifest" in bundle ? bundledMcpServers(bundle.manifest, here)[TELEGRAM_SERVER] : undefined;
  if (server === undefined) {
    return undefined; // outside the bundle, or no session of this machine
  } else {
    const { lend: _lend, ...config } = server;
    return config;
  }
}

function registerExtensionParts(pi: ExtensionAPI, host: ExtensionHost, builtins: BuiltinsDeps, authorize: Authorize): void {
  const { interrupts } = builtins;
  const bundle = readManifest();
  if ("manifest" in bundle) {
    for (const [name, { lend: _lend, ...config }] of Object.entries(bundledMcpServers(bundle.manifest, hereOf()))) {
      if (name === TELEGRAM_SERVER) {
        // its skill's gate registers it (core/skill-tools.ts), closed
      } else {
        // whether it is lent is its machine's hub's to know (mcp-launch.ts), not pi's
        pi.registerMcpServer(name, { ...config, enabled: !DISABLED_MCP_SERVERS.has(name) });
      }
    }
  } else {
    // outside the bundle (tests, a checkout without the manifest): no bundled servers
  }

  registerLsp(pi, "manifest" in bundle ? lspToolchain(bundle.manifest) : { problem: bundle.problem }, authorize, (ctx, path) => isScratchPath(ctx, path));
  registerBuiltins(pi, builtins);
  registerPackages(pi, layoutOf(host.dataDir).agent);
  registerProjectTree(pi);
  registerAskSecret(pi, host.interactions);
  // the session's secrets for codemode, no skill to open them: the prompt's Secrets rule says when
  registerSecretTools(pi, { mode: builtins.mode, agentDir: builtins.agentDir, hub: host.hub, outputs: builtins.outputs });
  registerAskUser(pi, host.interactions);
  registerDisplayFile(pi);
  registerBanner(pi, bannerKitOf(bundle), authorize);
  // after ask_secret's masking: the file an answer is kept in holds it masked
  registerAnswerLimit(pi);

  // laid out when the agent's library asks for them: a client that loads the extension for its
  // renderers alone (tui/presentation.ts) has no home to lay them out in
  pi.on("resources_discover", () => ({ skillPaths: skillPathsOf(bundle, layoutOf(host.dataDir).run, host.subagent !== undefined) }));
}

/** A subagent's state: its agent's madness; it never reads or writes the user's defaults. */
function restoreChildState(previous: HarnessState, launch: SubagentLaunch): HarnessState {
  return { ...previous, madness: launch.madness };
}

/** The session's state as its entries hold it; a new session takes the saved defaults and records them. */
function restoreState(pi: ExtensionAPI, ctx: ExtensionContext, defaultsFile: { read(): Defaults }, previous: HarnessState): HarnessState {
  const branch = ctx.sessionManager.getBranch();
  const recorded = branch.some((entry) => entry.type === "message" || (entry.type === "custom" && entry.customType === ENTRY.madness));
  // the same reading a client makes of a session without its agent (protocol/stored-view.ts)
  const { madness, mode } = storedState(branch);

  if (recorded) {
    return { ...previous, madness, mode };
  } else {
    // a problem of the file is told by the file itself (its report)
    const defaults = defaultsFile.read();
    pi.appendEntry(ENTRY.madness, writeEntry(ENTRY_TYPES.madness, { enabled: defaults.madness }));
    return { ...previous, madness: defaults.madness, mode };
  }
}
