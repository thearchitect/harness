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
import { registerOwnTool } from "../core/tool-texts.ts";

export function registerAskSecret(pi: ExtensionAPI, interactions: Interactions): void {
  registerOwnTool(pi, {
    name: "ask_secret",
    label: "Ask secret",
    parameters: Type.Object({
      name: Type.String(),
      what: Type.String(),
      purpose: Type.String(),
      source: Type.String(),
      kept: Type.String(),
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
  }, { SECRET_MASK });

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
