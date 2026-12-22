/**
 * harness - Anthropic's thinking titles (the hub's setting `agents.thinkingTitles`, off by default):
 * short lines on what Claude works on, sent while it thinks, in place of the summary of its
 * thinking. Claude 5.6 sends a summary only once the thinking is over, and the two exclude each
 * other. What the model itself reads back in later turns is the block's signature, the same either way.
 * https://platform.claude.com/docs/en/build-with-claude/thinking/titles
 */

const TITLES_BETA = "thinking-display-titles-2026-12-01";

type ThinkingRequest = { thinking?: { type?: string }; betas?: string[] };

/** The request asking for titles; undefined when it asks for no thinking: it goes as it is. */
export function withThinkingTitles(payload: unknown): ThinkingRequest | undefined {
  const request = payload as ThinkingRequest;
  const thinks = request.thinking?.type === "adaptive" || request.thinking?.type === "enabled";

  if (thinks) {
    return {
      ...request,
      thinking: { ...request.thinking, display: "titles" } as ThinkingRequest["thinking"],
      betas: [...(request.betas ?? []), TITLES_BETA],
    };
  } else {
    return undefined;
  }
}
