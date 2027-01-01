/**
 * The facade's tools for the model, and their registration with pi.
 *
 * Read-only tools are callable from codemode (namespace `lsp`), where the
 * model batches them over many symbols; lsp_refactor, the one tool that
 * changes files, is called by the model directly and passes the harness
 * change review once per list of operations.
 */

import { withFileMutationQueue, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import { Type, type Static, type TSchema } from "typebox";
import { unifiedDiff, type ChangeSet, type LockPaths } from "./edits.ts";
import { Facade, type HierarchyEntry, type Place, type SymbolEntry } from "./facade.ts";
import { severityName } from "./protocol.ts";
import {
  describeOperation,
  operationKind,
  parseOperation,
  readPlan,
  runRefactor,
  writePlan,
  type Operation,
  type OperationKind,
  type RefactorOutcome,
} from "./refactor.ts";

import type { Authorize } from "../../core/authorize.ts";
import { named } from "../../core/schema-texts.ts";
import { registerOwnTool } from "../../core/tool-texts.ts";
import { toYaml, yamlOr } from "../../core/yaml.ts";

export type { Authorize, ChangeAuthorization, ChangeRequest } from "../../core/authorize.ts";
/** Whether a path is scratch space: the session workspace or the temp directory (core/authorize.ts). */
export type IsScratch = (ctx: ExtensionContext, path: string) => Promise<boolean>;

const MAX_PLACES = 500;
const MAX_DIFF_LINES = 600;
/** The languages as the model names them, and their profiles' ids. */
const LANGUAGES = { typescript: "ts", go: "go", rust: "rust" } as const;

/** A profile's language as the model names it. */
function languageName(id: string): string {
  return Object.entries(LANGUAGES).find(([, profile]) => profile === id)?.[0] ?? id;
}

/** The codemode namespace of the read-only tools: its texts are the instruction set's (`namespaces.lsp`). */
const NAMESPACE = { name: "lsp" };

/** A symbol's address, in every tool that takes one: its texts are the set's `schemas.symbol_*`. */
const symbolRefShape = {
  file: named("symbol_file", Type.String()),
  line: named("symbol_line", Type.Integer({ minimum: 1 })),
  name: named("symbol_name", Type.String()),
  occurrence: named("symbol_occurrence", Type.Optional(Type.Integer({ minimum: 1 }))),
};

const operationSchema = Type.Union([
  Type.Object({ rename: Type.Object({ ...symbolRefShape, new_name: Type.String() }) }, { additionalProperties: false }),
  Type.Object({ move: Type.Object({ from: Type.String(), to: Type.String() }) }, { additionalProperties: false }),
  Type.Object(
    {
      code_action: Type.Object({
        file: Type.String(),
        title: Type.String(),
        first_line: Type.Optional(Type.Integer({ minimum: 1 })),
        last_line: Type.Optional(Type.Integer({ minimum: 1 })),
      }),
    },
    { additionalProperties: false },
  ),
  Type.Object({ edit: Type.Object({ file: Type.String(), old_text: Type.String(), new_text: Type.String() }) }, { additionalProperties: false }),
]);

const COUNT = Type.Integer({ minimum: 0 });
const placeSchema = Type.Object({ path: Type.String(), line: Type.Integer(), column: Type.Integer(), text: Type.String() });
const placesOutput = Type.Object({ place_count: COUNT, file_count: COUNT, returned_place_count: COUNT, places: Type.Array(placeSchema) });
const symbolsOutput = Type.Object({
  symbols: Type.Array(Type.Object({ name: Type.String(), kind: Type.String(), detail: Type.Optional(Type.String()), depth: Type.Integer(), place: placeSchema })),
});
const hierarchyOutput = Type.Object({
  entries: Type.Array(Type.Object({ name: Type.String(), kind: Type.String(), detail: Type.Optional(Type.String()), place: placeSchema, call_sites: Type.Array(placeSchema) })),
});
const diagnosticsOutput = Type.Object({
  files: Type.Array(
    Type.Object({
      path: Type.String(),
      all_diagnostics_received: Type.Boolean(),
      diagnostics: Type.Array(Type.Object({ severity: Type.String(), message: Type.String(), source: Type.Optional(Type.String()), code: Type.Optional(Type.String()), place: placeSchema })),
    }),
  ),
});
const actionsOutput = Type.Object({
  actions: Type.Array(Type.Object({ title: Type.String(), kind: Type.Optional(Type.String()), preferred: Type.Boolean(), disabled_reason: Type.Optional(Type.String()) })),
});
const workspaceOutput = Type.Object({
  root: Type.String(),
  languages: Type.Array(Type.Object({ language: Type.String(), coverage: Type.String(), error: Type.Optional(Type.String()) })),
});
const refactorOutput = Type.Object({
  operation_count: COUNT,
  applied_operation_count: COUNT,
  failed_operation: Type.Optional(Type.Object({ number: Type.Integer({ minimum: 1 }), operation: Type.String(), reason: Type.String() })),
  plan_path: Type.Optional(Type.String()),
  remaining_operations: Type.Optional(Type.Array(Type.Unknown())),
  manual_steps: Type.Optional(Type.Array(Type.String())),
  changed_files: Type.Optional(Type.Array(Type.String())),
  diff: Type.Optional(Type.String()),
});

/** Nested pi file mutation locks over every path, in the given (sorted) order. */
const lockPaths: LockPaths = async <T>(paths: readonly string[], fn: () => Promise<T>): Promise<T> => {
  const [first, ...rest] = paths;
  if (first === undefined) {
    return await fn();
  } else {
    return await withFileMutationQueue(first, () => lockPaths(rest, fn));
  }
};

export function registerLspTools(
  pi: ExtensionAPI,
  facadeFor: (ctx: ExtensionContext) => Promise<Facade>,
  authorize: Authorize,
  isScratch: IsScratch,
): void {
  const readTool = <P extends TSchema, O extends TSchema>(definition: {
    name: string;
    label: string;
    parameters: P;
    outputSchema: O;
    /** The answer's object; `empty`: the sentence when it holds nothing (an answer with no data). */
    run: (facade: Facade, params: Static<P>) => Promise<{ data: Static<O>; empty?: string }>;
  }): void => {
    registerOwnTool(pi, {
      name: definition.name,
      label: definition.label,
      parameters: definition.parameters,
      outputSchema: definition.outputSchema,
      // declared to the model, so it weighs them next to read and rg; callable from scripts too;
      // active only while the hub's `agents.lsp` is on (index.ts)
      exposure: "direct",
      defaultActive: false,
      executionMode: "parallel",
      namespace: NAMESPACE,
      annotations: { readOnlyHint: true, openWorldHint: false },
      async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
        const { data, empty } = await definition.run(await facadeFor(ctx), params);
        const text = empty !== undefined ? yamlOr(data, empty) : toYaml(data);
        return { content: [{ type: "text", text }], details: undefined, structuredContent: data as never };
      },
    });
  };

  const placesTool = (name: string, label: string, method: "textDocument/definition" | "textDocument/typeDefinition" | "textDocument/implementation", noun: string): void =>
    readTool({
      name,
      label,
      parameters: Type.Object(symbolRefShape),
      outputSchema: placesOutput,
      run: async (facade, params) => placesResult(await facade.locations(params, method), noun),
    });

  placesTool("lsp_definition", "Definition", "textDocument/definition", "definitions");
  placesTool("lsp_type_definition", "Type definition", "textDocument/typeDefinition", "type definitions");
  placesTool("lsp_implementations", "Implementations", "textDocument/implementation", "implementations");

  readTool({
    name: "lsp_references",
    label: "References",
    parameters: Type.Object({
      ...symbolRefShape,
      declaration_included: Type.Optional(Type.Boolean()),
    }),
    outputSchema: placesOutput,
    run: async (facade, params) => placesResult(await facade.references(params, params.declaration_included ?? true), "references"),
  });

  readTool({
    name: "lsp_hover",
    label: "Hover",
    parameters: Type.Object(symbolRefShape),
    outputSchema: Type.Object({ text: Type.Optional(Type.String()) }),
    run: async (facade, params) => {
      const text = await facade.hover(params);
      return typeof text === "string" ? { data: { text } } : { data: {}, empty: "No hover information." };
    },
  });

  readTool({
    name: "lsp_symbols",
    label: "Symbols",
    parameters: Type.Object({
      file: Type.Optional(Type.String()),
      query: Type.Optional(Type.String()),
      language: Type.Optional(Type.Union(Object.keys(LANGUAGES).map((name) => Type.Literal(name as keyof typeof LANGUAGES)))),
    }),
    outputSchema: symbolsOutput,
    run: async (facade, params) => {
      let symbols: SymbolEntry[];
      if (params.file !== undefined && params.query === undefined) {
        symbols = await facade.documentSymbols(params.file);
      } else if (params.query !== undefined && params.file === undefined) {
        symbols = await facade.workspaceSymbols(params.query, params.language !== undefined ? LANGUAGES[params.language] : undefined);
      } else {
        throw new Error("pass either file or query");
      }
      return { data: { symbols: symbols.slice(0, MAX_PLACES).map(stripUndefined) }, empty: "No symbols." };
    },
  });

  readTool({
    name: "lsp_call_hierarchy",
    label: "Call hierarchy",
    parameters: Type.Object({ ...symbolRefShape, direction: Type.Union([Type.Literal("incoming"), Type.Literal("outgoing")]) }),
    outputSchema: hierarchyOutput,
    run: async (facade, params) => {
      const entries = await facade.calls(params, params.direction);
      return { data: { entries: entries.map(hierarchyEntry) }, empty: `No ${params.direction === "incoming" ? "callers" : "callees"}.` };
    },
  });

  readTool({
    name: "lsp_type_hierarchy",
    label: "Type hierarchy",
    parameters: Type.Object({ ...symbolRefShape, direction: Type.Union([Type.Literal("supertypes"), Type.Literal("subtypes")]) }),
    outputSchema: hierarchyOutput,
    run: async (facade, params) => {
      const entries = await facade.types(params, params.direction);
      return { data: { entries: entries.map(hierarchyEntry) }, empty: `No ${params.direction}.` };
    },
  });

  readTool({
    name: "lsp_diagnostics",
    label: "Diagnostics",
    parameters: Type.Object({ files: Type.Array(Type.String(), { minItems: 1 }) }),
    outputSchema: diagnosticsOutput,
    run: async (facade, params) => {
      const files = await facade.diagnostics(params.files);
      return {
        data: {
          files: files.map((file) => ({
            path: file.path,
            // false: the server published nothing within the wait, the list may be incomplete
            all_diagnostics_received: file.complete,
            diagnostics: file.items.map((item) => stripUndefined({ ...item, severity: severityName(item.severity) })),
          })),
        },
      };
    },
  });

  readTool({
    name: "lsp_code_actions",
    label: "Code actions",
    parameters: Type.Object({
      file: Type.String(),
      first_line: Type.Integer({ minimum: 1 }),
      last_line: Type.Optional(Type.Integer({ minimum: 1 })),
      kinds: Type.Optional(Type.Array(Type.String())),
    }),
    outputSchema: actionsOutput,
    run: async (facade, params) => {
      const actions = await facade.codeActions(params.file, params.first_line, params.last_line ?? params.first_line, params.kinds);
      const shown = actions.map(({ disabled, ...action }) => stripUndefined({ ...action, ...(disabled !== undefined ? { disabled_reason: disabled } : {}) }));
      return { data: { actions: shown }, empty: "No code actions." };
    },
  });

  readTool({
    name: "lsp_workspace",
    label: "Workspace coverage",
    parameters: Type.Object({}),
    outputSchema: workspaceOutput,
    run: async (facade) => {
      const languages = await facade.summary();
      return {
        data: {
          root: facade.workspace.root,
          languages: languages.map((language) => stripUndefined({ language: languageName(language.language), coverage: language.lines.join("\n"), error: language.error })),
        },
      };
    },
  });

  /* ------------------------------------------------------------------------
   * The changing tool
   * --------------------------------------------------------------------- */

  registerOwnTool(pi, {
    name: "lsp_refactor",
    label: "Refactor",
    parameters: Type.Object({
      operations: Type.Optional(Type.Array(operationSchema, { minItems: 1 })),
      plan_path: Type.Optional(Type.String()),
    }),
    outputSchema: refactorOutput,
    // declared to the model, never callable from scripts: every change and its diff stay visible;
    // active only while the hub's `agents.lsp` is on (index.ts)
    exposure: "model-only",
    defaultActive: false,
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const facade = await facadeFor(ctx);
      let operations: Operation[];
      let planPath: string | undefined;
      if (params.plan_path !== undefined && params.operations === undefined) {
        planPath = resolve(ctx.cwd, params.plan_path);
        if (await isScratch(ctx, planPath)) {
          operations = await readPlan(planPath);
        } else {
          throw new Error(`plan files live in the session workspace or the temp directory; ${planPath} is outside them`);
        }
      } else if (params.operations !== undefined && params.plan_path === undefined) {
        operations = params.operations.map((entry, index) => parseOperation(entry, `operations[${index}]`));
      } else {
        throw new Error("pass either operations or plan_path");
      }
      if (operations.length === 0) {
        return { content: [{ type: "text", text: "The plan holds no operations." }], details: undefined };
      } else {
        const decision = await authorize(ctx, {
          tool: "lsp_refactor",
          toolCallId,
          paths: operations.flatMap((operation) => operationPaths(facade, operation)),
          lines: [`refactor: ${countByKind(operations)}${planPath !== undefined ? ` from ${facade.workspace.display(planPath)}` : ""}`, ...operations.map(describeOperation)],
        });
        switch (decision.kind) {
          case "blocked":
            return { content: [{ type: "text", text: decision.reason }], details: undefined, isError: true, terminate: decision.terminate };
          case "allowed": {
            const outcome = await runRefactor(facade, operations, {
              lock: lockPaths,
              signal,
              onProgress: (done, total, current) => onUpdate?.({ content: [{ type: "text", text: `${done}/${total} ${current}` }], details: undefined }),
            });
            if (outcome.failure !== undefined && planPath !== undefined) {
              await writePlan(planPath, operations.slice(outcome.failure.index));
            } else {
              // complete, or inline operations: the remaining ones are listed in the result
            }
            return refactorResult(facade, operations, outcome, planPath);
          }
          default:
            return assertNeverDecision(decision);
        }
      }
    },
  });
}

/* ----------------------------------------------------------------------------
 * Formatting
 * ------------------------------------------------------------------------- */

/** Places found: how many in how many files, the first MAX_PLACES of them; none is a sentence. */
function placesResult(places: Place[], noun: string): { data: Static<typeof placesOutput>; empty: string } {
  const shown = places.slice(0, MAX_PLACES);
  const files = new Set(places.map((place) => place.path)).size;
  return { data: { place_count: places.length, file_count: files, returned_place_count: shown.length, places: shown }, empty: `No ${noun}.` };
}

/** A caller, a callee or a type as the answer tells it: its place and the sites of its calls. */
function hierarchyEntry(entry: HierarchyEntry): Static<typeof hierarchyOutput>["entries"][number] {
  const { sites, ...rest } = stripUndefined(entry);
  return { ...rest, call_sites: sites };
}

function changeSummary(facade: Facade, set: ChangeSet): string[] {
  const moved = new Set(set.moves.flatMap((move) => [move.from, move.to]));
  const lines = set.moves.map((move) => `R ${facade.workspace.display(move.from)} → ${facade.workspace.display(move.to)}`);
  for (const change of set.changes) {
    const path = facade.workspace.display(change.path);
    if (change.before === undefined && !moved.has(change.path)) {
      lines.push(`A ${path}`);
    } else if (change.after === undefined && !moved.has(change.path)) {
      lines.push(`D ${path}`);
    } else if (change.before !== undefined && change.after !== undefined) {
      lines.push(`M ${path}`);
    } else {
      // the two halves of a move, listed above
    }
  }
  return lines;
}

function diffText(facade: Facade, set: ChangeSet): string {
  const moved = new Set(set.moves.flatMap((move) => [move.from, move.to]));
  const lines = set.changes
    .filter((change) => !moved.has(change.path) || (change.before !== undefined && change.after !== undefined))
    .flatMap((change) => unifiedDiff(change, facade.workspace.display(change.path)).split("\n"));
  const movedEdits = set.moves.flatMap((move) => {
    const before = set.changes.find((change) => change.path === move.from)?.before;
    const after = set.changes.find((change) => change.path === move.to)?.after;
    if (before !== undefined && after !== undefined && before !== after) {
      return unifiedDiff({ path: move.to, before, after, mode: undefined }, `${facade.workspace.display(move.to)} (moved)`).split("\n");
    } else {
      return [];
    }
  });
  const all = [...lines, ...movedEdits];
  if (all.length > MAX_DIFF_LINES) {
    return [...all.slice(0, MAX_DIFF_LINES), `… ${all.length - MAX_DIFF_LINES} more diff lines`].join("\n");
  } else {
    return all.join("\n");
  }
}

const KIND_ORDER: readonly OperationKind[] = ["rename", "move", "code_action", "edit"];

/** "287 operations (280 rename, 5 move, 2 code_action)" */
function countByKind(operations: readonly Operation[]): string {
  const counts = new Map<OperationKind, number>();
  for (const operation of operations) {
    const kind = operationKind(operation);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const parts = KIND_ORDER.filter((kind) => counts.has(kind)).map((kind) => `${counts.get(kind)} ${kind}`);
  return `${operations.length} operation${operations.length === 1 ? "" : "s"} (${parts.join(", ")})`;
}

/** The files an operation names, absolute; for the review's scratch-space check. */
function operationPaths(facade: Facade, operation: Operation): string[] {
  if ("rename" in operation) {
    return [facade.workspace.resolvePath(operation.rename.file)];
  } else if ("move" in operation) {
    return [facade.workspace.resolvePath(operation.move.from), facade.workspace.resolvePath(operation.move.to)];
  } else if ("code_action" in operation) {
    return [facade.workspace.resolvePath(operation.code_action.file)];
  } else if ("edit" in operation) {
    return [facade.workspace.resolvePath(operation.edit.file)];
  } else {
    throw new Error(`unknown operation: ${JSON.stringify(operation satisfies never)}`);
  }
}

/**
 * A refactoring's answer: how many operations were applied; the one that failed, with the rest to
 * run again (a plan file now holds them, the failed one first); what is left to do by hand; the
 * files changed (`A`, `D`, `M`, `R` as git names them) and the diff.
 */
function refactorResult(facade: Facade, operations: readonly Operation[], outcome: RefactorOutcome, planPath: string | undefined) {
  const changed = outcome.net.changes.length > 0 ? { changed_files: changeSummary(facade, outcome.net), diff: diffText(facade, outcome.net) } : {};
  const followUps = outcome.warnings.length > 0 ? { manual_steps: outcome.warnings } : {};
  const failure = outcome.failure;
  const failed =
    failure !== undefined
      ? {
          failed_operation: { number: failure.index + 1, operation: describeOperation(operations[failure.index]), reason: failure.reason },
          ...(planPath !== undefined ? { plan_path: facade.workspace.display(planPath) } : { remaining_operations: operations.slice(failure.index) }),
        }
      : {};
  const answer = { operation_count: operations.length, applied_operation_count: outcome.applied, ...failed, ...followUps, ...changed };
  const content = [{ type: "text" as const, text: toYaml(answer) }];
  return failure === undefined ? { content, details: undefined, structuredContent: answer as never } : { content, details: undefined, structuredContent: answer as never, isError: true };
}

/** Drops undefined fields so structured results match their JSON schema. */
function stripUndefined<T extends object>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function assertNeverDecision(value: never): never {
  throw new Error(`unknown change decision: ${JSON.stringify(value)}`);
}
