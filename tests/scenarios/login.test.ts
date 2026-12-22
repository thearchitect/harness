// Logging in to a provider from a client (plan 5.6, the agent's half of /login): the login runs on
// the hub, each step reaches the operator as a `login` interaction, the key lands in the hub user's
// auth.json; cancelling fails the login with its reason; back from the first step ends it with back.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentModel } from "#client/model/agent-model.ts";
import type { LoginProvider, MagicContextView } from "#protocol/hap.ts";
import { defineScenario, runScenario } from "#testkit/scenario/scenario.ts";

function until(model: AgentModel, condition: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (condition()) {
        resolve();
      } else {
        // not yet
      }
    };
    model.onChange(check);
    check();
  });
}

export const scenario = defineScenario({
  name: "login",
  clients: { raw: { kind: "raw" } },
  steps: [
    {
      name: "an API key login asks for the key and stores it on the hub",
      async run({ stand, clients: { raw }, memo }) {
        const { agent } = await raw.api.request("agent_start", { cwd: stand.project });
        const model = await raw.client.follow(raw.hub, agent.id);
        memo.agent = agent.id;
        memo.model = model;
        const { providers } = await raw.api.call<{ providers: LoginProvider[] }>(agent.id, { type: "harness_login_providers" });
        const openai = providers.find((provider) => provider.id === "openai" && provider.authType === "api_key");
        assert.ok(openai !== undefined, providers.map((provider) => `${provider.id}:${provider.authType}`).join(" "));
        assert.equal(openai.configured, false);

        // magic-context's historian had no model: with nobody signed in, it has the junior one of the key in the
        // environment (the stand's ANTHROPIC_API_KEY); taken away here, the login gives one again
        const historian = async (): Promise<unknown[]> => {
          const { historian: shown } = await raw.api.call<MagicContextView>(agent.id, { type: "harness_mc_get" });
          return [shown.ref, shown.thinking, shown.source];
        };
        assert.deepEqual(await historian(), ["anthropic/haiku", "low", "user"]);
        writeFileSync(join(stand.env.XDG_CONFIG_HOME ?? "", "cortexkit", "magic-context.jsonc"), "{}");

        const done = raw.api.call(agent.id, { type: "harness_login", provider: "openai", authType: "api_key" });
        await until(model, () => model.interactions.some((request) => request.kind === "login" && request.payload.prompt?.type === "secret"));
        const prompt = model.interactions.find((request) => request.kind === "login");
        assert.match(prompt?.kind === "login" ? prompt.payload.title : "", /Log in to /);
        await raw.api.call(agent.id, { type: "harness_interaction_response", interactionId: prompt?.id ?? "", answer: { value: "sk-test-login-key" } });
        await done;

        const auth = JSON.parse(readFileSync(join(stand.layout.agent, "auth.json"), "utf8")) as Record<string, { key?: string }>;
        assert.equal(auth.openai?.key, "sk-test-login-key");
        // a provider signed in to comes before a key of the environment
        assert.deepEqual(await historian(), ["openai/luna", "low", "user"]);
        const after = await raw.api.call<{ providers: LoginProvider[] }>(agent.id, { type: "harness_login_providers" });
        assert.equal(after.providers.find((provider) => provider.id === "openai" && provider.authType === "api_key")?.configured, true);
      },
    },
    {
      name: "a cancelled prompt fails the login; logout removes a login",
      async run({ stand, clients: { raw }, memo }) {
        const agent = memo.agent as string;
        const model = memo.model as AgentModel;
        const done = raw.api.call(agent, { type: "harness_login", provider: "openai", authType: "api_key" });
        await until(model, () => model.interactions.some((request) => request.kind === "login"));
        const prompt = model.interactions.find((request) => request.kind === "login");
        await raw.api.call(agent, { type: "harness_interaction_response", interactionId: prompt?.id ?? "", answer: { cancelled: true } });
        await assert.rejects(done, /cancelled/i);

        const back = raw.api.call<{ back?: true }>(agent, { type: "harness_login", provider: "openai", authType: "api_key" });
        await until(model, () => model.interactions.some((request) => request.kind === "login"));
        const first = model.interactions.find((request) => request.kind === "login");
        await raw.api.call(agent, { type: "harness_interaction_response", interactionId: first?.id ?? "", answer: { back: true } });
        assert.deepEqual(await back, { back: true });

        await raw.api.call(agent, { type: "harness_logout", provider: "openai" });
        const auth = JSON.parse(readFileSync(join(stand.layout.agent, "auth.json"), "utf8")) as Record<string, unknown>;
        assert.equal(auth.openai, undefined);
      },
    },
  ],
});

runScenario(scenario);
