// Text cut to a width (AGENTS.md, "Architecture, UI and UX"): what is cut ends in three dots, `...`;
// a name cut to fit in a row of the left lane or of the panel ends in one `…` (`cutName`).

import { truncateToWidth } from "@earendil-works/pi-tui";

export function cut(text: string, width: number): string {
  return truncateToWidth(text, width, "...");
}

/** A name cut to fit in a row of the left lane or of the panel: one `…`, the most of the name kept. */
export function cutName(text: string, width: number): string {
  return truncateToWidth(text, width, "…");
}
