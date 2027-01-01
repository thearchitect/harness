// Which operator's prompt a message of the session is: a harness_prompt is taken when its message
// enters the context (its user message_end), or at once when it was handled without one (a command).
// pi tells no request with its messages, so each is known by pi's own rule: a prompt that starts a
// run is bound to that run (pi tells its preflight before the run's agent_start: the next run to
// start is its own) and taken with that run's first user message — or at that run's end when it had
// none, since nothing later can take it; a prompt queued into a run goes in as the text pi queued
// (pi's steering queue, matched by text as pi removes it from its queue). The agent that gave a
// subagent its work learns from the record that the work reached it (harness_taken).

/** A prompt's preflight, as pi tells it: handled without a message, a run started with it, queued into the run going on. */
export type PromptDisposition = "handled" | "started" | "queued";

export class TakenPrompts {
  private readonly tell: (request: string) => void;
  /** A prompt that starts a run, its run not begun yet. */
  private starting: string | undefined;
  /** The prompt of the run going on, its message not in the context yet. */
  private running: string | undefined;
  /** Prompts queued into a run, by the text pi queued. */
  private readonly queued: { request: string; text: string | undefined }[] = [];

  constructor(tell: (request: string) => void) {
    this.tell = tell;
  }

  /** A prompt's preflight: `queued`, the text pi queued (its last steering message). */
  accepted(request: string, disposition: PromptDisposition, queued: string | undefined): void {
    switch (disposition) {
      case "handled":
        this.tell(request);
        break;
      case "started":
        this.starting = request;
        break;
      case "queued":
        this.queued.push({ request, text: queued });
        break;
      default:
        throw new Error(`unknown prompt disposition: ${String(disposition satisfies never)}`);
    }
  }

  /** A run begins (agent_start): the prompt that started it, if one did, is its. */
  runStarted(): void {
    this.running = this.starting;
    this.starting = undefined;
  }

  /** A user message entered the context: the queued prompt of its text, else the run's own prompt, is taken. */
  message(text: string): void {
    const index = this.queued.findIndex((prompt) => prompt.text === text);
    const queued = this.queued[index];
    if (queued !== undefined) {
      this.queued.splice(index, 1);
      this.tell(queued.request);
    } else if (this.running !== undefined) {
      const request = this.running;
      this.running = undefined;
      this.tell(request);
    } else {
      // no operator's prompt: an event's message, another session's, an extension's
    }
  }

  /** The run ended (agent_settled): a prompt that started it and never entered its context is told taken now, nothing later takes it. */
  runSettled(): void {
    if (this.running !== undefined) {
      const request = this.running;
      this.running = undefined;
      this.tell(request);
    } else {
      // its prompt taken, or a run no prompt started
    }
  }
}
