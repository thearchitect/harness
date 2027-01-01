// The TUI's presentation runtime: how tool calls, custom entries and custom messages look. It loads
// the same extensions the agents run — the harness extension and pi's codemode (factories of this
// process, against a recording API that keeps only their renderers; every other registration is
// inert), the packages and the operator's extensions (by pi's own loader, as an agent loads them:
// in a bundle with the modules of this process) — and keeps their renderers. Nothing of them runs:
// no handlers, commands or processes. Built-in tools come from pi's own definitions.

import {
  createBashToolDefinition,
  createCodemodeExtension,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  discoverAndLoadExtensions,
  type EntryRenderer,
  type Extension,
  type ExtensionAPI,
  type ExtensionFactory,
  type MarkdownMessageType,
  type MarkdownTransformer,
  type MarkdownTransformerOptions,
  type MessageRenderer,
  type ToolDefinition,
  type ToolRendererResolver,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import { createHarnessExtension } from "#extension/index.ts";
import { GateCommentRow } from "#extension/presentation/tui/gate.ts";
import { Logger } from "#protocol/log.ts";

/** pi's default surfaces of a Markdown transformer. */
const DEFAULT_MARKDOWN_SURFACES: readonly MarkdownMessageType[] = ["user", "assistant", "assistant-thinking"];

export class Renderers {
  readonly tools = new Map<string, ToolRenderers | ToolDefinition>();
  readonly entries = new Map<string, EntryRenderer>();
  readonly messages = new Map<string, MessageRenderer>();
  private readonly resolvers: ToolRendererResolver[] = [];
  /** Markdown transformers of the extensions, each on the surfaces it registered for (as pi's runner applies them). */
  readonly markdownTransformers: MarkdownTransformer[] = [];
  readonly problems: string[] = [];

  tool(name: string): ToolRenderers | ToolDefinition | undefined {
    const base = (): ToolRenderers | ToolDefinition | undefined => this.tools.get(name);
    return this.resolvers.reduceRight<() => ToolRenderers | ToolDefinition | undefined>((next, resolver) => () => resolver(name, next as () => ToolRenderers | undefined), base)();
  }

  /** A recording ExtensionAPI: renderers are kept, everything else does nothing. */
  api(): ExtensionAPI {
    const record = {
      registerTool: (tool: ToolDefinition) => {
        this.tools.set(tool.name, tool);
      },
      registerEntryRenderer: (type: string, renderer: EntryRenderer) => {
        this.entries.set(type, renderer);
      },
      registerMessageRenderer: (type: string, renderer: MessageRenderer) => {
        this.messages.set(type, renderer);
      },
      registerToolRenderer: (resolver: ToolRendererResolver) => {
        this.resolvers.push(resolver);
      },
      registerMarkdownTransformer: (transformer: MarkdownTransformer, options?: MarkdownTransformerOptions) => {
        const surfaces = new Set<MarkdownMessageType>(options?.messageTypes ?? DEFAULT_MARKDOWN_SURFACES);
        this.markdownTransformers.push((markdown, context) => (surfaces.has(context.messageType) ? transformer(markdown, context) : markdown));
      },
      getSettings: () => ({}),
      getActiveTools: () => [],
      getAllTools: () => [],
      events: { on: () => () => {}, emit: () => {} },
    };
    return new Proxy(record, {
      get(target, property) {
        if (property in target) {
          return target[property as keyof typeof target];
        } else {
          return () => undefined;
        }
      },
    }) as unknown as ExtensionAPI;
  }

  async load(factory: ExtensionFactory, label: string): Promise<void> {
    try {
      await factory(this.api());
    } catch (error) {
      this.problems.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The renderers of an extension pi's loader loaded (what its registrations recorded). */
  take(extension: Extension): void {
    for (const { definition } of extension.tools.values()) {
      this.tools.set(definition.name, definition);
    }
    for (const [type, renderer] of extension.entryRenderers ?? []) {
      this.entries.set(type, renderer);
    }
    for (const [type, renderer] of extension.messageRenderers) {
      this.messages.set(type, renderer);
    }
    this.resolvers.push(...(extension.toolRenderers ?? []));
    const markdown = extension.markdownTransformer;
    if (markdown !== undefined) {
      this.markdownTransformers.push((text, context) => (markdown.messageTypes.has(context.messageType) ? markdown.transformer(text, context) : text));
    } else {
      // no Markdown of its own
    }
  }
}

/** Renderers for a client: pi's built-ins, harness, codemode, and the bundle's packages. */
export async function loadRenderers(cwd: string, extensionPaths: readonly string[]): Promise<Renderers> {
  const renderers = new Renderers();
  for (const definition of [
    createReadToolDefinition(cwd),
    createBashToolDefinition(cwd),
    createEditToolDefinition(cwd),
    createWriteToolDefinition(cwd),
    createGrepToolDefinition(cwd),
    createFindToolDefinition(cwd),
    createLsToolDefinition(cwd),
  ]) {
    renderers.tools.set(definition.name, definition as ToolDefinition);
  }

  const inert = createHarnessExtension({
    interactions: { ask: async () => undefined },
    // presentation only: it runs nothing to log
    log: new Logger("tui", () => {}),
    publishState: () => {},
    publishLane: () => {},
    dataDir: "/nonexistent",
    children: {
      start: async () => {
        throw new Error("presentation only");
      },
    },
    hub: {
      request: async () => {
        throw new Error("presentation only");
      },
      call: async () => {
        throw new Error("presentation only");
      },
    },
    settingsChanged: () => {},
    subagent: undefined,
    tellLimits: () => {},
    tellTimers: () => {},
    tellTty: () => {},
    steer: async () => {
      throw new Error("presentation only");
    },
  });
  await renderers.load(inert.factory, "harness");
  await renderers.load(createCodemodeExtension(), "codemode");
  // the packages and the operator's extensions, by pi's loader: as an agent in `cwd` loads them
  const loaded = await discoverAndLoadExtensions([...extensionPaths], cwd);
  for (const extension of loaded.extensions) {
    renderers.take(extension);
  }
  renderers.problems.push(...loaded.errors.map(({ path, error }) => `${path}: ${error}`));

  // write calls stay expanded; an approved change's comment shows under its row
  for (const name of ["write", "edit", "lsp_refactor"]) {
    const base = renderers.tools.get(name);
    if (base !== undefined && "renderResult" in base && base.renderResult !== undefined) {
      const renderResult = base.renderResult.bind(base);
      const renderCall = name === "write" && base.renderCall !== undefined ? base.renderCall.bind(base) : undefined;
      renderers.tools.set(name, {
        ...base,
        renderCall: renderCall !== undefined ? (args: never, theme, context) => renderCall(args, theme, { ...context, expanded: true }) : base.renderCall,
        renderResult: (result, options, theme, context) => {
          const component = renderResult(result as never, options, theme, context);
          const comment = (result.details as { gateComment?: unknown } | undefined)?.gateComment;
          return typeof comment === "string" && component !== undefined ? new GateCommentRow(component, theme, comment) : component;
        },
      } as ToolDefinition);
    } else {
      // a tool without a result renderer draws its text: no comment row
    }
  }

  // a codemode script is code the operator reads: it and its nested calls always whole; its output
  // follows the transcript's collapsing as any tool's (pi's renderer, drawn twice: one flag folds both)
  const codemode = renderers.tools.get("codemode");
  if (codemode?.renderCall !== undefined && codemode.renderResult !== undefined) {
    const renderCall = codemode.renderCall.bind(codemode);
    const renderResult = codemode.renderResult.bind(codemode);
    renderers.tools.set("codemode", {
      ...codemode,
      renderCall: (args, theme, context) => renderCall(args as never, theme, { ...context, expanded: true }),
      renderResult: (result, options, theme, context) => {
        // the calls alone, expanded, without a timing line (a state of their own has no start)
        const calls = renderResult({ ...result, content: [] } as never, { ...options, expanded: true }, theme, { ...context, state: {}, durationMs: undefined, lastComponent: undefined });
        // the output and the timing, as the transcript folds them
        const details = (result.details ?? {}) as Record<string, unknown>;
        const output = renderResult({ ...result, details: { ...details, calls: [] } } as never, options, theme, { ...context, lastComponent: undefined });
        const whole = new Container();
        for (const part of [calls, output]) {
          if (part !== undefined) {
            whole.addChild(part);
          } else {
            // nothing of that part to draw
          }
        }
        return whole;
      },
    } satisfies ToolRenderers);
  } else {
    // codemode not loaded: its rows draw as text
  }
  return renderers;
}
