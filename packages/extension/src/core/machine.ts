// The hub's machine as its agents and its children know it.

import { hostname, userInfo } from "node:os";
import { machineName } from "#protocol/machine.ts";

/**
 * The hub's machine (`user@host`): the hub tells its children (HARNESS_MACHINE); outside a hub, this
 * process's own, by the same rule.
 */
export function hubMachine(env: NodeJS.ProcessEnv = process.env): string {
  const told = env.HARNESS_MACHINE;
  return told !== undefined && told !== "" ? told : machineName(userInfo().username, hostname());
}
