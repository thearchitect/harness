# Texts for models

Everything harness says to a model follows this guide: the system prompt, tool descriptions and
parameters, tool answers and refusals, the bundle's skills. All of it but the answers and refusals
lives in one file, the instruction set (`packages/extension/src/instructions/instructions.yaml`):
the code declares tools and schemas without their texts and lays the set's onto them
(`core/tool-texts.ts`, `core/schema-texts.ts`); the set's header says what each part is. A model follows short, plain instructions best. Dense prose it reads
for the general sense, and it loses the conditions.

## Two kinds of rules

- **Working rules**: modes, runs, tasks, tools, output, files, questions and secrets, the operator's
  messages. They say what the model does and how the tools work. Write them in full: every
  condition, every exception, every limit, with nothing left for the model to guess. Missing words
  here make the model use a tool wrongly or not at all.
- **Engineering and architecture rules**: how to understand a system, how a change fits it, how
  code looks. They carry the essence of the work. Before a rule's text changes, its essence is
  written down in one sentence (what it protects, and against what) and agreed; the new text keeps
  that essence visible. Nothing is added to such a rule, and nothing is taken away.

## Language

- The wording is plain English at B1 level: simple grammar, common everyday words, no idioms,
  metaphors or wordplay.
- B1 is about the language only: grammar, sentence length, everyday words. It never lowers the
  content. The ideas stay as exact and as deep as they are: architecture, invariants, mechanisms,
  protocols, conditions, exceptions, trade-offs, every distinction the rule makes. Nothing is
  simplified, merged, rounded off or left out to make the text easier.
- Professional terms stay exact: process group, SIGTERM, rebase, idempotent, race, schema,
  migration, replica, the names of tools, protocols, files and settings. Never replace an exact
  term with a vaguer simple word. A term that matters and is not common gets one short plain
  sentence that says what it means here.
- One sentence, one idea. Sentences under about 20 words.
- Imperative for rules: "Start long commands with task_start", not "long commands are started
  with task_start".
- Verbs, not abstract nouns: "check the result before you use it", not "verification of the
  result precedes its use".
- No chains of clauses joined by `;` or `—`. Split them into points.
- One term for one thing, everywhere: the words of the glossary below. Never a synonym for variety.

## Structure

- A rule is a point in a list, under a short heading that names the topic. In `<rules>` the heading
  is the first line of the rule, and its points are nested under it (`  - `).
- What to do comes first; what not to do follows. A rule that forbids also says what is allowed.
- A reason, when it helps the model decide new cases, is one plain sentence: `Why: …`.
- Conditions are separate points: "If you are idle, …", "If a run in the same mode is going, …".
- A point that limits ("only …", "never …") is whole by itself: everything it allows is in the same
  point, never in the next one. A model reads points one by one.
- A word has one reading: "at once" can mean "right away" and "all together"; write the one meant.
- A rule lives where the model acts. The rule of a tool is in the tool's description and in its
  refusal, with the same words as in the system prompt.
- A refusal or error says three things: that nothing ran (or what happened), what was wrong, what to
  do instead.

## Examples

A model repeats what it sees. So:

- An example shows only the behavior we want, and only where the rule is misread without one.
- Forms that are not allowed are named in the rule (`| head`, `2>/dev/null`), never shown as whole
  commands.
- No "right / wrong" pairs.

## Length

Clarity is worth tokens: the system prompt is cached. Do not shorten a rule by packing it; drop
what the model does not need instead.

## Glossary

| Term | Meaning |
|---|---|
| operator | the person who works with the agent (never "user" in harness's own texts) |
| agent | a session the operator started |
| subagent | a session an agent started with `task_start` |
| run | the agent's work from a message of the operator or an event until it stops and waits; one mode for the whole run |
| turn | one reply of the model inside a run: text, tool calls, or both |
| end the run | reply without tool calls: the run stops and waits for the next message or event |
| task | a command or a subagent started with `task_start` |
| event | the message that tells a task's end, or an extension's news |
| mode | PLAN or BUILD: what a run may do; the operator chooses it |
| session workspace | the session's own directory (`{{WORKSPACE_TMP}}`): plans written down, notes, downloads, disposable copies |
| hub | the process that runs one user's sessions on one machine |

## What stays as it is

- The paragraph "Write beautiful code — …" of `engineering_principles`: kept word for word.
- Texts of other packages (magic-context's `<magic_context>`, pi's own parts): theirs.

## Changing a text

Each change keeps the meaning. Meaning is more than the topic of a rule: "explicitly", "only to",
"unless", a general ban before its list of cases, what a statement rests on (the code, not what is
said of it) are meaning, and a new form keeps each of them. Next to the change goes a table: every rule of the old text, one per
row, and the point of the new text that carries it. Nothing is lost; what is added is named. The
goldens (`tests/fixtures/system-prompt.golden.md`, `tests/fixtures/tools.golden.json`) show the
whole new text. A large change is compared by meaning with the text before it
(`harness-bench instructions compare <archive> <archive>`, docs/extending/bench.md) before it is
committed.

## Archives

A large change of the texts is kept beside them as an archive of the set before it, so a session can
still run on it and models can be compared on both: `instructions-<yyyy-mm-dd>[-<label>].yaml` in
`packages/extension/src/instructions/`. An archive is taken only when the operator decides so, and
never changed afterwards (its `meta.sha256` is the hash of its texts; `harness-bench instructions
check` and the tests check it). What an archive lacks, a tool added after it, is the current set's
when it is used, and named (`meta.filled`); a section of the prompt it lacks is not added.

In the development shell:

- `harness-bench instructions archive --why <text> [--label <label>]`: the current set, under
  today's date.
- `harness-bench instructions import <commit> --why <text> [--label <label>]`: what a commit gave
  the model, from that commit's own code (a commit before the instruction set too). It is proved
  the commit's: laid onto today's code, every tool gets exactly the description, rules and schemas
  that commit registered, and the MCP servers say what they said; otherwise nothing is written.
- `harness-bench instructions derive <changes.yaml> --why <text> --label <label>`: an archive
  changed by a list, for an experiment that parts one change from another. The list names its
  base and, for each text it changes, the path, the commit the change comes from, what it means
  and the whole new text; the archive differs from its base by those texts alone, or nothing is
  written. `packages/bench/src/sets/translation-changes.yaml` holds the changes of meaning the
  prompt's rewrite into plain points made: its archive, `2026-12-21-before-translation-new-meaning`,
  stands between the sets before and after the rewrite.
