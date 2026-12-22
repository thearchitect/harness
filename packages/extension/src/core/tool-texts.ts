// harness's own tools are declared without their texts and registered through registerOwnTool, which
// lays the instruction set's onto each (core/instruction-sets.ts): its description, its line in
// <tools>, its rules, its schemas' descriptions (core/schema-texts.ts), its codemode namespace's.
// Others' tools (pi's write and edit, pi-ask-user's ask_user) are registered as their packages word
// them.

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { activeInstructions, fillValues, type Instructions } from "./instruction-sets.ts";
import { withSchemaTexts } from "./schema-texts.ts";

/** An own tool as the code declares it: everything but its texts; its namespace by name only. */
export type OwnToolDefinition<TParams extends TSchema = TSchema, TDetails = unknown, TState = any> = Omit<
  ToolDefinition<TParams, TDetails, TState>,
  "description" | "promptSnippet" | "promptGuidelines" | "namespace"
> & { namespace?: { name: string } };

/** Values of the code its texts name ({{NAME}}). */
export type TextValues = Record<string, string | number>;

/** A tool definition with the set's texts laid on (whatever texts it came with are gone). */
export function withToolTexts<TParams extends TSchema, TDetails, TState>(
  definition: OwnToolDefinition<TParams, TDetails, TState>,
  set: Instructions,
  values: TextValues,
): ToolDefinition<TParams, TDetails, TState> {
  const where = `tools.${definition.name}`;
  const texts = set.tool(definition.name);
  const fill = (text: string, path: string): string => fillValues(text, values, `${where}.${path}`);
  const filled = (source: Record<string, string> | undefined, part: string): Record<string, string> =>
    Object.fromEntries(Object.entries(source ?? {}).map(([path, text]) => [path, fill(text, `${part}.${path}`)]));
  if (texts.description === undefined) {
    throw new Error(`harness: the instruction set ${set.name} has no description of the tool ${definition.name}`);
  } else {
    // a definition spread from pi's (bash) comes with pi's texts: the set's take their place
    const { description: _description, promptSnippet: _snippet, promptGuidelines: _guidelines, namespace, ...rest } = definition as OwnToolDefinition<TParams, TDetails, TState> &
      Partial<Pick<ToolDefinition, "description" | "promptSnippet" | "promptGuidelines">>;
    return {
      ...rest,
      description: fill(texts.description, "description"),
      ...(texts.snippet !== undefined ? { promptSnippet: fill(texts.snippet, "snippet") } : {}),
      ...(texts.guidelines !== undefined ? { promptGuidelines: texts.guidelines.map((rule, index) => fill(rule, `guidelines.${index}`)) } : {}),
      parameters: withSchemaTexts(definition.parameters, set.schemaSource(filled(texts.parameters, "parameters")), `${where}.parameters`),
      ...(rest.outputSchema !== undefined ? { outputSchema: withSchemaTexts(rest.outputSchema, set.schemaSource(filled(texts.output, "output")), `${where}.output`) } : {}),
      ...(namespace !== undefined ? { namespace: { name: namespace.name, ...set.namespace(namespace.name) } } : {}),
    };
  }
}

/** Registers one of harness's own tools with the active instruction set's texts. */
export function registerOwnTool<TParams extends TSchema, TDetails = unknown, TState = any>(
  pi: ExtensionAPI,
  definition: OwnToolDefinition<TParams, TDetails, TState>,
  values: TextValues = {},
): void {
  pi.registerTool(withToolTexts(definition, activeInstructions(), values));
}
