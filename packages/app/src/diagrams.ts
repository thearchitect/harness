// The phone app's Mermaid diagrams: none yet — React Native has no Worker, and mermaid stays off the
// app's thread; every block shows its code. The web's are diagrams.web.ts.

import { NO_DIAGRAMS, type DiagramDrawer } from "./diagrams-channel.ts";

export function diagramDrawer(): DiagramDrawer {
  return NO_DIAGRAMS;
}
