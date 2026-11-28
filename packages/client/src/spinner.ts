// The spinner of a run going on, as pi-tui's Loader turns it: its frames and their pace. The frame
// comes from the clock, so every client turns it alike.

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/** A frame lasts this long. */
export const SPINNER_MS = 80;

export function spinnerFrame(now: number): string {
  return SPINNER_FRAMES[Math.floor(now / SPINNER_MS) % SPINNER_FRAMES.length] ?? SPINNER_FRAMES[0];
}

/** How long a tool ran, as pi writes it: `4.2s`, `1m 8s`, `1h 2m 3s`. */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  } else {
    const total = Math.floor(seconds);
    const minutes = Math.floor(total / 60);
    return minutes < 60 ? `${minutes}m ${total % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ${total % 60}s`;
  }
}
