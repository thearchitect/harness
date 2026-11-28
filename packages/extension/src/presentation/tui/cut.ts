// Text cut to a width ends in one `…` (pi-tui's default is `...`: two columns more of the text).

import { truncateToWidth } from "@earendil-works/pi-tui";

export function cut(text: string, width: number): string {
  return truncateToWidth(text, width, "…");
}
