// The scripted model of the test stand: a pi extension that registers pi-ai's faux provider as
// `scenario/scripted` and plays the turns of a scenario file. Agents of a stand load it through
// HARNESS_TEST_EXTENSION; the file is HARNESS_TEST_SCENARIO (JSON: an array of turns). Each request
// the model receives is appended to HARNESS_TEST_REQUESTS (JSONL), for assertions on what the model
// was told. A turn without a script left answers "(no scripted turn)" so a test fails visibly.
// HARNESS_TEST_MODELS (a JSON array of ids, read when the agent starts) adds models to the
// provider's catalog, for tests of model references; an id `<provider>/<id>` registers the model
// under that provider instead (`anthropic/…`, `openai-codex/…`: it stands in for pi's own, which the
// stand never asks), playing the same turns.
//
// A turn belongs to an agent: `agent` is a subagent's name, or "main" (default) for a session's
// own agent (a request's mode selector says which subagent it is). Each request plays the
// first turn of its agent's kind nobody played yet,
// across all agents of the stand (a turn is claimed once, through a directory next to the file), so a
// session and its subagents run side by side without racing for each other's turns. A turn may
// also name the runs it belongs to (`on`): those the operator's messages start, or those an event
// starts (a task's end, an extension's event: their selector names it) — so a run an event starts
// meanwhile does not take a turn the test meant for the operator's next message.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type FauxContentBlock,
  type Message,
  type Provider,
} from "@earendil-works/pi-ai";

export type ScriptedTurn = {
  /** "main" (default): a session's own agent; otherwise the name of the subagent that plays it. */
  agent?: string;
  /** Played only in a session whose messages (the user's role: the operator's, another session's, the project's instructions) hold this text (of several sessions that play "main": which one). */
  session?: string;
  thinking?: string;
  text?: string;
  toolCalls?: { name: string; args: Record<string, unknown> }[];
  /** Answers once the test opens this gate (`StandHome.open`): the turn stays in progress while the test acts. */
  until?: string;
  /** Writes its message (text, calls), then holds its end until the test opens this gate: the message stays being written. */
  pause?: string;
  /** Writes the first half of its first call's arguments, then holds the rest until the test opens this gate: the call stays being written. */
  writing?: string;
  /** Begins to think, then holds the first words of its `thinking` until the test opens this gate. */
  mulling?: string;
  /** Writes its message (thinking, text, calls), then fails with this provider's error (`stopReason: "error"`): pi retries it when the error is one it retries. */
  error?: string;
  /**
   * The runs it is played in: "operator" (started by the operator's message), "event" (started by an event); any when absent.
   * A task's end during the run that started it joins that run: a script that wants a run of its own holds the end on a gate (`until`).
   */
  on?: "operator" | "event";
  /** The HTTP response's headers its answer comes with, as a provider's (pi's `after_provider_response`). */
  headers?: Record<string, string>;
  /** Raw events of the provider's stream before its message (pi's `provider_stream_event`). */
  events?: unknown[];
};

/** A gate's file: it exists once the test opened it. */
export function gatePath(scenarioPath: string, gate: string): string {
  return `${scenarioPath}.gates/${gate}`;
}

/** How often a held turn looks whether its gate is open. */
const GATE_POLL_MS = 20;

export const SCENARIO_PROVIDER = "scenario";
export const SCENARIO_MODEL = "scripted";

/** Whose request this is: a subagent's name (its mode selector says it is one), or "main". */
function role(context: { messages: Message[] }): string {
  for (const message of [...context.messages].reverse()) {
    const content = typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((block) => (block.type === "text" ? block.text : "")).join("") : "";
    const name = /<active-mode [^>]*role="subagent" name="([^"]+)"/.exec(content)?.[1];
    if (name !== undefined) {
      return name;
    } else {
      // not a subagent's selector
    }
  }
  return "main";
}

/** Whether the run of this request was started by an event: its latest selector names the task or the source. */
function startedByEvent(context: { messages: Message[] }): boolean {
  for (const message of [...context.messages].reverse()) {
    const content = typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.map((block) => (block.type === "text" ? block.text : "")).join("") : "";
    const selector = /<active-mode [^>]*\/>/.exec(content)?.[0];
    if (selector !== undefined) {
      return / (result-of|event-of)="/.test(selector);
    } else {
      // not a selector
    }
  }
  return false;
}

/** The texts of the request's user messages: what tells sessions that play "main" apart. */
function userTexts(context: { messages: Message[] }): string {
  return (
    context.messages
      .flatMap((message) => (message.role !== "user" ? [] : typeof message.content === "string" ? [message.content] : message.content.map((block) => (block.type === "text" ? block.text : ""))))
      .join("\n")
      // a run's selector is harness's, not a message: it names the session that wrote (`from="<its name>"`), whose text it is not
      .replace(/<active-mode [^>]*\/>/g, "")
  );
}

/** Claims turn `index` for this process; false when another agent played it. */
function claim(scenarioPath: string, index: number): boolean {
  const dir = `${scenarioPath}.played`;
  mkdirSync(dir, { recursive: true });
  try {
    mkdirSync(`${dir}/${index}`);
    return true;
  } catch {
    return false;
  }
}

export default function scenarioModel(pi: ExtensionAPI): void {
  const scenarioPath = process.env.HARNESS_TEST_SCENARIO;
  const requestsPath = process.env.HARNESS_TEST_REQUESTS;
  // read at every request: a test adds turns while the agent runs
  const turns = (): ScriptedTurn[] => (scenarioPath !== undefined && scenarioPath !== "" ? (JSON.parse(readFileSync(scenarioPath, "utf8")) as ScriptedTurn[]) : []);
  const nextTurn = (me: string, run: "operator" | "event", session: string): ScriptedTurn | undefined => {
    if (scenarioPath === undefined || scenarioPath === "") {
      return undefined;
    } else {
      const list = turns();
      for (let index = 0; index < list.length; index += 1) {
        const turn = list[index];
        if (turn !== undefined && (turn.agent ?? "main") === me && (turn.on === undefined || turn.on === run) && (turn.session === undefined || session.includes(turn.session)) && claim(scenarioPath, index)) {
          return turn;
        } else {
          // another agent's turn, or played already
        }
      }
      return undefined;
    }
  };

  const modelsPath = process.env.HARNESS_TEST_MODELS;
  const extra = modelsPath !== undefined && modelsPath !== "" && existsSync(modelsPath) ? (JSON.parse(readFileSync(modelsPath, "utf8")) as string[]) : [];
  // a stand's model writes as fast as asked: at once by default, slowly for a test that watches a turn being written
  const tokensPerSecond = Number(process.env.HARNESS_TEST_TOKENS_PER_SECOND ?? "");
  // the models of each provider: the scenario's own, and those an id names another provider of
  const catalog = new Map<string, string[]>([[SCENARIO_PROVIDER, [SCENARIO_MODEL]]]);
  for (const entry of extra) {
    const slash = entry.indexOf("/");
    const [provider, id] = slash > 0 ? [entry.slice(0, slash), entry.slice(slash + 1)] : [SCENARIO_PROVIDER, entry];
    catalog.set(provider, [...(catalog.get(provider) ?? []), id]);
  }
  // the turns of every provider's models, in one order
  const respond = async (context: { messages: Message[] }) => {
    const me = role(context);
    if (requestsPath !== undefined && requestsPath !== "") {
      appendFileSync(requestsPath, `${JSON.stringify({ agent: me, context })}\n`);
    } else {
      // requests are not recorded
    }
    const turn = nextTurn(me, startedByEvent(context) ? "event" : "operator", userTexts(context));
    if (turn === undefined) {
      return fauxAssistantMessage("(no scripted turn)");
    } else {
      if (turn.until !== undefined && scenarioPath !== undefined) {
        await opened(gatePath(scenarioPath, turn.until));
      } else {
        // answers at once
      }
      // what the provider tells around its message: its response's headers, raw events of its stream
      told = { headers: turn.headers, events: turn.events };
      // its message's end held until its gate opens (the stream below)
      pausing = turn.pause !== undefined && scenarioPath !== undefined ? gatePath(scenarioPath, turn.pause) : undefined;
      mulling = turn.mulling !== undefined && scenarioPath !== undefined ? gatePath(scenarioPath, turn.mulling) : undefined;
      const firstCall = turn.toolCalls?.[0];
      writing =
        turn.writing !== undefined && scenarioPath !== undefined && firstCall !== undefined
          ? { gate: gatePath(scenarioPath, turn.writing), half: JSON.stringify(firstCall.args).length / 2, written: 0 }
          : undefined;
      const blocks: FauxContentBlock[] = [
        ...(turn.thinking !== undefined ? [fauxThinking(turn.thinking)] : []),
        ...(turn.text !== undefined ? [fauxText(turn.text)] : []),
        ...(turn.toolCalls ?? []).map((call) => fauxToolCall(call.name, call.args as Parameters<typeof fauxToolCall>[1])),
      ];
      if (turn.error !== undefined) {
        return fauxAssistantMessage(blocks, { stopReason: "error", errorMessage: turn.error });
      } else {
        return fauxAssistantMessage(blocks, { stopReason: (turn.toolCalls ?? []).length > 0 ? "toolUse" : "stop" });
      }
    }
  };
  // the faux provider's streams, a turn's end held while its `pause` gate is closed
  const held = (inner: AssistantMessageEventStream, model: Parameters<Provider["stream"]>[0], options: Parameters<Provider["stream"]>[2]): AssistantMessageEventStream => {
    const outer = createAssistantMessageEventStream();
    void (async () => {
      let first = true;
      // the message as far as it was written: what an abort during a held gate ends with, as a provider's stream does
      let written: AssistantMessage | undefined;
      const hold = async (gate: string): Promise<boolean> => {
        if (await openedUnlessAborted(gate, options?.signal)) {
          return true;
        } else {
          const aborted: AssistantMessage = { ...(written as AssistantMessage), stopReason: "aborted", errorMessage: "Request was aborted" };
          outer.push({ type: "error", reason: "aborted", error: aborted });
          outer.end(aborted);
          return false;
        }
      };
      for await (const event of inner) {
        written = "partial" in event ? event.partial : event.type === "done" ? event.message : written;
        if (first) {
          // the turn's response has been made (the faux provider made it as the stream began): what it tells, first
          first = false;
          const said = told;
          told = undefined;
          if (said?.headers !== undefined) {
            await options?.onResponse?.({ status: 200, headers: said.headers }, model);
          } else {
            // a response without headers of note
          }
          for (const data of said?.events ?? []) {
            await options?.onProviderStreamEvent?.(data, model);
          }
        } else {
          // told at its start
        }
        if ((event.type === "done" || event.type === "error") && pausing !== undefined) {
          const gate = pausing;
          pausing = undefined;
          if (!(await hold(gate))) {
            return; // aborted while held: ended as written
          } else {
            // the gate opened: it goes on
          }
        } else if (event.type === "thinking_delta" && mulling !== undefined) {
          const gate = mulling;
          mulling = undefined;
          if (!(await hold(gate))) {
            return; // aborted while held: ended as written
          } else {
            // the gate opened: it goes on
          }
        } else if (event.type === "toolcall_delta" && writing !== undefined) {
          if (writing.written >= writing.half) {
            // the first half written: the rest once the gate opens
            const gate = writing.gate;
            writing = undefined;
            if (!(await hold(gate))) {
              return; // aborted while held: ended as written
            } else {
              // the gate opened: it goes on
            }
          } else {
            writing.written += event.delta.length;
          }
        } else {
          // written as it comes
        }
        outer.push(event);
      }
      outer.end(await inner.result());
    })();
    return outer;
  };
  for (const [name, ids] of catalog) {
    const faux = fauxProvider({
      provider: name,
      models: ids.map((id) => (id === SCENARIO_MODEL && name === SCENARIO_PROVIDER ? { id } : { id, reasoning: true })),
      ...(Number.isFinite(tokensPerSecond) && tokensPerSecond > 0 ? { tokensPerSecond, tokenSize: { min: 1, max: 2 } } : {}),
    });
    faux.setResponses(Array.from({ length: 1000 }, () => respond));
    const provider: Provider = {
      ...faux.provider,
      getModels: () => faux.provider.getModels(),
      stream: (model, context, options) => held(faux.provider.stream(model, context, options), model, options),
      streamSimple: (model, context, options) => held(faux.provider.streamSimple(model, context, options), model, options),
    };
    pi.registerProvider(provider);
  }
}

/** The gate of the turn being written whose end is held (ScriptedTurn.pause). */
let pausing: string | undefined;
/** The gate of the turn whose thinking's first words are held (ScriptedTurn.mulling). */
let mulling: string | undefined;
/** What the turn being played tells around its message (ScriptedTurn.headers, .events). */
let told: { headers: Record<string, string> | undefined; events: unknown[] | undefined } | undefined;
/** The gate of the call whose arguments are being written (ScriptedTurn.writing): its half, and the characters written. */
let writing: { gate: string; half: number; written: number } | undefined;

/** Resolves once the test opened the gate (its file exists). */
async function opened(gate: string): Promise<void> {
  while (!existsSync(gate)) {
    await new Promise((resolve) => setTimeout(resolve, GATE_POLL_MS));
  }
}

/** Resolves once the test opened the gate (true), or the request was aborted meanwhile (false: esc, the agent's stop). */
async function openedUnlessAborted(gate: string, signal: AbortSignal | undefined): Promise<boolean> {
  while (!existsSync(gate) && signal?.aborted !== true) {
    await new Promise((resolve) => setTimeout(resolve, GATE_POLL_MS));
  }
  return existsSync(gate);
}
