// A session's tree (pi's /tree) as the list one moves through: a row for each point one moves to —
// a user message, an answer, a summary — indented where the tree branches. Built where the session
// is (the agent), from its entries by their parents, with an explicit stack: a session's tree is as
// deep as it is long, which neither a recursion nor a nested record survives.

/** An entry of a session as the tree reads it. */
export type TreeEntry = {
  id: string;
  parentId: string | null;
  type: string;
  message?: { role?: string; content?: unknown };
  summary?: string;
};

/** A row of the tree's list: the entry, its depth (branches above it), its line, its label, whether it is the session's point now. */
export type TreeRow = { id: string; depth: number; line: string; label?: string; current: boolean };

/** How deep the list indents at most (a deeper branch is drawn at this depth). */
const MAX_DEPTH = 12;

/** An entry's line in the list: user messages, answers, summaries; other entries are no points one moves to. */
export function treeLine(entry: TreeEntry): string | undefined {
  const firstLine = (text: string): string => text.split("\n").find((line) => line.trim() !== "")?.slice(0, 100) ?? "";
  const textOf = (content: unknown): string =>
    typeof content === "string" ? content : Array.isArray(content) ? (content as { type?: string; text?: string }[]).filter((block) => block.type === "text").map((block) => block.text ?? "").join(" ") : "";
  if (entry.type === "message" && entry.message?.role === "user") {
    return `› ${firstLine(textOf(entry.message.content))}`;
  } else if (entry.type === "message" && entry.message?.role === "assistant") {
    const text = firstLine(textOf(entry.message.content));
    return text !== "" ? `  ${text}` : undefined;
  } else if (entry.type === "branch_summary" || entry.type === "compaction") {
    return `≡ ${firstLine(entry.summary ?? entry.type)}`;
  } else {
    return undefined;
  }
}

/**
 * The rows of the tree in the order the list shows them: depth first, children in the order of the
 * entries; a child is one level deeper only where its parent has several. An entry whose parent is
 * missing is a root of its own.
 */
export function treeRows(entries: readonly TreeEntry[], leafId: string | null, labels: ReadonlyMap<string, string> = new Map()): TreeRow[] {
  const ids = new Set(entries.map((entry) => entry.id));
  const children = new Map<string, TreeEntry[]>();
  const roots: TreeEntry[] = [];
  for (const entry of entries) {
    if (entry.parentId === null || entry.parentId === entry.id || !ids.has(entry.parentId)) {
      roots.push(entry);
    } else {
      const siblings = children.get(entry.parentId);
      if (siblings !== undefined) {
        siblings.push(entry);
      } else {
        children.set(entry.parentId, [entry]);
      }
    }
  }

  const rows: TreeRow[] = [];
  // the stack holds what comes next, its top first: siblings pushed in reverse
  const stack: { entry: TreeEntry; depth: number }[] = roots.map((entry) => ({ entry, depth: 0 })).reverse();
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const { entry, depth } = next;
    const line = treeLine(entry);
    if (line !== undefined) {
      const label = labels.get(entry.id);
      rows.push({ id: entry.id, depth: Math.min(depth, MAX_DEPTH), line, ...(label !== undefined ? { label } : {}), current: entry.id === leafId });
    } else {
      // not a point one moves to
    }
    const below = children.get(entry.id) ?? [];
    const childDepth = below.length > 1 ? depth + 1 : depth;
    for (let index = below.length - 1; index >= 0; index -= 1) {
      const child = below[index];
      if (child !== undefined) {
        stack.push({ entry: child, depth: childDepth });
      } else {
        // within the array's bounds
      }
    }
  }
  return rows;
}
