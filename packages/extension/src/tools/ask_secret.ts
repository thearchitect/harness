/**
 * ask_secret: the operator types a secret into a masked `secret` interaction; the value never
 * reaches the model (secrets.ts keeps it for the session and masks tool results). The model moves
 * it into cage, or the program that keeps it, itself when it must outlive the session, without
 * reading it. The dialog says what the secret is, what for, where to get it and where it is kept
 * (every field required: an empty one opens no dialog); the operator answers like a gate: the value
 * with a comment, No with a comment (the work goes on with it), or Stop (the run ends).
 */

import type { ExtensionAPI, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { secretValueProblem } from "#protocol/interactions.ts";
import type { Interactions } from "../host.ts";
import { SECRET_MASK, secretNameProblem, sessionSecrets } from "./secrets.ts";

export function registerAskSecret(pi: ExtensionAPI, interactions: Interactions): void {
  pi.registerTool({
    name: "ask_secret",
    label: "Ask secret",
    description: [
      "Ask the operator for a secret (a token, a password, an API key) in a masked dialog.",
      "The dialog shows what you write in `what`, `purpose`, `source` and `kept`: write each fully, so the operator can decide without asking you back.",
      "The value never reaches you: it is kept in memory for this session only (lost when the agent exits),",
      "every bash command of the session gets it as the environment variable `name`,",
      `and tool results show it as ${SECRET_MASK}. Works in PLAN and BUILD: nothing is written to disk.`,
      "The operator answers in one of three ways: saves the value (maybe with a comment), declines with a comment (go on with the work as the comment says), or stops the run.",
    ].join(" "),
    promptSnippet: "Get a secret from the operator into a bash environment variable without seeing it",
    // one rule of the prompt: its points nested under its heading, as the prompt's own rules are
    promptGuidelines: [
      [
        "Secrets:",
        "When you plan work that needs a secret only the operator has (a proxy's address with its token, a password, an API key), list it in the plan: its variable name, what it is, what it is for, where to get it, where it will be kept. The operator agrees to it with the plan.",
        'When the work needs it, call ask_secret at once: the agreed plan is the operator\'s consent, and no second "yes" is needed.',
        "If the work needs a secret the agreed plan did not list, first say in chat which secret and why, then call ask_secret.",
        "Never ask for a secret for work the operator did not ask for. Never ask for a secret's value in chat.",
        "Use a secret only as `$NAME` inside bash commands; never print it.",
        "When it must outlive the session, store it without reading it: give it to the program that keeps it (`printf '%s' \"$NAME\" | harness hub proxy on --stdin`), or to cage (`printf '%s' \"$NAME\" | cage set -stdin <ref> NAME`, the cage skill).",
      ].join("\n  - "),
    ],
    parameters: Type.Object({
      name: Type.String({ description: "The environment variable for bash commands: A-Z, 0-9 and _, e.g. GITHUB_TOKEN" }),
      what: Type.String({ description: "What the secret is, e.g. \"A GitHub token with the repo scope\"" }),
      purpose: Type.String({ description: "What you need it for and where it will go, e.g. \"To push this branch: git gets it through GH_TOKEN for one command\"" }),
      source: Type.String({ description: "Where the operator gets it, e.g. \"github.com → Settings → Developer settings → Tokens\"" }),
      kept: Type.String({ description: "Where it stays afterwards, e.g. \"Only in this session's memory\" or \"In the hub's settings, through harness hub proxy on --stdin\"" }),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, openWorldHint: false },
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const nameProblem = secretNameProblem(params.name);
      const empty = (["what", "purpose", "source", "kept"] as const).find((field) => params[field].trim() === "");
      if (nameProblem !== undefined) {
        throw new Error(nameProblem);
      } else if (empty !== undefined) {
        throw new Error(`Not asked: \`${empty}\` is empty. Write what, purpose, source and kept fully: the operator decides from them alone.`);
      } else {
        const sessionId = ctx.sessionManager.getSessionId();
        const answer = await interactions.ask(
          "secret",
          { name: params.name, what: params.what.trim(), purpose: params.purpose.trim(), source: params.source.trim(), kept: params.kept.trim(), replaces: sessionSecrets.has(sessionId, params.name) },
          { signal, toolCallId },
        );
        const comment = answer !== undefined && answer.comment !== undefined && answer.comment.trim() !== "" ? answer.comment.trim() : undefined;
        if (answer === undefined || ("cancelled" in answer && answer.stop === true)) {
          // Stop, or the interaction closed unanswered: the run ends, as after a gate's Stop
          return {
            content: [{ type: "text", text: `The operator stopped the run at the secret $${params.name}.${comment !== undefined ? ` The operator adds: ${comment}` : ""}` }],
            details: { name: params.name, outcome: "stopped" },
            isError: true,
            terminate: true,
          };
        } else if ("cancelled" in answer) {
          return {
            content: [{ type: "text", text: `The operator declined to enter the secret $${params.name}${comment !== undefined ? `: ${comment}` : "."} Go on with the work as the operator says.` }],
            details: { name: params.name, outcome: "declined" },
            isError: true,
          };
        } else {
          const valueProblem = secretValueProblem(answer.value);
          if (valueProblem !== undefined) {
            throw new Error(`The operator's value was refused: ${valueProblem}`);
          } else {
            sessionSecrets.set(sessionId, params.name, answer.value);
            return {
              content: [{
                type: "text",
                text: `Stored as $${params.name} for bash commands of this session (memory only, lost when the agent exits). Tool results show it as ${SECRET_MASK}.${comment !== undefined ? ` The operator adds: ${comment}` : ""}`,
              }],
              details: { name: params.name, outcome: "stored" },
            };
          }
        }
      }
    },
  });

  // Every tool result, nested ones included, reaches the model and the session with the session's secrets masked.
  pi.on("tool_result", (event, ctx): ToolResultEventResult | undefined => {
    const masked = sessionSecrets.mask(ctx.sessionManager.getSessionId(), {
      content: event.content,
      structuredContent: event.structuredContent,
      details: event.details,
    });
    if (masked.changed) {
      return masked.value;
    } else {
      return undefined; // no secret in this result
    }
  });
}
