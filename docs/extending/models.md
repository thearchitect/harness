# Model references

pi selects a model by its exact id ([models.md](../../pi/coding-agent/docs/models.md#select-a-model)).
harness also takes a reference without a version: `provider/<family | id>[:<thinking>]`, e.g.
`anthropic/opus:medium` or `openai-codex/sol`.

How a family resolves (`packages/protocol/src/model-ref.ts`, the same in agents and clients):

1. An exact id of the provider is taken as is.
2. Otherwise the candidates are the provider's models whose id has the family as a separate token
   (separators `-`, `.`, `/`); dated snapshots (`-YYYYMMDD`) are left out.
3. Candidates are grouped by their id without numeric tokens; the group with the fewest tokens wins
   (variants like `claude-opus-fast` stay out). Two such groups make the reference ambiguous.
4. In the group the highest version wins, compared as numbers: `[5,5] > [5] > [4,8]`.

A reference is what is kept, wherever a model is chosen; the exact model is derived from it each
time it is used, and an exact choice ends following it alike everywhere:

- **the session:** it records the reference (`harness-model-ref` entries). When it opens again the
  reference resolves again: if the catalog has a newer model of the family, or the old one is gone,
  the session moves to the new one and the transcript says so (`opus: claude-opus-5-5 →
  claude-opus-5-6`). A change of the thinking level (shift+tab) goes into the reference
  (`anthropic/opus:high`), so the session opens again with it;
- **new sessions:** `model` in `~/.harness/hub/defaults.json`, the default: a family's reference
  (followed) or an exact model, with its level. Only the operator changes it (ctrl+space in a model
  list); a home without one takes the first model chosen. Choosing a session's model, shift+tab
  and the lists' levels leave it;
- **the model lists** (ctrl+l, the panel's models): each model opens at the level a list last set it
  to (`modelLevels` in `defaults.json`, kept at once by ←/→), else a favorite at its pinned level,
  else at the current one; ←/→ on a favorite pin its new level too;
- **favorites** (pi's `enabledModels`): a reference is written as such (`anthropic/opus:high`) and
  resolved by these rules, not pi's fuzzy match. There is no next model (pi's ctrl+p): the list
  chooses;
- **a subagent:** the `model` its task names, else its agent's
  ([subagents.md](subagents.md#the-models-tools)), taken at each of its tasks;
- **magic-context's historian:** its file (`~/.harness/magic-context/magic-context.jsonc`) holds
  exact models only, in magic-context's own format; the reference is harness's
  (`~/.harness/hub/model-refs.json`), derived again when an agent starts, and dropped when the file
  holds another model (chosen there).

## The model list

ctrl+l (`/model`), and the panel's model row (the historian's),
open one list in both clients: Favorites and All (Tab; Favorites empty until a model is starred),
the default first among the favorites, the catalog's references first in All (`anthropic/opus →
claude-opus-5-5`). Every row has a mark (`◉` the default, `★` a favorite, `☆` not) and a thinking
level:

- **←/→** change the selected row's level, within the levels its model has (pi-ai's
  `getSupportedThinkingLevels`; `—` for a model without levels). A favorite starts at its pinned
  level, any other row at the current level (the session's, magic-context's) as
  the model takes it. Enter chooses the model with the level shown.
- **Space** (or a click on the star) adds the row to the favorites with its level pinned, or takes
  it out; a row taken out of Favorites keeps its place until the list changes. pi's glob patterns
  are written out as the models they name when the favorites change, as pi's `/scoped-models`
  saves them. Favorites the project's settings set are the project's: no Space. The default stays
  a favorite: Space leaves it.
- **ctrl+space** (alt+space) makes the row, at its level, the default of new sessions, and a
  favorite (unless the project's settings set them).
- **A click** on `‹` or `›` steps the level; on the row, chooses it.
- In this list ←/→ and Space never reach the filter (a model's id has no spaces); typing still filters.

Deviations from pi: harness resolves `enabledModels` itself (pi's fuzzy match would name another
model of a family than the reference does); new sessions start with harness's default
(`defaults.json`), not pi's last model; there is no cycling through models.

## Claude Code

The provider `claude-code` (`packages/extension/src/providers/claude-code/`) is the user's own
Claude Code on their Claude subscription as a model of pi: Anthropic's models of the catalog under
that provider, with their context windows, thinking levels and prices (the footer's cost is the API
equivalent), offered when `claude` is on PATH (`HARNESS_CLAUDE` names another). A session or a
subagent on `claude-code/opus:medium` runs as any: pi's loop, harness's tools, gates, modes, madness,
magic-context and compaction. Claude only writes the messages.

- **The process.** One Claude Code per session while it works: stopped after 5 idle minutes (no
  turn, no tool call waiting), its session resumed (`--resume`) by the next request; stdin closed,
  SIGTERM to its group, SIGKILL after 5 s when it closes; killed with an agent that exits however it
  exits. It runs headless with none of its own tools (`--tools ""`), harness's tools over MCP
  (`harness claude-bridge mcp`, a unix socket in `~/.harness/run` with a one-time token; a call
  waits as long as pi runs the tool: no idle cut), harness's system prompt in place of its own
  (`--system-prompt`, with one line saying the tools are `mcp__harness__<name>`), none of the
  user's or the project's Claude settings, hooks or plugins (`--setting-sources ""`,
  `disableAllHooks`), no compaction, instruction files, auto memory, git status, advisor or recap
  of its own, and no API key, API billing or model variables in its environment. Claude Code still
  adds a few lines of its own (its environment and account): a deviation from pi's "the prompt is
  the extension's".
- **A request.** Each request of pi's loop is one message of Claude. Claude's tool calls end it
  (`toolUse`); their MCP calls wait, matched by the tool use id Claude Code puts in their `_meta`,
  until pi has run the tools and its next request brings the results. The new user messages (the
  prompt, the mode's selector, steering) go to Claude's input as one message, as written
  (`client_composed`: an `@path` is text, not a file Claude reads; a leading `/` is no command of
  Claude's), images as images; a change of the tools reaches it as `list_changed`. Thinking comes
  as text (`--thinking-display summarized`); thinking off is `MAX_THINKING_TOKENS=0` (the models
  that always think still do). A change of model, thinking level (Claude's `--effort`) or system
  prompt starts the process again on the same Claude session (`--resume`).
- **Continuity.** The provider knows the messages Claude has (their fingerprints) and the ends of
  Claude's turns in its session (their entries' ids). A context that continues them goes on. One
  that leaves them (magic-context's changes, another branch, another model in between, a request
  again after a failed one) cuts Claude's session back to the end of its last turn the context
  still has (`--resume <id> --fork-session --resume-session-at=<entry>`, the dropped turn named by
  `--resume-drops-turn` when it is the only one; Claude refusing the cut makes it a new session) and
  gives it the rest — user messages as they are, anything else as text. A context with none of it
  starts a new Claude session with the context as text (the history in a `<conversation_history>`
  block, each message's images after it, no thinking, then the new user messages): a deviation
  from pi's stateless providers, paid with Claude's prompt cache for what is given as text. At the
  end of each run the branch records where Claude stands (`harness-claude-code` entries: its
  session, the messages it has, their digest); an agent that opens the session again resumes it
  forked (`--resume <id> --fork-session`) when the branch still matches.
- **Stops and limits.** An abort interrupts Claude's turn (SIGTERM when it does not answer in 5 s).
  Claude waits out the subscription's limit (`CLAUDE_CODE_RETRY_WATCHDOG`); a wait of a minute or
  more asks the operator (wait, or stop the run and choose another model). Before the first request
  Claude Code is checked: installed, at least `MIN_CLAUDE_VERSION`
  (`packages/extension/src/claude/launch.ts`), logged in with a Claude subscription (`claude auth
  login`, or a token of `claude setup-token`); a failure stops the run with the reason.
- **Another caller.** A request that comes while the session's turn runs (an extension calling the
  session's model meanwhile) gets a Claude session of its own, closed after it.
