// The limits of a subscription, as its provider told them (extension/core/subscription-limits.ts reads
// them from its answers): what an agent tells its hub (harness_limits_told) and the hub tells every
// agent (harness_limits), for the hub's agents share their login to each subscription.

/** A window of a limit: the share used (0–100), its length, when it resets (epoch ms; undefined: not told). */
export type LimitWindow = { usedPercent: number; minutes: number | undefined; resetsAt: number | undefined };

/** What a provider told last: its windows, short first, and whether it warns or refuses. */
export type Limits = { windows: LimitWindow[]; state: "ok" | "near" | "limited" };

/** The subscriptions told apart, by pi's provider id. */
export type LimitedProvider = "anthropic" | "openai-codex";

/** A provider's limits and when its answer told them (epoch ms). */
export type ToldLimits = { limits: Limits; at: number };

/** The latest limits of each subscription known, by provider. */
export type ProviderLimits = Partial<Record<LimitedProvider, ToldLimits>>;

/** Whether `told` replaces `known`: it is not older (the same `at` rule on the hub and in an agent). */
export function newerLimits(told: ToldLimits, known: ToldLimits | undefined): boolean {
  return known === undefined || told.at >= known.at;
}
