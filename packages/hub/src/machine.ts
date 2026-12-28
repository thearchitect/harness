// This machine's identity (protocol/machine.ts), from the system: the process's user and host.

import { hostname, userInfo } from "node:os";
import { machineName } from "#protocol/machine.ts";

/** `<user>@<short host name>` of this process. */
export function machineIdentity(): string {
  return machineName(userInfo().username, hostname());
}
