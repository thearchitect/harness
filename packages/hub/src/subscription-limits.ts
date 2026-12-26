// The latest limits of the hub's subscriptions, by provider: a login to a subscription is shared by
// all of the hub's agents, so what one agent's answer told (harness_limits_told) is every agent's
// (harness_limits, whole, at an agent's start and at every change). Kept in memory only: a hub
// that starts again knows nothing until the next answer tells it; another hub's are its own.

import { newerLimits, type LimitedProvider, type Limits, type ProviderLimits } from "#protocol/limits.ts";

export class SubscriptionLimitsStore {
  private known: ProviderLimits = {};
  private readonly changed: (providers: ProviderLimits) => void;

  /** `changed`: the whole map after each change, for every agent. */
  constructor(changed: (providers: ProviderLimits) => void) {
    this.changed = changed;
  }

  /** Every provider's latest limits: what a new agent is told. */
  current(): ProviderLimits {
    return this.known;
  }

  /** An agent's answer told a provider's limits at `at`: taken unless older than the known ones; false: not taken. */
  tell(provider: LimitedProvider, limits: Limits, at: number): boolean {
    const told = { limits, at };
    if (newerLimits(told, this.known[provider])) {
      this.known = { ...this.known, [provider]: told };
      this.changed(this.known);
      return true;
    } else {
      return false;
    }
  }
}
