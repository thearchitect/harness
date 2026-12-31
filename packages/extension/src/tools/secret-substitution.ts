// A session's secret in any tool's argument: `$NAME` in a string of a call's input becomes the value
// when NAME is one of the session's secrets (secrets.ts), for every tool, nested calls of codemode
// included; any other `$…` stays as written (`$HOME`, `$1`, `${NAME}`, a name not held). pi runs
// `tool_call` on a copy of the arguments (validateToolArguments' structuredClone), so the transcript,
// the journal and the records of nested calls keep `$NAME`: only the tool gets the value.
//
// Some fields are never substituted (SKIP): a shell expands `$NAME` from its environment itself, so
// the value never enters a command's text or its log; a script's nested calls are substituted each
// on its own, and a browser's script names its secrets (`secrets.fill`); a text for another session
// would reach another model, where this session's masks do not apply.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { sessionSecrets } from "./secrets.ts";

/** `$NAME`, its name ending where a shell's would: before any character that is no name's. */
const REFERENCE = /\$([A-Z_][A-Z0-9_]*)(?![A-Za-z0-9_])/g;

/** A field of a call's input, by its keys from the top. */
type Path = readonly string[];

/** The fields never substituted, by the tool's name. */
const SKIP: ReadonlyArray<{ tool: RegExp; paths: readonly Path[] }> = [
  // the shell expands it from the command's environment
  { tool: /^bash$/, paths: [["command"]] },
  { tool: /^secret_get$/, paths: [["from", "command"]] },
  // the shell, and a text another session's model reads
  { tool: /^task_start$/, paths: [["command", "command"], ["session", "prompt"]] },
  { tool: /^task_send$/, paths: [["text"]] },
  // its nested calls are substituted each on its own
  { tool: /^codemode$/, paths: [["code"]] },
  // a browser's script names the secrets it fills in (this machine's browser and every lent one)
  { tool: /^mcp__browser(_on_[A-Za-z0-9_]+)?__run$/, paths: [["script"]] },
];

/** The fields of a tool's input that are never substituted. */
export function skippedPaths(toolName: string): readonly Path[] {
  return SKIP.filter((entry) => entry.tool.test(toolName)).flatMap((entry) => entry.paths);
}

function substituteText(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(REFERENCE, (reference, name: string) => (Object.hasOwn(values, name) ? (values[name] as string) : reference));
}

/** A copy of value with every `$NAME` held in values replaced, the fields at `skip` (relative to it) as they are; whether anything was. */
function substituteDeep(value: unknown, values: Readonly<Record<string, string>>, skip: readonly Path[]): { value: unknown; changed: boolean } {
  if (skip.some((path) => path.length === 0)) {
    return { value, changed: false }; // a skipped field
  } else if (typeof value === "string") {
    const substituted = substituteText(value, values);
    return { value: substituted, changed: substituted !== value };
  } else if (Array.isArray(value)) {
    const items = value.map((item) => substituteDeep(item, values, []));
    return { value: items.map((item) => item.value), changed: items.some((item) => item.changed) };
  } else if (value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const entries = Object.entries(value).map(([key, item]) => [key, substituteDeep(item, values, inside(skip, key))] as const);
    return {
      value: Object.fromEntries(entries.map(([key, item]) => [key, item.value])),
      changed: entries.some(([, item]) => item.changed),
    };
  } else {
    // numbers, booleans, null, undefined and non-plain objects carry no text
    return { value, changed: false };
  }
}

/** The skipped paths under `key`, relative to it. */
function inside(skip: readonly Path[], key: string): Path[] {
  return skip.filter((path) => path[0] === key).map((path) => path.slice(1));
}

/**
 * Every `$NAME` held in values replaced in the strings of input, in place: pi gives every handler and
 * then the tool this very object. Keys are never touched. Whether anything changed.
 */
export function substituteSecrets(input: Record<string, unknown>, values: Readonly<Record<string, string>>, skip: readonly Path[]): boolean {
  if (Object.keys(values).length === 0) {
    return false; // no secret in the session
  } else {
    let changed = false;
    for (const [key, item] of Object.entries(input)) {
      const substituted = substituteDeep(item, values, inside(skip, key));
      if (substituted.changed) {
        input[key] = substituted.value;
        changed = true;
      } else {
        // nothing of this field is a held secret
      }
    }
    return changed;
  }
}

/**
 * Substitutes the session's secrets into every call's input. Registered after harness's other
 * `tool_call` handlers: the gates, their dialogs and refusals see `$NAME`, and a blocked call never
 * gets the value.
 */
export function registerSecretSubstitution(pi: ExtensionAPI): void {
  pi.on("tool_call", (event, ctx) => {
    substituteSecrets(event.input as Record<string, unknown>, sessionSecrets.env(ctx.sessionManager.getSessionId()), skippedPaths(event.toolName));
    return undefined; // never blocks: the input changed in place, or held no secret
  });
}
