// The live check of the claude-code provider against the real Claude Code of this machine, with its
// user's login: a session on claude-code/sonnet — Claude calls harness's bash, pi runs it and hands
// the result back, Claude answers with it; the next prompt goes on in the same Claude session; an
// abort stops Claude's turn and the session goes on; thinking comes as text; another model in
// between cuts Claude's session back to its last turn, and Claude still has the whole conversation.
// Not part of `nix flake check` (it needs the subscription and the network):
//
//   HARNESS_LIVE_CLAUDE=$(command -v claude) node --test tests/live/claude-code.live.ts

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { AgentModel } from "#client/model/agent-model.ts";
import { RawDriver } from "#testkit/drivers/raw.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

const CLAUDE = process.env.HARNESS_LIVE_CLAUDE;

function until(model: AgentModel, condition: () => boolean, what: string, ms = 180_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
    const check = (): void => {
      if (condition()) {
        clearTimeout(timer);
        resolve();
      } else {
        // not yet
      }
    };
    model.onChange(check);
    check();
  });
}

/** The session's assistant messages that ended (not the one being written). */
function answers(model: AgentModel): { text: string; stopReason?: string }[] {
  return model.items.flatMap((item) =>
    item.kind === "message" && item.message.role === "assistant"
      ? [{ text: JSON.stringify(item.message.content), stopReason: (item.message as { stopReason?: string }).stopReason }]
      : [],
  );
}

/** What went wrong: the latest items and the agents' logs (the stand is gone after). */
function evidence(stand: Stand, model: AgentModel | undefined): string {
  const logs = join(stand.dataDir, "log", "agents");
  const files = existsSync(logs) ? readdirSync(logs) : [];
  return [`items: ${JSON.stringify(model?.items.slice(-4) ?? []).slice(0, 3000)}`, ...files.map((file) => `--- ${file}\n${readFileSync(join(logs, file), "utf8").slice(-6000)}`)].join("\n");
}

async function run(stand: Stand, follow: (model: AgentModel) => void): Promise<void> {
  const raw = await RawDriver.open(() => stand.connect());
  const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
  const model = await raw.client.follow(raw.hub, agent.id);
  follow(model);
  const call = (record: object): Promise<unknown> => raw.api.call(agent.id, record as never);
  await call({ type: "harness_set", model: "claude-code/sonnet:low" });
  await until(model, () => model.session?.model?.provider === "claude-code", "the claude-code model");

  // 1: harness's bash, run by pi, its output back to Claude
  await call({ type: "harness_prompt", text: "Run `echo bridged-$((6*7))` with the bash tool, then reply with its output only.", mode: "build" });
  await until(model, () => answers(model).some((answer) => answer.stopReason === "stop" && answer.text.includes("bridged-42")), "Claude's answer with the output");
  assert.ok(model.items.some((item) => item.kind === "message" && item.message.role === "toolResult" && JSON.stringify(item.message.content).includes("bridged-42")), "pi ran the call");
  assert.equal(stand.claudeStarts().length, 0, "the stand's Claude (the emulated API) was not used");

  // 2: the same Claude session remembers
  const before = answers(model).length;
  await call({ type: "harness_prompt", text: "What number did the command print? Reply with the number only.", mode: "build" });
  await until(model, () => answers(model).length > before && answers(model).at(-1)?.stopReason === "stop", "the second answer");
  assert.match(answers(model).at(-1)?.text ?? "", /42/);

  // 3: an abort stops Claude's turn; the session goes on
  await call({ type: "harness_prompt", text: "Count from 1 to 3000, one number per line, without tools.", mode: "build" });
  await until(model, () => JSON.stringify(model.streaming?.content ?? "").includes("\\n20\\n"), "Claude writing");
  await call({ type: "abort" });
  await until(model, () => answers(model).at(-1)?.stopReason === "aborted", "the abort");
  await call({ type: "harness_prompt", text: "Reply with the single word: back.", mode: "build" });
  await until(model, () => answers(model).at(-1)?.stopReason === "stop" && /back/i.test(answers(model).at(-1)?.text ?? ""), "the answer after the abort");

  // 4: thinking comes as text (summarized), not as an empty or redacted block
  // (Claude thinks when it decides to: a question it reasons about, on opus)
  await call({ type: "harness_set", model: "claude-code/opus:high" });
  await until(model, () => model.session?.thinkingLevel === "high" && model.session.model?.id.includes("opus") === true, "opus at the high thinking level");
  const thought = answers(model).length;
  await call({
    type: "harness_prompt",
    text: "Solve carefully, reasoning before answering, without tools: a bat and a ball cost 1.10 in total; the bat costs 1.00 more than the ball. How much is the ball, and how many primes are below 60? Reply with the two numbers only.",
    mode: "build",
  });
  await until(model, () => answers(model).length > thought && answers(model).at(-1)?.stopReason === "stop", "the thought-through answer");
  const thinking = model.items.findLast((item) => item.kind === "message" && item.message.role === "assistant");
  const blocks = (thinking?.kind === "message" ? thinking.message.content : []) as { type: string; thinking?: string; redacted?: boolean }[];
  assert.ok(blocks.some((block) => block.type === "thinking" && (block.thinking ?? "").trim() !== "" && block.redacted !== true), `thinking as text: ${JSON.stringify(blocks).slice(0, 400)}`);

  // 5: another model in between: Claude's session is cut back to its last turn, and still has what came before
  await call({ type: "set_model", provider: "scenario", modelId: "scripted" });
  stand.script([{ text: "The other model says: the colour is teal." }]);
  const between = answers(model).length;
  await call({ type: "harness_prompt", text: "What colour?", mode: "build" });
  await until(model, () => answers(model).length > between, "the other model's answer");
  await call({ type: "harness_set", model: "claude-code/sonnet:low" });
  await until(model, () => model.session?.model?.provider === "claude-code", "back on Claude Code");
  const cut = answers(model).length;
  await call({ type: "harness_prompt", text: "Reply with two words only: the number the bash command printed at the start, then the colour the other model named.", mode: "build" });
  await until(model, () => answers(model).length > cut && answers(model).at(-1)?.stopReason === "stop", "the answer after the cut");
  assert.match(answers(model).at(-1)?.text ?? "", /42[\s\S]*teal/i, "Claude has its own turns and the other model's");
}

const stands: Stand[] = [];
after(async () => {
  for (const stand of stands) {
    await stand.down();
  }
});

test("the claude-code provider against the real Claude Code", { skip: CLAUDE === undefined ? "HARNESS_LIVE_CLAUDE is not set" : false }, async () => {
  const stand = await createStand({ claudeCommand: CLAUDE });
  stands.push(stand);
  let model: AgentModel | undefined;
  try {
    await run(stand, (followed) => {
      model = followed;
    });
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${evidence(stand, model)}`);
  }
});
