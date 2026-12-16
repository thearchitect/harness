// The transcript's notices about what a request cost or lost, as pi's interactive mode shows them
// (its cache-stats.js and interactive-mode.js, which its package does not export): a cache miss (the
// previous request's prompt billed again, after a model switch or an idle gap told), reasoning a
// provider dropped from the request, what a compaction billed, what keeping the cache warm cost.
// They follow from the session's entries alone, so every client derives the same ones; the first
// answer of the entries a client has loaded has no previous request to compare (its notice comes
// with the older page). A miss's causes, when the agent saw what of the request's prefix changed
// (a `harness-prefix-change` entry before the answer: extension core/prefix-change.ts), each come
// as a line of their own after it.

/** A pi message as the stream carries it. */
type Message = { role: string; [key: string]: unknown };

/** pi's: a prompt-cache's life; an idle gap longer than this is the likely cause of a miss. */
export const CACHE_TTL_MS = 5 * 60 * 1000;
/** pi's: a per-request miss at or below this is cache breakpoint granularity noise. */
const NOISE_FLOOR_TOKENS = 1024;
/** pi's: a miss is told from this many tokens, or this cost. */
const TOLD_TOKENS = 20_000;
const TOLD_COST = 0.1;

export type CostNotice = { level: "warning" | "dim"; text: string };

type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number; cost: { input: number; cacheRead: number; cacheWrite: number; total: number } };

/** The previous request, as far as a miss is measured against it. */
type Previous = { promptTokens: number; modelKey: string; timestamp: number; reportedCache: boolean };

/** What of a request's prefix changed since the one before (the entry's data). */
export type PrefixChange = { system: boolean; tools: boolean; history?: { from: number; of: number } };

/** What the scan carries from one entry to the next; `change`: the prefix change of the next answer's request. */
export type NoticeScan = { previous?: Previous; dropped?: { type: string; count: number }; change?: PrefixChange };

/** The scan with the prefix change the next answer's request made. */
export function withPrefixChange(scan: NoticeScan, change: PrefixChange): NoticeScan {
  return { ...scan, change };
}

/** A miss's causes, a line each. */
function causes(change: PrefixChange | undefined): CostNotice[] {
  return [
    ...(change?.history !== undefined ? [`Cache miss caused by magic-context compaction: history rewritten from message ${change.history.from + 1} of ${change.history.of}`] : []),
    ...(change?.system === true ? ["Cache miss caused by a changed system prompt"] : []),
    ...(change?.tools === true ? ["Cache miss caused by changed tools"] : []),
  ].map((text) => ({ level: "warning" as const, text }));
}

/** Assistant diagnostics that list reasoning a provider withheld from the model (pi's table). */
const REASONING_DROPS: Record<string, { provider: string; droppedType: string; noun: [string, string] }> = {
  anthropic_input_transformations: { provider: "Anthropic", droppedType: "thinking_dropped", noun: ["thinking block", "thinking blocks"] },
  openai_input_transformations: { provider: "OpenAI", droppedType: "reasoning", noun: ["reasoning item", "reasoning items"] },
};

export function formatTokens(tokens: number): string {
  return tokens < 1000 ? String(tokens) : tokens < 10_000 ? `${(tokens / 1000).toFixed(1)}K` : tokens < 1_000_000 ? `${Math.round(tokens / 1000)}K` : `${(tokens / 1_000_000).toFixed(1)}M`;
}

function usageOf(value: unknown): Usage | undefined {
  const usage = value as Partial<Usage> | undefined;
  return typeof usage?.input === "number" && typeof usage.cacheRead === "number" && typeof usage.cacheWrite === "number" && usage.cost !== undefined ? (usage as Usage) : undefined;
}

/** The reasoning blocks a provider reported as withheld from the request that made `message`. */
function droppedOf(message: Message): { type: string; count: number; reasons: string[] } | undefined {
  for (const diagnostic of ((message as { diagnostics?: { type?: string; details?: { transformations?: unknown } }[] }).diagnostics ?? [])) {
    const kind = REASONING_DROPS[diagnostic.type ?? ""];
    const transformations = diagnostic.details?.transformations;
    if (kind !== undefined && Array.isArray(transformations)) {
      const dropped = transformations.filter((transformation): transformation is { type: string; reason?: unknown } => typeof transformation === "object" && transformation !== null && (transformation as { type?: unknown }).type === kind.droppedType);
      if (dropped.length > 0) {
        const reasons = [...new Set(dropped.map((transformation) => transformation.reason).filter((reason): reason is string => typeof reason === "string"))];
        return { type: diagnostic.type ?? "", count: dropped.length, reasons };
      } else {
        // this diagnostic dropped nothing
      }
    } else {
      // not a diagnostic of dropped reasoning
    }
  }
  return undefined;
}

/** An assistant message's notices against what came before it, and the scan after it. */
export function assistantNotices(scan: NoticeScan, message: Message): { scan: NoticeScan; notices: CostNotice[] } {
  const notices: CostNotice[] = [];
  const assistant = message as Message & { usage?: unknown; provider?: string; model?: string; timestamp?: number };
  const usage = usageOf(assistant.usage);
  const modelKey = `${assistant.provider ?? ""}/${assistant.model ?? ""}`;
  const timestamp = assistant.timestamp ?? 0;
  let previous = scan.previous;
  if (usage !== undefined) {
    const promptTokens = usage.input + usage.cacheRead + usage.cacheWrite;
    const counted = previous !== undefined && promptTokens > 0 && (usage.cacheRead + usage.cacheWrite > 0 || previous.reportedCache);
    if (counted && previous !== undefined) {
      const missed = Math.min(previous.promptTokens, promptTokens) - usage.cacheRead;
      if (missed > NOISE_FLOOR_TOKENS) {
        const paidTokens = usage.input + usage.cacheWrite;
        const paidPerToken = paidTokens > 0 ? (usage.cost.input + usage.cost.cacheWrite) / paidTokens : 0;
        const readPerToken = usage.cacheRead > 0 ? usage.cost.cacheRead / usage.cacheRead : 0;
        const cost = missed * Math.max(0, paidPerToken - readPerToken);
        if (missed >= TOLD_TOKENS || cost >= TOLD_COST) {
          const idle = Math.max(0, timestamp - previous.timestamp);
          const label = modelKey !== previous.modelKey ? "Cache miss after model switch" : idle >= CACHE_TTL_MS ? `Cache miss after ${Math.round(idle / 60_000)}m idle` : "Cache miss";
          notices.push({ level: "warning", text: `${label}: ${formatTokens(missed)} tokens re-billed${cost >= 0.01 ? ` (~$${cost.toFixed(2)})` : ""}` }, ...causes(scan.change));
        } else {
          // a miss too small to tell
        }
      } else {
        // within the noise
      }
    } else {
      // the first request, after a reset, or a provider that reports no cache
    }
    previous = promptTokens > 0 ? { promptTokens, modelKey, timestamp, reportedCache: (previous?.reportedCache ?? false) || usage.cacheRead + usage.cacheWrite > 0 } : previous;
  } else {
    // no usage: nothing billed to compare
  }
  // a provider reports a withheld block again on every request that replays it: only a count above the last is new
  const dropped = droppedOf(message);
  if (dropped !== undefined && !(scan.dropped?.type === dropped.type && dropped.count <= scan.dropped.count)) {
    const kind = REASONING_DROPS[dropped.type];
    const noun = kind?.noun[dropped.count === 1 ? 0 : 1] ?? "blocks";
    notices.push({ level: "warning", text: `${kind?.provider ?? "The provider"} dropped ${dropped.count} ${noun}${dropped.reasons.length > 0 ? `: ${dropped.reasons.join(", ")}` : ""} (details in the session)` });
  } else {
    // nothing dropped, or nothing new
  }
  // the prefix change was this answer's request's: the next one has its own, if any
  return { scan: { ...(previous !== undefined ? { previous } : {}), ...(dropped !== undefined ? { dropped: { type: dropped.type, count: dropped.count } } : scan.dropped !== undefined ? { dropped: scan.dropped } : {}) }, notices };
}

/** What a compaction or a branch summary billed (its entry's usage), when it says. */
export function summaryNotice(kind: "compaction" | "branch", usage: unknown): CostNotice | undefined {
  const known = usageOf(usage);
  if (known === undefined) {
    return undefined;
  } else {
    const tokens = known.input + known.output + known.cacheRead + known.cacheWrite;
    return { level: "warning", text: `${kind === "compaction" ? "Compaction" : "Branch summary"}: ${formatTokens(tokens)} tokens billed${known.cost.total >= 0.01 ? ` (~$${known.cost.total.toFixed(2)})` : ""}` };
  }
}

/** A cache-warming request's cost (back-to-back ones are summed by the caller). */
export function warmingNotice(cost: number, note: string | undefined): CostNotice {
  return { level: "dim", text: `Cache warmed${note !== undefined ? ` (${note})` : ""}: $${cost.toFixed(6).replace(/(\.\d{3}\d*?)0+$/, "$1")}` };
}

/** After a warming request the next miss is measured against it (pi's scan). */
export function afterWarming(scan: NoticeScan, entry: { provider?: string; model?: string; timestamp?: string; usage?: unknown }): NoticeScan {
  const usage = usageOf(entry.usage);
  const promptTokens = usage !== undefined ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
  return promptTokens > 0 ? { ...scan, previous: { promptTokens, modelKey: `${entry.provider ?? ""}/${entry.model ?? ""}`, timestamp: Date.parse(entry.timestamp ?? ""), reportedCache: true } } : scan;
}
