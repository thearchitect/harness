// How a task's facts read on its rows, the same in every client: a command's timeout.

/** A command's timeout as its row shows it: `≤ 90s`, `≤ 10m`, `≤ 1h30m`; none: until stopped. */
export function timeoutLabel(seconds: number | null | undefined): string | undefined {
  if (seconds === null) {
    return "until stopped";
  } else if (seconds === undefined) {
    return undefined; // a call of an earlier version: no timeout said
  } else if (seconds < 120) {
    return `≤ ${seconds}s`;
  } else if (seconds < 3600) {
    return `≤ ${Math.round(seconds / 60)}m`;
  } else {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.round((seconds % 3600) / 60);
    return `≤ ${hours}h${minutes > 0 ? `${minutes}m` : ""}`;
  }
}
