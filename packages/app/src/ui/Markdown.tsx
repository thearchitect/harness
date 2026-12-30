// Markdown in the chat zone, read by `marked` — the parser pi-tui draws the TUI's Markdown with —
// so both clients see the same blocks: headings, paragraphs, nested lists (task boxes too), quotes,
// code blocks (with a copy button), rules and tables; inline code, bold, italic, struck text and
// links, colored by pi's md* tokens. A table is a grid of cells in the zone's characters, its columns
// aligned as the Markdown says, scrolled sideways when it is wider than the zone. In an answer, a
// Mermaid block is drawn as a diagram (Diagram.tsx) by the tables of docs/operations/diagrams.md.

import { useContext, useEffect, useReducer, type ReactNode } from "react";
import * as Clipboard from "expo-clipboard";
import { Lexer, type Token, type Tokens } from "marked";
import { Linking, ScrollView, Text, View } from "react-native";
import { mermaidAsks, mermaidShows } from "#client/diagrams/block.ts";
import { fontOf, useTheme } from "../theme/theme.tsx";
import { diagramColors, DiagramsContext, DiagramView } from "./Diagram.tsx";
import { Button, T } from "./primitives.tsx";

type OnLink = ((href: string) => void) | undefined;

/**
 * Where a Markdown's blocks are, for its Mermaid blocks: `key` names the place (an answer's row and
 * its content block, then each block's index down the tree: the same while the source grows);
 * `live` while the answer is being written. None: Mermaid blocks are code.
 */
export type Placed = { key: string; live: boolean };

function placedAt(placed: Placed | undefined, ...indexes: number[]): Placed | undefined {
  return placed !== undefined ? { key: [placed.key, ...indexes].join("/"), live: placed.live } : undefined;
}

/** The blocks of a Markdown source, as marked reads it (GitHub's flavor, as pi-tui's). */
export function tokensOf(source: string): Token[] {
  return Lexer.lex(source, { gfm: true });
}

/** A table's column widths in characters: its longest cell's text, at most `MAX_COLUMN`. */
const MAX_COLUMN = 48;

export function columnWidths(table: Tokens.Table): number[] {
  return table.header.map((cell, column) => Math.min(MAX_COLUMN, Math.max(3, plain(cell.text).length, ...table.rows.map((row) => plain(row[column]?.text ?? "").length))));
}

/** A cell's text as it shows: the markup's own characters gone. */
function plain(text: string): string {
  return text.replace(/\*\*|__|~~|`|\[([^\]]*)\]\([^)]*\)/g, (match, label: string | undefined) => label ?? (match.startsWith("[") ? "" : ""));
}

/** Inline tokens: text, code, bold, italic, struck, links (opened on this device unless `onLink` takes them). */
function Inline({ tokens, onLink }: { tokens: Token[] | undefined; onLink: OnLink }) {
  const theme = useTheme();
  return (
    <>
      {(tokens ?? []).map((token, index) => {
        switch (token.type) {
          case "text":
            return "tokens" in token && token.tokens !== undefined ? <Inline key={index} tokens={token.tokens} onLink={onLink} /> : <Text key={index}>{(token as Tokens.Text).text}</Text>;
          case "escape":
            return <Text key={index}>{(token as Tokens.Escape).text}</Text>;
          case "codespan":
            return (
              <Text key={index} style={{ color: theme.colors.mdCode }}>
                {(token as Tokens.Codespan).text}
              </Text>
            );
          case "strong":
            return (
              <Text key={index} style={{ fontWeight: "bold" }}>
                <Inline tokens={(token as Tokens.Strong).tokens} onLink={onLink} />
              </Text>
            );
          case "em":
            return (
              <Text key={index} style={{ fontStyle: "italic" }}>
                <Inline tokens={(token as Tokens.Em).tokens} onLink={onLink} />
              </Text>
            );
          case "del":
            return (
              <Text key={index} style={{ textDecorationLine: "line-through" }}>
                <Inline tokens={(token as Tokens.Del).tokens} onLink={onLink} />
              </Text>
            );
          case "link": {
            const link = token as Tokens.Link;
            return (
              <Text key={index} accessibilityRole="link" style={{ color: theme.colors.mdLink, textDecorationLine: "underline" }} onPress={() => (onLink !== undefined ? onLink(link.href) : void Linking.openURL(link.href))}>
                <Inline tokens={link.tokens} onLink={onLink} />
              </Text>
            );
          }
          case "image": {
            const image = token as Tokens.Image;
            return (
              <Text key={index} accessibilityRole="link" style={{ color: theme.colors.mdLink }} onPress={() => (onLink !== undefined ? onLink(image.href) : void Linking.openURL(image.href))}>
                {`[${image.text !== "" ? image.text : "image"}]`}
              </Text>
            );
          }
          case "br":
            return <Text key={index}>{"\n"}</Text>;
          case "html":
            return <Text key={index}>{(token as Tokens.HTML).text}</Text>;
          default:
            // a kind marked adds later: its source as it is
            return <Text key={index}>{token.raw}</Text>;
        }
      })}
    </>
  );
}

/** A code block: its language and Copy, its code (unless `code` is false), then what goes `below` in the same frame. */
export function CodeBlock({ text, lang, code = true, below }: { text: string; lang?: string; code?: boolean; below?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ borderWidth: 1, borderColor: theme.colors.mdCodeBlockBorder, borderRadius: 2, backgroundColor: theme.colors.cardBg }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 6 }}>
        <T zone="chat" color="dim">
          {lang ?? ""}
        </T>
        <Button label="Copy" onPress={() => void Clipboard.setStringAsync(text)} />
      </View>
      {code ? (
        <T zone="chat" color="mdCodeBlock" selectable style={{ paddingHorizontal: 6, paddingBottom: 4 }}>
          {text}
        </T>
      ) : null}
      {below}
    </View>
  );
}

/**
 * A Mermaid block of an answer: what is ready drawn (the Worker's answer for its source, else its
 * last drawing, else its code), by `ui.mermaid` and `ui.mermaid.source`; a failure's line under the
 * code once the answer ended. Without a Worker, its code.
 */
function MermaidBlock({ text, placed }: { text: string; placed: Placed }) {
  const theme = useTheme();
  const { mode, source, drawer } = useContext(DiagramsContext);
  const [, changed] = useReducer((count: number) => count + 1, 0);
  const colors = diagramColors(theme);
  const key = JSON.stringify([text, placed.live, colors]);
  const asks = drawer.available && mermaidAsks(mode, placed.live);
  // held while drawn: its answers draw it again; let go, its request goes too
  useEffect(() => drawer.hold(placed.key, changed), [drawer, placed.key]);
  useEffect(() => {
    if (asks) {
      drawer.draw({ block: placed.key, key, src: text, live: placed.live, colors });
    } else {
      // nothing it shows would use a drawing
    }
  }, [drawer, asks, placed.key, key]);
  if (!drawer.available) {
    return <CodeBlock text={text} lang="mermaid" />;
  } else {
    const answer = drawer.answer(placed.key);
    const shows = mermaidShows({ mode, source, live: placed.live, answer: answer?.key === key ? answer.result : undefined, last: drawer.last(placed.key) });
    return (
      <CodeBlock
        text={text}
        lang="mermaid"
        code={shows.code}
        below={
          <>
            {shows.diagram !== undefined ? <DiagramView drawing={shows.diagram} /> : null}
            {shows.error !== undefined ? (
              <T zone="chat" color="muted" selectable style={{ paddingHorizontal: 6, paddingBottom: 4 }}>
                {shows.error}
              </T>
            ) : null}
          </>
        }
      />
    );
  }
}

function List({ list, onLink, color, placed }: { list: Tokens.List; onLink: OnLink; color: string; placed: Placed | undefined }) {
  const theme = useTheme();
  const start = typeof list.start === "number" ? list.start : 1;
  return (
    <View style={{ gap: 2 }}>
      {list.items.map((item, index) => {
        // a task's box after its bullet, as the TUI shows it
        const bullet = list.ordered ? `${start + index}.` : "-";
        const marker = item.task ? `${bullet} ${item.checked === true ? "[x]" : "[ ]"}` : bullet;
        return (
          <View key={index} style={{ flexDirection: "row" }}>
            <T zone="chat" style={{ color: theme.colors.mdListBullet, width: `${marker.length + 1}ch` as never, flexShrink: 0 }}>
              {marker}
            </T>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Blocks tokens={item.tokens.filter((token) => token.type !== "checkbox")} onLink={onLink} color={color} placed={placedAt(placed, index)} />
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Table({ table, onLink }: { table: Tokens.Table; onLink: OnLink }) {
  const theme = useTheme();
  const widths = columnWidths(table);
  const cell = (content: Tokens.TableCell, column: number, header: boolean) => (
    <Text
      key={column}
      selectable
      style={[
        fontOf(theme.chat),
        {
          color: header ? theme.colors.mdHeading : theme.colors.text,
          fontWeight: header ? "bold" : "normal",
          // the column's characters, a character's padding on each side, the 1px rule on its left
          width: `calc(${(widths[column] ?? 3) + 2}ch + ${column > 0 ? 1 : 0}px)` as never,
          flexShrink: 0,
          paddingHorizontal: "1ch" as never,
          textAlign: table.align[column] ?? "left",
          borderLeftWidth: column > 0 ? 1 : 0,
          borderColor: theme.colors.borderMuted,
        },
      ]}
    >
      <Inline tokens={content.tokens} onLink={onLink} />
    </Text>
  );
  return (
    <ScrollView horizontal accessibilityRole="table" accessibilityLabel="table">
      <View style={{ borderWidth: 1, borderColor: theme.colors.borderMuted, borderRadius: 2 }}>
        <View accessibilityRole="row" style={{ flexDirection: "row", borderBottomWidth: 1, borderColor: theme.colors.borderMuted }}>
          {table.header.map((content, column) => cell(content, column, true))}
        </View>
        {table.rows.map((row, index) => (
          <View key={index} accessibilityRole="row" style={{ flexDirection: "row" }}>
            {row.map((content, column) => cell(content, column, false))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

/** Block tokens, each as its kind draws; their text in `color` (a quote's), else the theme's text. */
function Blocks({ tokens, onLink, color, placed }: { tokens: Token[]; onLink: OnLink; color?: string; placed: Placed | undefined }) {
  const theme = useTheme();
  const textColor = color ?? theme.colors.text;
  return (
    <>
      {tokens.map((token, index) => {
        switch (token.type) {
          case "space":
            return null;
          case "code": {
            const code = token as Tokens.Code;
            const at = placedAt(placed, index);
            // the info string's first word names the language
            return code.lang?.split(/\s/)[0] === "mermaid" && at !== undefined ? <MermaidBlock key={index} text={code.text} placed={at} /> : <CodeBlock key={index} text={code.text} lang={code.lang ?? ""} />;
          }
          case "heading":
            return (
              <T key={index} zone="chat" color="mdHeading" bold selectable>
                <Inline tokens={(token as Tokens.Heading).tokens} onLink={onLink} />
              </T>
            );
          case "paragraph":
            return (
              <Text key={index} selectable style={[fontOf(theme.chat), { color: textColor }]}>
                <Inline tokens={(token as Tokens.Paragraph).tokens} onLink={onLink} />
              </Text>
            );
          case "text": {
            // a list item's own text (a tight list): inline
            const text = token as Tokens.Text;
            return (
              <Text key={index} selectable style={[fontOf(theme.chat), { color: textColor }]}>
                {text.tokens !== undefined ? <Inline tokens={text.tokens} onLink={onLink} /> : text.text}
              </Text>
            );
          }
          case "list":
            return <List key={index} list={token as Tokens.List} onLink={onLink} color={textColor} placed={placedAt(placed, index)} />;
          case "blockquote":
            return (
              <View key={index} style={{ borderLeftWidth: 2, borderLeftColor: theme.colors.mdQuoteBorder, paddingLeft: 6, gap: 4 }}>
                <Blocks tokens={(token as Tokens.Blockquote).tokens} onLink={onLink} color={theme.colors.mdQuote} placed={placedAt(placed, index)} />
              </View>
            );
          case "hr":
            return <View key={index} style={{ height: 1, backgroundColor: theme.colors.mdHr }} />;
          case "table":
            return <Table key={index} table={token as Tokens.Table} onLink={onLink} />;
          case "html":
            return (
              <T key={index} zone="chat" color="muted" selectable>
                {(token as Tokens.HTML).text}
              </T>
            );
          default:
            // a kind marked adds later: its source as it is
            return (
              <T key={index} zone="chat" selectable>
                {token.raw}
              </T>
            );
        }
      })}
    </>
  );
}

export function Markdown({ source, onLink, placed }: { source: string; onLink?: (href: string) => void; placed?: Placed }) {
  return (
    <View style={{ gap: 4 }}>
      <Blocks tokens={tokensOf(source)} onLink={onLink} placed={placed} />
    </View>
  );
}
