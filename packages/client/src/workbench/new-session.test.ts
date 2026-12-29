// Choosing a new session's folder by keys alone, on a fake node: the recent folders under
// `folder ⇒`, typing filters, → and ← move between folders, `/` opens the best match, Enter starts
// the session, Esc cancels.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HubOps, SessionListItem } from "#protocol/hub.ts";
import { age, NewSession, type NewSessionKey } from "./new-session.ts";

const TREE: Record<string, string[]> = {
  "/": ["home", "tmp"],
  "/home": ["u"],
  "/home/u": [".config", "harness", "notes", "projects"],
  "/home/u/.config": [],
  "/home/u/harness": ["packages"],
  "/home/u/harness/packages": [],
  "/home/u/notes": [],
  "/home/u/projects": ["crea", "secret", "site"],
  "/home/u/projects/crea": [],
  "/home/u/projects/site": [],
  "/tmp": [],
};

/** Folders the hub's user may not read. */
const DENIED = new Set(["/home/u/projects/secret"]);

function choice(sessionsCame: Promise<void> = Promise.resolve(), from?: string): { choice: NewSession; created: string[]; cancelled: () => boolean } {
  const created: string[] = [];
  let cancelled = false;
  const list = async (path: string, hidden: boolean): Promise<HubOps["dirs_list"]["result"] | "denied"> => {
    const full = path === "~" ? "/home/u" : path;
    const names = TREE[full];
    if (DENIED.has(full)) {
      return "denied";
    } else if (names === undefined) {
      throw new Error(`${full}: no such directory`);
    } else {
      const join = (name: string): string => (full === "/" ? `/${name}` : `${full}/${name}`);
      return {
        path: full,
        parent: full === "/" ? undefined : full.replace(/\/[^/]*$/, "") || "/",
        home: "/home/u",
        dirs: names.filter((name) => hidden || !name.startsWith(".")).map((name) => ({ name, path: join(name), hasChildren: (TREE[join(name)] ?? []).length > 0 })),
      };
    }
  };
  const sessions: SessionListItem[] = [
    { id: "a", path: "/s/a", cwd: "/home/u/harness", created: 3_000, modified: 9_000, mtime: 9_000, generation: "g", count: 2, messageCount: 2 },
    { id: "b", path: "/s/b", cwd: "/home/u/projects/crea", created: 5_000, modified: 6_000, mtime: 6_000, generation: "g", count: 2, messageCount: 2 },
    { id: "c", path: "/s/c", cwd: "/home/u/harness", created: 1_000, modified: 2_000, mtime: 2_000, generation: "g", count: 2, messageCount: 2 },
    // subagents' sessions, the newest: neither their folder nor their time is the history's
    { id: "d", path: "/s/d", cwd: "/home/u/notes", created: 7_000, modified: 7_000, mtime: 7_000, generation: "g", count: 2, messageCount: 2, subagent: true },
    { id: "e", path: "/s/e", cwd: "/home/u/harness", created: 8_000, modified: 8_000, mtime: 8_000, generation: "g", count: 2, messageCount: 2, subagent: true },
  ];
  const made = new NewSession("laptop", {
    ...(from !== undefined ? { from } : {}),
    list,
    sessions: async () => {
      await sessionsCame;
      return sessions;
    },
    create: async (path) => void created.push(path),
    cancel: () => (cancelled = true),
    changed: () => undefined,
    now: () => 3_600_000 + 5_000,
    failed: (message) => assert.fail(message),
  });
  return { choice: made, created, cancelled: () => cancelled };
}

async function keys(made: NewSession, ...pressed: (NewSessionKey | string)[]): Promise<void> {
  for (const key of pressed) {
    await made.key(typeof key === "string" && key.length === 1 ? { char: key } : (key as NewSessionKey));
  }
}

const labels = (made: NewSession): string[] =>
  made.rows().map((row) => (row.kind === "browse" ? "folder ⇒" : row.kind === "here" ? "· this folder" : `${row.label}${row.hasChildren ? " ›" : ""}`));

test("recent folders, newest session first, under folder ⇒, subagents' sessions not among them; typing filters at once; Enter starts there", async () => {
  const { choice: made, created } = choice();
  await made.start();
  assert.deepEqual(labels(made), ["folder ⇒", "~/projects/crea", "~/harness ›"], "~/notes is only a subagent's; ~/harness after crea by the operator's session");
  const first = made.rows()[1];
  assert.equal(first?.kind === "dir" ? first.age : undefined, age(3_600_000));
  await keys(made, "h", "a", "r");
  assert.deepEqual(labels(made), ["folder ⇒", "~/harness ›"]);
  assert.equal(made.selected, 1, "the best match is chosen");
  await keys(made, "enter");
  assert.deepEqual(created, ["/home/u/harness"]);
  // chosen: the choice takes no keys until the session's tab replaces it
  await keys(made, "x", "enter", "escape");
  assert.deepEqual(created, ["/home/u/harness"]);
  assert.equal(made.filter, "har");
});

test("keys typed before the recent folders came act on them, in their order: Enter starts in the best match, not in folder ⇒", async () => {
  let arrive = (): void => undefined;
  const { choice: made, created } = choice(new Promise<void>((resolve) => (arrive = resolve)));
  const started = made.start();
  const typed = Promise.all(["c", "r", "e"].map((char) => made.key({ char })).concat(made.key("enter")));
  arrive();
  await Promise.all([started, typed]);
  assert.equal(made.filter, "cre");
  assert.deepEqual(created, ["/home/u/projects/crea"]);
});

test("folder ⇒ browses the home; → opens a folder on · this folder, ← goes back to the folder left; Enter on · this folder starts there", async () => {
  const { choice: made, created } = choice();
  await made.start();
  await keys(made, "home", "right");
  assert.equal(made.path, "/home/u");
  assert.deepEqual(labels(made), ["· this folder", "harness ›", "notes", "projects ›"], "hidden folders only when the filter starts with a dot");
  assert.equal(made.rows()[made.selected]?.kind, "here", "a folder opened: · this folder is chosen");
  await keys(made, "down", "down", "down", "right");
  assert.equal(made.path, "/home/u/projects");
  assert.equal(made.rows()[made.selected]?.kind, "here", "deeper: · this folder again");
  await keys(made, "left");
  assert.equal(made.path, "/home/u");
  assert.equal(made.rows()[made.selected]?.kind === "dir" ? (made.rows()[made.selected] as { label: string }).label : undefined, "projects", "back on the folder it came from");
  await keys(made, "right");
  assert.equal(made.rows()[made.selected]?.kind, "here", "deeper again: · this folder");
  await keys(made, "enter");
  assert.deepEqual(created, ["/home/u/projects"], "Enter right after opening starts in the folder opened");
});

test("from a folder (a fork's): browsing starts there, · this folder chosen; a key typed before it came acts there", async () => {
  let came = (): void => undefined;
  const { choice: made, created } = choice(new Promise((resolve) => (came = resolve)), "/home/u/projects");
  const started = made.start();
  const typed = made.key("enter");
  came();
  await started;
  await typed;
  assert.equal(made.path, "/home/u/projects");
  assert.equal(made.rows()[made.selected]?.kind, "here");
  assert.deepEqual(created, ["/home/u/projects"], "Enter typed at once copies into the session's own folder");

  const { choice: other, created: elsewhere } = choice(Promise.resolve(), "/home/u/projects");
  await other.start();
  await keys(other, "left");
  assert.equal(other.path, "/home/u");
  await keys(other, "up", "enter");
  assert.deepEqual(elsewhere, ["/home/u/notes"], "← then the folder beside");
});

test("Enter on · this folder after going up starts in the folder above", async () => {
  const { choice: made, created } = choice();
  await made.start();
  await keys(made, "home", "right", "left", "left");
  assert.equal(made.path, "/");
  await keys(made, "home", "enter");
  assert.deepEqual(created, ["/"]);
});

test("/ opens the best match: har/pa walks down by typing; a dot shows hidden folders; Backspace on no filter goes up", async () => {
  const { choice: made, created } = choice();
  await made.start();
  await keys(made, "~");
  assert.equal(made.path, "/home/u");
  await keys(made, "h", "a", "r", "/");
  assert.equal(made.path, "/home/u/harness");
  await keys(made, "p", "a");
  assert.deepEqual(labels(made), ["· this folder", "packages"]);
  await keys(made, "enter");
  assert.deepEqual(created, ["/home/u/harness/packages"]);

  const { choice: again } = choice();
  await again.start();
  await keys(again, "h", "a", "r", "/", "p", "a", "backspace", "backspace", "backspace");
  assert.equal(again.path, "/home/u");
  await keys(again, ".", "c");
  assert.deepEqual(labels(again), ["· this folder", ".config"]);
});

test("a folder the hub's user may not read: ⊘ no access once the cursor reaches it, no error; → and Enter do nothing", async () => {
  const { choice: made, created } = choice();
  await made.start();
  await keys(made, "home", "right", "down", "down", "down", "right");
  assert.equal(made.path, "/home/u/projects");
  await keys(made, "down", "down");
  const row = made.rows()[made.selected];
  assert.ok(row?.kind === "dir" && row.label === "secret");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(made.rows()[made.selected]?.kind === "dir" && (made.rows()[made.selected] as { denied: boolean }).denied, true);
  await keys(made, "right", "enter");
  assert.equal(made.path, "/home/u/projects", "it does not open");
  assert.deepEqual(created, [], "no session starts in it");
});

test("Esc cancels; ← in the recent list does nothing", async () => {
  const { choice: made, cancelled } = choice();
  await made.start();
  await keys(made, "left");
  assert.equal(made.mode, "recent");
  await keys(made, "escape");
  assert.equal(cancelled(), true);
});
