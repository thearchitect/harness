// Mermaid diagrams in the chat zone (docs/operations/diagrams.md): the settings and the drawer the window gives every
// answer's Markdown, the theme's colours the diagrams are drawn in, and a drawing as graphics —
// react-native-svg over the SVG the Worker made, shrunk to the zone's width, never enlarged.

import { createContext, useMemo, useState } from "react";
import { View } from "react-native";
import { parse, SvgAst } from "react-native-svg";
import type { MermaidMode } from "#client/diagrams/block.ts";
import type { DiagramSvg } from "#client/diagrams/mermaid.ts";
import { cleanSvgTree } from "#client/diagrams/svg-ast.ts";
import { NO_DIAGRAMS, type DiagramDrawer, type DiagramRequest } from "../diagrams-channel.ts";
import type { Theme } from "../theme/theme.tsx";

/** `ui.mermaid`, `ui.mermaid.source` of this client's settings, and its drawer. */
export type Diagrams = { mode: MermaidMode; source: boolean; drawer: DiagramDrawer };

export const DiagramsContext = createContext<Diagrams>({ mode: "streaming", source: false, drawer: NO_DIAGRAMS });

/**
 * The theme's colours of a diagram: drawn on the code block's card; borders and connectors as the
 * TUI colours their text (`borderMuted`, `accent`); nodes filled with the page's colour.
 */
export function diagramColors(theme: Theme): DiagramRequest["colors"] {
  const colors = theme.colors;
  return { background: colors.cardBg, text: colors.text, border: colors.borderMuted, fill: colors.pageBg, line: colors.accent, accent: colors.accent };
}

/** A drawing: its own width at most, the room it has at least; its height by its proportions. */
export function DiagramView({ drawing }: { drawing: DiagramSvg }) {
  const [room, setRoom] = useState(0);
  // the parser's tree cleaned before it becomes elements: entities decoded, describing attributes gone
  const ast = useMemo(() => parse(drawing.svg, cleanSvgTree), [drawing.svg]);
  const width = Math.min(drawing.width, room);
  const height = drawing.width > 0 ? (width * drawing.height) / drawing.width : 0;
  return (
    <View style={{ paddingHorizontal: 6, paddingBottom: 4 }}>
      <View accessibilityRole="image" accessibilityLabel="diagram" onLayout={(event) => setRoom(event.nativeEvent.layout.width)}>
        {room > 0 ? <SvgAst ast={ast} override={{ width, height }} /> : <View style={{ height: 1 }} />}
      </View>
    </View>
  );
}
