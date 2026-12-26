// The limits of a subscription a session works on: Claude's (pi's `anthropic` with a Claude login)
// and ChatGPT's Codex (`openai-codex`), each a short and a long window, how much of each is used
// and when it resets. Nothing is asked for them: the provider tells them with every answer — Claude
// in its response's headers (anthropic-ratelimit-unified-{5h,7d}-{utilization,reset}, -status, as
// Claude Code reads them), Codex in its response's headers over SSE (x-codex-{primary,secondary}-
// {used-percent,window-minutes,reset-at}) and in a `codex.rate_limits` event of its stream over a
// WebSocket (openai/codex codex-rs/codex-api/src/rate_limits.rs). An API key's answers tell none:
// then there is nothing to show. A subscription's login is shared by all of a hub's agents, so its
// limits are too: what an answer tells is shown at once and told to the hub (harness_limits_told),
// which keeps the latest of each provider in memory and tells every agent (harness_limits); the
// later answer wins. The status line under the field shows the limits of the session's model's
// provider as soon as any session of the hub learned them (pi's `anthropic` and `openai-codex`;
// `claude-code/…` models tell their own, which are not shared):
//
//   [47% 2h 30m] [38% 3d 4h]
//   [12% 4h 10m] [61% 2d 15m] !
//
// each window, short first: the share of it used, the time until it resets; then `!` when the
// provider warns that a limit is near and `limited` when one is reached. A window whose reset has passed is not shown
// until the next answer tells it again.

import { newerLimits, type LimitedProvider, type Limits, type LimitWindow, type ProviderLimits, type ToldLimits } from "#protocol/limits.ts";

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

/** Whether a model's provider is a subscription whose limits are told (`claude-code` is not: its limits are its own). */
function isLimitedProvider(provider: string | undefined): provider is LimitedProvider {
  return provider === "anthropic" || provider === "openai-codex";
}

/** The latest limits of each subscription this agent knows: told by its own answers and by its hub (any agent's). */
export class SubscriptionLimits {
  private known: ProviderLimits = {};

  /** An answer told its provider's limits at `at` (epoch ms); false: older than the known ones, not taken. */
  tell(provider: LimitedProvider, limits: Limits, at: number): boolean {
    const told: ToldLimits = { limits, at };
    if (newerLimits(told, this.known[provider])) {
      this.known = { ...this.known, [provider]: told };
      return true;
    } else {
      return false;
    }
  }

  /** The hub's limits (harness_limits) replace the known ones, but for those older than what this agent knows. */
  take(providers: ProviderLimits): void {
    for (const provider of ["anthropic", "openai-codex"] as const) {
      const told = providers[provider];
      if (told !== undefined) {
        this.tell(provider, told.limits, told.at);
      } else {
        // the hub knows nothing of it: what this agent knows stays
      }
    }
  }

  /** The status line of the model's provider at `now`; undefined: nothing to show. */
  line(provider: string | undefined, now: number): string | undefined {
    if (!isLimitedProvider(provider)) {
      return undefined;
    } else {
      const told = this.known[provider];
      return told !== undefined ? limitsLine(told.limits, now) : undefined;
    }
  }
}
