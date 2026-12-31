/**
 * Session secrets: values the operator gave through ask_secret. Kept in memory per session
 * (globalThis, so a reload keeps them; gone when the agent exits), given to every bash command
 * and background task of the session as environment variables, and put into any tool's argument as
 * `$NAME` (secret-substitution.ts). Every value is masked in what the agent writes: tool results, the
 * session's journal (agent/journal.ts), commands' output and logs (run.ts), the agent's log. Masking
 * guards against an accident, not intent: a value transformed (base64, split) is not recognised.
 */

/** What a secret value becomes in tool results: cage's mask, which cage refuses to store. */
export const SECRET_MASK = "****************";

const SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** Why a variable name cannot hold a secret, or undefined when it can. */
export function secretNameProblem(name: string): string | undefined {
  if (!SECRET_NAME.test(name)) {
    return `${name} is not a variable name: use A-Z, 0-9 and _, not starting with a digit`;
  } else if (name in process.env) {
    return `${name} is already set in the agent's environment: choose another name`;
  } else {
    return undefined;
  }
}

/** A value with every secret replaced by the mask, and whether anything was replaced. */
export type Masked<T> = { value: T; changed: boolean };

type SessionStore = Map<string, Map<string, string>>;

const STORE_KEY = Symbol.for("harness.secrets");

function sessionStore(): SessionStore {
  const holder = globalThis as typeof globalThis & { [STORE_KEY]?: SessionStore };
  const existing = holder[STORE_KEY];
  if (existing !== undefined) {
    return existing;
  } else {
    const created: SessionStore = new Map();
    holder[STORE_KEY] = created;
    return created;
  }
}

/** The values to mask, longest first (one inside another masked whole); an empty one masks nothing. */
function maskedValues(values: Iterable<string>): string[] {
  return [...new Set(values)].filter((value) => value !== "").sort((a, b) => b.length - a.length);
}

function maskString(text: string, secrets: readonly string[]): string {
  return secrets.reduce((masked, secret) => masked.replaceAll(secret, SECRET_MASK), text);
}

function maskDeep(value: unknown, secrets: string[]): Masked<unknown> {
  if (typeof value === "string") {
    const masked = maskString(value, secrets);
    return { value: masked, changed: masked !== value };
  } else if (Array.isArray(value)) {
    const items = value.map((item) => maskDeep(item, secrets));
    return { value: items.map((item) => item.value), changed: items.some((item) => item.changed) };
  } else if (value !== null && typeof value === "object" && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const entries = Object.entries(value).map(([key, item]) => [key, maskDeep(item, secrets)] as const);
    return {
      value: Object.fromEntries(entries.map(([key, item]) => [key, item.value])),
      changed: entries.some(([, item]) => item.changed),
    };
  } else {
    // numbers, booleans, null, undefined and non-plain objects carry no text
    return { value, changed: false };
  }
}

/** The secrets the operator gave, per session id. */
export const sessionSecrets = {
  set(sessionId: string, name: string, value: string): void {
    const store = sessionStore();
    const secrets = store.get(sessionId) ?? new Map<string, string>();
    secrets.set(name, value);
    store.set(sessionId, secrets);
  },

  has(sessionId: string, name: string): boolean {
    return sessionStore().get(sessionId)?.has(name) ?? false;
  },

  /** The values of the names, for a browser's script to fill in; a name the session has not is refused. */
  values(sessionId: string, names: readonly string[]): Record<string, string> {
    const secrets = sessionStore().get(sessionId);
    const missing = names.filter((name) => secrets?.has(name) !== true);
    if (missing.length > 0) {
      throw new Error(`no secret ${missing.map((name) => `$${name}`).join(", ")} in this session: ask_secret asks the operator for one`);
    } else {
      return Object.fromEntries(names.map((name) => [name, secrets?.get(name) as string]));
    }
  },

  /**
   * A value given to the session (taken from a page, sent from the browser): kept under `name`, or,
   * that name holding another value, the next free one (`_2`, `_3`…). The name it is kept under.
   */
  keep(sessionId: string, name: string, value: string): string {
    const problem = SECRET_NAME.test(name) ? undefined : `${name} is not a variable name`;
    if (problem !== undefined) {
      throw new Error(problem);
    } else {
      const held = sessionStore().get(sessionId);
      let kept = name;
      for (let next = 2; held?.has(kept) === true && held.get(kept) !== value; next += 1) {
        kept = `${name}_${next}`;
      }
      this.set(sessionId, kept, value);
      return kept;
    }
  },

  /** The variables a command of the session gets. */
  env(sessionId: string): Record<string, string> {
    return Object.fromEntries(sessionStore().get(sessionId) ?? []);
  },

  /** Every string inside value with the session's secrets masked, longest first. */
  mask<T>(sessionId: string, value: T): Masked<T> {
    return maskDeep(value, maskedValues(sessionStore().get(sessionId)?.values() ?? [])) as Masked<T>;
  },

  /** A text with the session's secrets masked (a command's line). */
  maskText(sessionId: string, text: string): string {
    return maskString(text, maskedValues(sessionStore().get(sessionId)?.values() ?? []));
  },

  /** Every string inside value with the secrets of every session of this agent masked (its log's records). */
  maskHeld<T>(value: T): T {
    const held = [...sessionStore().values()].flatMap((secrets) => [...secrets.values()]);
    return maskDeep(value, maskedValues(held)).value as T;
  },
};
