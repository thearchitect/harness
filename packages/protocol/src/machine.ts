// A machine's identity: `<user>@<short host name>` — the OS user of the process, `@`, the host
// name up to its first dot (`.local` and any domain cut). Not configurable: what is kept under it (a
// lent server's name, a machine's own session) stays as long as the machine does. Pure: the hub
// reads the system's user and host (hub/machine.ts); clients take it from the hub's welcome.

/** The identity of the machine where `user` works on `host`. */
export function machineName(user: string, host: string): string {
  return `${user}@${host.split(".")[0] ?? host}`;
}

/** The name a server another machine lends has here: `<server>-on-<machine>`, in pi's letters. */
export function lentServerName(server: string, machine: string): string {
  return `${server}-on-${machine}`.replace(/[^A-Za-z0-9_-]/g, "-");
}
