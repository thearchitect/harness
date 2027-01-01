// A session forked into another folder (docs/operations/sessions.md, "Moving a project"): the
// library's own fork (session_fork: SessionManager.forkFrom, as `pi --fork`) — a new session with
// the whole history, its parent the original, which stays byte for byte. Its first start there tells
// the model, once, where the history's paths were; a fork into its own folder tells nothing. /fork
// in a window makes a copy: a new tab `‹name› fork` right after the original, which stays with its
// draft. A stored session whose folder is gone does not start (folder_gone): the folder choice opens
// for it, and the fork takes its tab's place with its draft. A subagent's session is marked as one:
// its folder stays out of the history of folders, an operator's fork of it does not.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";
import { RequestError } from "#client/connection.ts";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { cwdSessionsDir } from "#protocol/layout.ts";
import { createStand, nextRecord, type Stand } from "#testkit/stand/stand.ts";
import { until } from "#testkit/wait.ts";

const MOVED = "This session was forked from a session in";

const stands: Stand[] = [];
const clients: ClientModel[] = [];
after(async () => {
  for (const client of clients) {
    client.dispose();
  }
  for (const stand of stands) {
    await stand.down();
  }
});

/** A folder beside the stand's project. */
function folder(stand: Stand, name: string): string {
  const path = join(dirname(stand.project), name);
  mkdirSync(path, { recursive: true });
  return path;
}

type Client = Awaited<ReturnType<Stand["connect"]>>;

/** An agent on a session (a stored one, or a new one in `cwd`) that answers one message; its session file. */
async function talk(stand: Stand, client: Client, start: { sessionFile: string } | { cwd: string }, text: string): Promise<{ agent: string; sessionFile: string; request: string }> {
  const { agent } = await client.request("agent_start", start);
  await client.request("agent_attach", { agent: agent.id, level: "full" });
  stand.script([{ text: `answer to ${text}` }]);
  const before = stand.requests().length;
  const end = nextRecord(client, agent.id, (record) => record.type === "agent_end");
  await client.call(agent.id, { type: "harness_prompt", text, mode: "plan" });
  await end;
  const { agents } = await client.request("agents_list", {});
  const sessionFile = agents.find((candidate) => candidate.id === agent.id)?.sessionFile ?? "";
  return { agent: agent.id, sessionFile, request: JSON.stringify(stand.requests().slice(before).at(-1)) };
}

const told = (request: string): number => request.split(MOVED).length - 1;

describe("a session forked into another folder", () => {
  test("the library's fork: whole history, its parent the original kept as it was; the model told once where the history's paths were", async () => {
    const stand = await createStand();
    stands.push(stand);
    const client = await stand.connect();
    const original = await talk(stand, client, { cwd: stand.project }, "first message");
    await client.request("agent_close", { agent: original.agent });
    const before = readFileSync(original.sessionFile, "utf8");

    const moved = folder(stand, "moved");
    const fork = await client.request("session_fork", { sessionFile: original.sessionFile, cwd: moved });
    assert.equal(fork.cwd, moved);
    assert.equal(dirname(fork.sessionFile), cwdSessionsDir(stand.layout.sessions, moved), "in the new folder's sessions");
    const header = JSON.parse(readFileSync(fork.sessionFile, "utf8").split("\n")[0] ?? "{}") as { id: string; cwd: string; parentSession: string };
    assert.deepEqual([header.id, header.cwd, header.parentSession], [fork.sessionId, moved, original.sessionFile]);
    assert.match(readFileSync(fork.sessionFile, "utf8"), /first message/, "the whole history");
    assert.equal(readFileSync(original.sessionFile, "utf8"), before, "the original as it was");

    // its first message: the model learns where the history's paths were (that folder still there)
    const first = await talk(stand, client, { sessionFile: fork.sessionFile }, "in the new place");
    assert.equal(told(first.request), 1);
    assert.ok(first.request.includes(`${MOVED} ${stand.project} (that folder still exists: it is another copy)`), first.request);
    assert.ok(first.request.includes(`never change files under ${stand.project}`));
    // started again: told already
    await client.request("agent_close", { agent: first.agent });
    assert.equal(told((await talk(stand, client, { sessionFile: fork.sessionFile }, "once more")).request), 1, "the one message, in the history");

    // a fork of the fork into a third folder: told of the second folder
    const third = folder(stand, "third");
    const again = await client.request("session_fork", { sessionFile: fork.sessionFile, cwd: third });
    const told3 = await talk(stand, client, { sessionFile: again.sessionFile }, "third place");
    assert.ok(told3.request.includes(`${MOVED} ${moved}`), told3.request);

    // into its own folder: nothing to tell
    const same = await client.request("session_fork", { sessionFile: original.sessionFile, cwd: stand.project });
    assert.equal(told((await talk(stand, client, { sessionFile: same.sessionFile }, "same place")).request), 0);
  });

  test("a stored session whose folder is gone does not start; forking into a folder that is not there is refused", async () => {
    const stand = await createStand();
    stands.push(stand);
    const client = await stand.connect();
    const gone = folder(stand, "gone");
    const session = await talk(stand, client, { cwd: gone }, "before it went");
    await client.request("agent_close", { agent: session.agent });
    rmSync(gone, { recursive: true });

    await assert.rejects(client.request("agent_start", { sessionFile: session.sessionFile }), (error: unknown) => error instanceof RequestError && error.code === "folder_gone" && error.message.includes(gone));
    await assert.rejects(client.request("session_fork", { sessionFile: session.sessionFile, cwd: join(stand.project, "nowhere") }), (error: unknown) => error instanceof RequestError && error.code === "not_found");
    await assert.rejects(client.request("session_fork", { sessionFile: "/etc/passwd.jsonl", cwd: stand.project }), (error: unknown) => error instanceof RequestError && error.code === "forbidden");

    // forked out of the gone folder: that folder no longer exists, the model is told so
    const fork = await client.request("session_fork", { sessionFile: session.sessionFile, cwd: stand.project });
    const first = await talk(stand, client, { sessionFile: fork.sessionFile }, "here now");
    assert.ok(first.request.includes(`${MOVED} ${gone} (that folder no longer exists)`), first.request);
    assert.ok(!first.request.includes("never change files under"));
  });
});

/** The window's folder choice, as its main zone shows it. */
const choiceOf = (workbench: Workbench) => {
  const main = workbench.screen(120, { mode: "plan" }).zones.main;
  return main.kind === "newSession" ? main.choice : undefined;
};

describe("/fork in the window", () => {
  /** Chooses `path` among the rows the choice shows (recent folders, or a folder's own). */
  const chooseFolder = async (workbench: Workbench, path: string): Promise<void> => {
    const choice = choiceOf(workbench);
    assert.ok(choice !== undefined, "the folder choice is open");
    await until(() => choice.rows().some((row) => row.kind === "dir" && row.path === path), `${path} among the folders shown`);
    const index = choice.rows().findIndex((row) => row.kind === "dir" && row.path === path);
    while (choice.selected !== index) {
      await choice.key(choice.selected < index ? "down" : "up");
    }
    await choice.key("enter");
  };

  test("/fork copies the session: its folder chosen at once, the copy `‹name› fork` right after the original, which keeps its draft; ← chooses another folder; a gone folder's fork takes its tab with its draft", async () => {
    const stand = await createStand();
    stands.push(stand);
    const client = new ClientModel(memoryStore());
    clients.push(client);
    await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
    const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });

    // a session in another folder makes it a recent one
    const elsewhere = folder(stand, "elsewhere");
    await workbench.newTab("local", elsewhere);
    stand.script([{ text: "elsewhere answered" }]);
    await workbench.prompt("elsewhere", "plan");
    await until(() => JSON.stringify(client.full.get(`local/${workbench.activeTab()?.agent?.id ?? ""}`)?.items ?? []).includes("elsewhere answered"), "answered");

    await workbench.newTab("local", stand.project);
    stand.script([{ text: "original answered" }]);
    await workbench.prompt("the original", "plan");
    // its run ended, not only its answer shown: /fork waits for an idle session
    await until(() => {
      const model = client.full.get(`local/${workbench.activeTab()?.agent?.id ?? ""}`);
      return JSON.stringify(model?.items ?? []).includes("original answered") && model?.running === false;
    }, "answered, its run ended");
    const original = workbench.activeTab();
    assert.ok(original !== undefined);
    workbench.setDraft(original, "half written");
    await workbench.flushDrafts();
    const name = original.title;
    const position = (sessionId: string | undefined): number => workbench.tabs().findIndex((tab) => tab.sessionId === sessionId);

    // a copy in its own folder: the choice opens on it, · this folder chosen, Enter copies there
    await workbench.clientCommand("/fork", () => undefined);
    const choice = choiceOf(workbench);
    await until(() => choice?.path === stand.project && choice.rows()[choice.selected]?.kind === "here", "the choice in the session's folder, · this folder chosen");
    assert.equal(choice?.title().startsWith(`Copy ${name} to`), true, choice?.title());
    await choice?.key("enter");
    await until(() => workbench.activeTab()?.sessionId !== original.sessionId && workbench.activeTab()?.agent !== undefined, "the copy's tab, its agent up");
    const copy = workbench.activeTab();
    assert.equal(copy?.cwd, stand.project);
    assert.equal(position(copy?.sessionId), position(original.sessionId) + 1, "right after the original");
    await until(() => workbench.activeTab()?.title === `${name} fork`, "named ‹name› fork");
    const kept = workbench.tabs().find((tab) => tab.sessionId === original.sessionId);
    assert.ok(kept !== undefined, "the original stays");
    assert.equal(workbench.draftText(kept), "half written", "with its draft");
    assert.equal(workbench.draftText(copy ?? kept), "", "the copy starts with an empty field");
    assert.match(readFileSync(copy?.agent?.sessionFile ?? "", "utf8"), /original answered/, "the whole history");

    // a copy in another folder: ← goes up, the folder beside is chosen
    await workbench.activate(position(original.sessionId));
    await workbench.clientCommand("/fork", () => undefined);
    const other = choiceOf(workbench);
    await until(() => other?.path === stand.project, "the choice in the session's folder");
    await other?.key("left");
    await chooseFolder(workbench, elsewhere);
    await until(() => workbench.activeTab()?.cwd === elsewhere && workbench.activeTab()?.agent !== undefined, "the copy's tab elsewhere, its agent up");
    const fork = workbench.activeTab();
    assert.equal(position(fork?.sessionId), position(original.sessionId) + 1, "right after the original");
    assert.ok(workbench.tabs().some((tab) => tab.sessionId === original.sessionId), "the original stays");
    workbench.setDraft(fork ?? original, "in the copy");
    await workbench.flushDrafts();

    // its folder gone: activating its tab opens the choice for a fork that takes its place
    const forkFile = fork?.agent?.sessionFile ?? "";
    const count = workbench.tabs().length;
    await client.connection("local").request("agent_close", { agent: fork?.agent?.id ?? "" });
    await until(() => workbench.activeTab()?.agent === undefined, "its agent stopped");
    rmSync(elsewhere, { recursive: true });
    await workbench.activate(workbench.tabs().findIndex((tab) => tab.sessionId === fork?.sessionId));
    await until(() => (choiceOf(workbench)?.title() ?? "").startsWith(`${elsewhere} is gone: fork`), "the choice for a fork");
    await chooseFolder(workbench, stand.project);
    await until(() => workbench.activeTab()?.cwd === stand.project && workbench.activeTab()?.sessionId !== fork?.sessionId && workbench.activeTab()?.agent !== undefined, "forked back here");
    assert.ok(forkFile !== "");
    assert.equal(workbench.tabs().length, count, "in its tab's place");
    assert.ok(!workbench.tabs().some((tab) => tab.sessionId === fork?.sessionId), "the gone one's tab replaced");
    assert.equal(workbench.draftText(workbench.activeTab() ?? original), "in the copy", "its draft came along");
  });
});

describe("subagents' folders", () => {
  test("a subagent's session is marked as one: its folder, and a forked subagent's, stay out of the history of folders; the operator's forks, of a subagent's session too, are in it", async () => {
    const stand = await createStand();
    stands.push(stand);
    const client = new ClientModel(memoryStore());
    clients.push(client);
    await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
    const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
    const tree = folder(stand, "agent-tree");
    const forkedTree = folder(stand, "agent-fork");

    await workbench.newTab("local", stand.project);
    const main = workbench.activeTab();
    const model = () => client.full.get(`local/${main?.agent?.id ?? ""}`);
    const answered = (text: string) => () => JSON.stringify(model()?.items ?? []).includes(text) && model()?.running === false;
    const task = (name: string, args: Record<string, unknown>) => ({ name: "task_start", args: { session: { subagent: true, name, prompt: "Map it.", mode: "build", expected_seconds: 3600, ...args } } });
    stand.script([
      { toolCalls: [task("mapper", { cwd: tree })] },
      { text: "delegated" },
      // its end held until the agent's run is over: it then wakes a run of its own
      { agent: "mapper", text: "mapped the tree", until: "mapper delegated" },
      { text: "mapper reported", on: "event" },
    ]);
    await workbench.prompt("map the tree", "build");
    await until(answered("delegated"), "the agent's run over");
    stand.open("mapper delegated");
    await until(answered("mapper reported"), "mapper's report read");
    stand.script([
      { toolCalls: [task("surveyor", { cwd: forkedTree, forked_from: "mapper" })] },
      { text: "forking" },
      { agent: "surveyor", text: "surveyed the tree", until: "surveyor forked" },
      { text: "surveyor reported", on: "event" },
    ]);
    await workbench.prompt("fork mapper", "build");
    await until(answered("forking"), "the agent's run over");
    stand.open("surveyor forked");
    await until(answered("surveyor reported"), "surveyor's report read");

    // mapper's session: marked, its first harness entry, with its name, the agent's session and its own id
    const connection = client.connection("local");
    const { sessions } = await connection.request("sessions_list", {});
    const mapper = sessions.find((session) => session.cwd === tree);
    assert.ok(mapper !== undefined, "mapper's session listed");
    assert.equal(mapper.subagent, true);
    assert.equal(sessions.find((session) => session.cwd === forkedTree)?.subagent, true, "the forked subagent's session is its own subagent's");
    const entries = readFileSync(mapper.path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { type: string; customType?: string; data?: unknown });
    const first = entries.find((entry) => entry.type === "custom" && entry.customType?.startsWith("harness-") === true);
    assert.deepEqual(first, { ...first, customType: "harness-subagent", data: { v: 1, name: "mapper", parent: main?.agent?.sessionFile, session: mapper.id } });

    // the operator's forks: of the main session, and of mapper's
    const forked = folder(stand, "forked");
    const copied = folder(stand, "copied");
    await connection.request("session_fork", { sessionFile: main?.agent?.sessionFile ?? "", cwd: forked });
    await connection.request("session_fork", { sessionFile: mapper.path, cwd: copied });

    workbench.openNewSession("local");
    const choice = choiceOf(workbench);
    assert.ok(choice !== undefined, "the folder choice is open");
    const shown = (): string[] => choice.rows().flatMap((row) => (row.kind === "dir" ? [row.path] : []));
    await until(() => shown().includes(stand.project), "the recent folders shown");
    assert.deepEqual([forked, copied].filter((path) => !shown().includes(path)), [], "the operator's forks are in the history");
    assert.deepEqual([tree, forkedTree].filter((path) => shown().includes(path)), [], "subagents' folders are not");
  });
});
