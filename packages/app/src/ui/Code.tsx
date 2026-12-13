// Code as the TUI shows it: highlighted by highlight.js (the version pi's highlightCode runs through
// cli-highlight), its scopes in the theme's syntax colors as pi maps them; a language it does not
// know, or none, leaves the text in the code block's color (never guessed: a guess colors prose).

import hljs from "highlight.js";
import { Text } from "react-native";
import { useTheme, type Token } from "../theme/theme.tsx";
import { T } from "./primitives.tsx";

/** highlight.js's scopes in the theme's tokens, as pi's buildCliHighlightTheme maps them. */
const SCOPE: Record<string, Token> = {
  keyword: "syntaxKeyword",
  built_in: "syntaxType",
  literal: "syntaxNumber",
  number: "syntaxNumber",
  regexp: "syntaxString",
  string: "syntaxString",
  comment: "syntaxComment",
  doctag: "syntaxComment",
  meta: "muted",
  function: "syntaxFunction",
  title: "syntaxFunction",
  class: "syntaxType",
  type: "syntaxType",
  tag: "syntaxPunctuation",
  name: "syntaxKeyword",
  attr: "syntaxVariable",
  variable: "syntaxVariable",
  params: "syntaxVariable",
  operator: "syntaxOperator",
  punctuation: "syntaxPunctuation",
  addition: "toolDiffAdded",
  deletion: "toolDiffRemoved",
};

/** A piece of highlighted code: its text and the scopes it is in (outermost first). */
export type CodeSpan = { text: string; scopes: string[] };

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'", "&#39;": "'" };

/** The language highlight.js knows by a file's extension or a name (`ts`, `yaml`), else undefined. */
export function languageOf(nameOrPath: string | undefined): string | undefined {
  const name = nameOrPath?.includes(".") === true ? nameOrPath.split(".").pop() : nameOrPath;
  return name !== undefined && name !== "" && hljs.getLanguage(name.toLowerCase()) !== undefined ? name.toLowerCase() : undefined;
}

/** Code's spans with their scopes; one span of no scope when the language is not known. */
export function highlighted(code: string, language: string | undefined): CodeSpan[] {
  if (language === undefined) {
    return [{ text: code, scopes: [] }];
  } else {
    const html = hljs.highlight(code, { language, ignoreIllegals: true }).value;
    const spans: CodeSpan[] = [];
    const open: string[] = [];
    for (const part of html.split(/(<span class="[^"]*">|<\/span>)/)) {
      const opened = /^<span class="([^"]*)">$/.exec(part);
      if (opened !== null) {
        open.push((opened[1] ?? "").replace(/^hljs-/, "").split(/\s+/)[0] ?? "");
      } else if (part === "</span>") {
        open.pop();
      } else if (part !== "") {
        spans.push({ text: part.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (entity) => ENTITIES[entity] ?? entity), scopes: [...open] });
      } else {
        // between two tags
      }
    }
    return spans;
  }
}

/** Code in the chat zone's font, highlighted when its language is known. */
export function Code({ text, language }: { text: string; language: string | undefined }) {
  const theme = useTheme();
  return (
    <T zone="chat" color="mdCodeBlock" selectable>
      {highlighted(text, language).map((span, index) => {
        const scope = [...span.scopes].reverse().find((candidate) => SCOPE[candidate] !== undefined);
        return scope !== undefined ? (
          <Text key={index} style={{ color: theme.colors[SCOPE[scope] as Token] }}>
            {span.text}
          </Text>
        ) : (
          <Text key={index}>{span.text}</Text>
        );
      })}
    </T>
  );
}
