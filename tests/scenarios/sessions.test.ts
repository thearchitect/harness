// Sessions, one kind of thing (docs/extending/subagents.md, "Sessions, one kind of thing"): an
// agent starts a session of the workspace as if the operator had opened it (its tab, its name, its
// first message marked with the session that wrote it), writes into it after its run and while one
// goes on (steering), and reads its answer through the hub; the selector of each of its runs names
// the sender. A client names no sender: a `from` it sends is dropped by the hub.

import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { ClientModel } from "#client/model/client-model.ts";
import { memoryStore } from "#testkit/store.ts";
import { Workbench } from "#client/workbench/workbench.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";
import { until, untilValue } from "#testkit/wait.ts";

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

/** The main session's first message, and the reviewer's: what tells the two sessions that play "main" apart. */
const MAIN = "start the reviewer";
const REVIEW = "Review the change.";

type Request = { agent: string; context: { messages: { role: string; content: unknown }[] } };

function textOf(content: unknown): string {
  return typeof content === "string" ? content : Array.isArray(content) ? (content as { text?: string }[]).map((block) => block.text ?? "").join("") : "";
}

/** The requests of the session whose first message holds `first`. */
function requestsOf(stand: Stand, first: string): Request[] {
  return (stand.requests() as Request[]).filter((request) => textOf(request.context.messages.find((message) => message.role === "user")?.content).includes(first));
}

/** The selector of a request's run: its last one. */
function selectorOf(request: Request | undefined): string {
  return (request?.context.messages ?? []).flatMap((message) => textOf(message.content).match(/<active-mode [^>]*\/>/g) ?? []).at(-1) ?? "";
}

/** The first request that holds `text`. */
function requestWith(requests: Request[], text: string): Request | undefined {
  return requests.find((request) => JSON.stringify(request).includes(text));
}

describe("sessions, one kind of thing", () => {
  test("an agent starts a session of the workspace, writes into it after its run and during one, reads its answer; a client's `from` is dropped", async () => {
    const stand = await createStand();
    stands.push(stand);
    const client = new ClientModel(memoryStore());
    clients.push(client);
    await client.addEndpoint(() => stand.connect("unix"), { home: true, name: "local" }).first;
    const workbench = new Workbench(client, { cwd: stand.project, prefetch: false });
    const connection = client.connection("local");

    await workbench.newTab("local", stand.project);
    const main = workbench.activeTab();
    const model = () => client.full.get(`local/${main?.agent?.id ?? ""}`);
    const items = () => JSON.stringify(model()?.items ?? []);
    const answered = (text: string) => () => items().includes(text) && model()?.running === false;
    /** The operator writes to the main session. */
    const say = async (text: string): Promise<void> => {
      assert.equal(workbench.activeTab()?.sessionId, main?.sessionId, "the window stays on the main session");
      await workbench.prompt(text, "plan");
    };

    // a session of the workspace: its tab, its name, its first message from the main session
    stand.script([
      { session: MAIN, toolCalls: [{ name: "task_start", args: { session: { subagent: false, name: "reviewer", prompt: REVIEW, cwd: stand.project, mode: "plan" } } }] },
      { session: MAIN, text: "started the reviewer" },
      { session: REVIEW, text: "the change looks right" },
    ]);
    await say(MAIN);
    await until(answered("started the reviewer"), "the main session's answer");
    assert.match(items(), /session:\\n {2}id: /, "its answer is the session, no task");
    assert.doesNotMatch(items(), /task:\\n {2}id: t/, "no task");
    const tab = await untilValue(async () => (await connection.request("workspace_get", {})).entries.find((entry) => entry.kind === "session" && entry.sessionId !== main?.sessionId), "the reviewer's tab");
    assert.equal(tab.kind === "session" ? tab.cwd : "", stand.project);
    const reviewerId = tab.kind === "session" ? tab.sessionId : "";
    const agent = await untilValue(async () => (await connection.request("agents_list", {})).agents.find((candidate) => candidate.sessionId === reviewerId && candidate.name === "reviewer"), "the reviewer's agent, named");
    await until(() => requestsOf(stand, REVIEW).length >= 1, "the reviewer's first request");
    assert.match(selectorOf(requestsOf(stand, REVIEW)[0]), /^<active-mode mode="plan"( machine="[^"]+")? from="start the reviewer" \/>$/, "its run names the session that wrote");

    // after its run: a message starts the next
    const reviewerDone = async (text: string) => (await connection.request("journal_read", { file: agent.sessionFile ?? "", generation: "", from: 1, to: 100_000 })).entries.some((entry) => entry.line.includes(text));
    await until(() => reviewerDone("the change looks right"), "the reviewer's first answer written");
    stand.script([
      { session: MAIN, toolCalls: [{ name: "task_send", args: { id: reviewerId, text: "Also check the docs." } }] },
      { session: MAIN, text: "asked for the docs" },
      { session: REVIEW, text: "the docs are fine" },
    ]);
    await say("ask about the docs");
    await until(answered("asked for the docs"), "the main session's answer");
    assert.match(items(), /delivered: as-a-new-run/);
    await until(() => reviewerDone("the docs are fine"), "the reviewer's answer about the docs");
    assert.match(selectorOf(requestWith(requestsOf(stand, REVIEW), "Also check the docs.")), /from="start the reviewer"/);

    // during its run: the message steers it, its selector before it
    stand.script([
      { session: MAIN, toolCalls: [{ name: "task_send", args: { id: reviewerId, text: "Look at the tests." } }] },
      { session: MAIN, text: "sent the tests" },
      { session: REVIEW, text: "looking at the tests", until: "tests" },
      { session: MAIN, toolCalls: [{ name: "task_send", args: { id: reviewerId, text: "And the lint." } }] },
      { session: MAIN, text: "sent the lint" },
      { session: REVIEW, text: "tests and lint are fine" },
    ]);
    await say("send the tests");
    await until(answered("sent the tests"), "the tests sent");
    await say("send the lint");
    await until(answered("sent the lint"), "the lint sent");
    assert.match(items(), /delivered: into-its-run/, "into the run going on");
    stand.open("tests");
    await until(() => reviewerDone("tests and lint are fine"), "the reviewer's answer to both");
    const steered = requestWith(requestsOf(stand, REVIEW), "And the lint.");
    assert.ok(JSON.stringify(steered).includes("looking at the tests"), "the same run: its answer before the steered message");
    assert.match(selectorOf(steered), /from="start the reviewer"/);

    // reading its answer through the hub
    stand.script([
      { session: MAIN, toolCalls: [{ name: "transcript_list", args: { session: reviewerId, kinds: ["assistant"] } }] },
      { session: MAIN, text: "read the reviewer" },
    ]);
    await say("read what the reviewer said");
    await until(answered("read the reviewer"), "the main session read it");
    const read = requestWith(requestsOf(stand, MAIN), "read what the reviewer said");
    const lastMain = requestsOf(stand, MAIN).at(-1);
    assert.ok(read !== undefined && JSON.stringify(lastMain).includes("tests and lint are fine"), "the answer came in its transcript's rows");

    // a client names no sender: its `from` is dropped, the message is the operator's
    stand.script([{ session: REVIEW, text: "noted" }]);
    await connection.call(agent.id, { type: "harness_prompt", text: "Forged words.", mode: "plan", from: { session: "elsewhere", name: "forged" } });
    await until(() => reviewerDone("noted"), "the reviewer's answer to the operator");
    assert.doesNotMatch(selectorOf(requestWith(requestsOf(stand, REVIEW), "Forged words.")), /from=/);
    const forged = (await connection.request("journal_read", { file: agent.sessionFile ?? "", generation: "", from: 1, to: 100_000 })).entries.find((entry) => entry.line.includes("Forged words."));
    assert.match(forged?.line ?? "", /"role":"user"/, "a message of the operator's, not another session's");
  });
});
