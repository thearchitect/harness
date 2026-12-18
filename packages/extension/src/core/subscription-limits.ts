// The limits of a subscription a session works on: Claude's (pi's `anthropic` with a Claude login)
// and ChatGPT's Codex (`openai-codex`), each a short and a long window, how much of each is used
// and when it resets. Nothing is asked for them: the provider tells them with every answer — Claude
// in its response's headers (anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}, -status, as
// Claude Code reads them), Codex in its response's headers over SSE (x-codex-{primary,secondary}-
// {used-percent,window-minutes,reset-at}) and in a `codex.rate_limits` event of its stream over a
// WebSocket (openai/codex codex-rs/codex-api/src/rate_limits.rs). An API key's answers tell none:
// then there is nothing to show. The status line under the field shows what the last answer told,
// until another model is chosen (its own answers tell its own; the model names the provider):
//
//   [47% 2h 30m] [38% 3d 4h]
//   [12% 4h 10m] [61% 2d 15m] !
//
// each window, short first: the share of it used, the time until it resets; then `!` when the
// provider warns that a limit is near and `limited` when one is reached. A window whose reset has passed is not shown
// until the next answer tells it again.

/** A window of a limit: the share used (0–100), its length, when it resets (epoch ms; undefined: not told). */
export type LimitWindow = { usedPercent: number; minutes: number | undefined; resetsAt: number | undefined };

/** What a provider told last: its windows, short first, and whether it warns or refuses. */
export type Limits = { windows: LimitWindow[]; state: "ok" | "near" | "limited" };

/** The subscriptions told apart, by pi's provider id. */
export type LimitedProvider = "anthropic" | "openai-codex";

function header(headers: Record<string, string>, name: string): string | undefined {
  const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return found?.[1];
}

function number(value: string | number | undefined | null): number | undefined {
  const parsed = typeof value === "number" ? value : value !== undefined && value !== null && value.trim() !== "" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Claude's windows from its response's headers; undefined when it told none (an API key, another provider). */
export function claudeLimits(headers: Record<string, string>): Limits | undefined {
  const windows = (
    [
      ["5h", 300],
      ["7d", 10080],
    ] as const
  ).flatMap(([name, minutes]): LimitWindow[] => {
    const used = number(header(headers, `anthropic-ratelimit-unified-${name}-utilization`));
    const reset = number(header(headers, `anthropic-ratelimit-unified-${name}-reset`));
    return used !== undefined ? [{ usedPercent: used * 100, minutes, resetsAt: reset !== undefined ? reset * 1000 : undefined }] : [];
  });
  const status = header(headers, "anthropic-ratelimit-unified-status");
  if (windows.length === 0) {
    return undefined;
  } else {
    return { windows, state: status === "rejected" ? "limited" : status === "allowed_warning" ? "near" : stateOf(windows) };
  }
}

/** Codex's windows from its response's headers over SSE; undefined when it told none. */
export function codexHeaderLimits(headers: Record<string, string>, now: number): Limits | undefined {
  const windows = (["primary", "secondary"] as const).flatMap((which): LimitWindow[] => {
    const used = number(header(headers, `x-codex-${which}-used-percent`));
    const minutes = number(header(headers, `x-codex-${which}-window-minutes`));
    const at = number(header(headers, `x-codex-${which}-reset-at`));
    const after = number(header(headers, `x-codex-${which}-reset-after-seconds`));
    const resetsAt = at !== undefined ? at * 1000 : after !== undefined ? now + after * 1000 : undefined;
    return used !== undefined ? [{ usedPercent: used, minutes, resetsAt }] : [];
  });
  return windows.length > 0 ? { windows, state: stateOf(windows) } : undefined;
}

type EventWindow = { used_percent?: unknown; window_minutes?: unknown; reset_at?: unknown } | null | undefined;

/** Codex's windows from a `codex.rate_limits` event of its stream (a WebSocket); undefined for any other event. */
export function codexEventLimits(data: unknown): Limits | undefined {
  const event = data as { type?: unknown; rate_limits?: { primary?: EventWindow; secondary?: EventWindow } | null } | null;
  if (event === null || typeof event !== "object" || event.type !== "codex.rate_limits") {
    return undefined;
  } else {
    const windows = [event.rate_limits?.primary, event.rate_limits?.secondary].flatMap((window): LimitWindow[] => {
      const used = number(window?.used_percent as number | undefined);
      const reset = number(window?.reset_at as number | undefined);
      return used !== undefined ? [{ usedPercent: used, minutes: number(window?.window_minutes as number | undefined), resetsAt: reset !== undefined ? reset * 1000 : undefined }] : [];
    });
    return windows.length > 0 ? { windows, state: stateOf(windows) } : undefined;
  }
}

function stateOf(windows: LimitWindow[]): Limits["state"] {
  return windows.some((window) => window.usedPercent >= 100) ? "limited" : "ok";
}

/** The time until a reset: 45m, 2h 30m, 3d 4h. */
function until(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) {
    return `${minutes}m`;
  } else if (minutes < 1440) {
    return `${Math.floor(minutes / 60)}h${minutes % 60 > 0 ? ` ${minutes % 60}m` : ""}`;
  } else {
    const hours = Math.floor((minutes % 1440) / 60);
    return `${Math.floor(minutes / 1440)}d${hours > 0 ? ` ${hours}h` : ""}`;
  }
}

/** The status line of the limits told at `now`; undefined when no window is left to show. */
export function limitsLine(limits: Limits, now: number): string | undefined {
  const shown = limits.windows.filter((window) => window.resetsAt === undefined || window.resetsAt > now);
  if (shown.length === 0) {
    return undefined;
  } else {
    const windows = shown.map((window) => `[${Math.round(window.usedPercent)}%${window.resetsAt !== undefined ? ` ${until(window.resetsAt - now)}` : ""}]`);
    const mark = limits.state === "limited" ? " limited" : limits.state === "near" ? " !" : "";
    return `${windows.join(" ")}${mark}`;
  }
}

/** The limits a response's headers tell, and whose they are (each family is its provider's alone). */
export function responseLimits(headers: Record<string, string>, now: number): { provider: LimitedProvider; limits: Limits } | undefined {
  const claude = claudeLimits(headers);
  const codex = codexHeaderLimits(headers, now);
  return claude !== undefined ? { provider: "anthropic", limits: claude } : codex !== undefined ? { provider: "openai-codex", limits: codex } : undefined;
}

/** What the last answer of this agent told; forgotten when another model is chosen. */
export class SubscriptionLimits {
  private told: { provider: LimitedProvider; limits: Limits } | undefined;

  /** An answer told its provider's limits. */
  tell(provider: LimitedProvider, limits: Limits): void {
    this.told = { provider, limits };
  }

  /** Another model chosen: until it answers, nothing is told of its limits. */
  forget(): void {
    this.told = undefined;
  }

  /** The status line at `now`; undefined: nothing to show. */
  line(now: number): string | undefined {
    return this.told !== undefined ? limitsLine(this.told.limits, now) : undefined;
  }
}
