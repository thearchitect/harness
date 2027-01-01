// A tool's answer held to its rule (AGENTS.md, Architecture, UI and UX): the structured value is its
// declared output schema's, and the text the model reads is that value as block YAML — no flow
// collection anywhere, nothing in it but the value's fields (an empty list or mapping left out,
// bash's exact streams beside it).

import assert from "node:assert/strict";
import { Value } from "typebox/value";
import type { TSchema } from "typebox";
import YAML from "yaml";

type Answer = { content: { type: string; text?: string }[]; structuredContent?: unknown };

/** The value without its empty lists and mappings, as the model's YAML leaves them out. */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(withoutEmpty).filter((item) => item !== undefined);
    return items.length > 0 ? items : undefined;
  } else if (typeof value === "object" && value !== null) {
    const fields = Object.entries(value)
      .map(([key, inner]): [string, unknown] => [key, withoutEmpty(inner)])
      .filter(([, inner]) => inner !== undefined);
    return fields.length > 0 ? Object.fromEntries(fields) : undefined;
  } else {
    return value;
  }
}

/** Whether a YAML document holds a flow collection (`{…}`, `[…]`) at any depth. */
function flowCollections(text: string): string[] {
  const found: string[] = [];
  YAML.visit(YAML.parseDocument(text), {
    Map(_key, node) {
      if (node.flow === true) {
        found.push(String(node));
      } else {
        // block mapping
      }
    },
    Seq(_key, node) {
      if (node.flow === true) {
        found.push(String(node));
      } else {
        // block list
      }
    },
  });
  return found;
}

/**
 * The answer's structured value matches `schema`, and its text is that value as block YAML:
 * `besides`, the fields scripts get beside what the model reads (bash's `stdout`, `stderr`).
 */
export function assertAnswer(answer: Answer, schema: TSchema, options: { besides?: readonly string[] } = {}): void {
  const value = answer.structuredContent;
  const text = answer.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("\n");
  assert.ok(Value.Check(schema, value), `the answer's value matches its schema: ${JSON.stringify([...Value.Errors(schema, value)].slice(0, 3))}`);
  assert.deepEqual(flowCollections(text), [], `no flow collection in the answer:\n${text}`);
  const read = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => !(options.besides ?? []).includes(key)));
  assert.deepEqual(YAML.parse(text), withoutEmpty(read), "the answer's text is its value as YAML");
}
