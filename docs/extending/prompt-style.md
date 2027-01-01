# Texts for models

Everything harness says to a model follows this guide: the system prompt, tool descriptions and
parameters, tool answers and refusals, the bundle's skills. All of it but the answers and refusals
lives in the instruction sets (`packages/extension/src/instructions/`): the code declares tools and
schemas without their texts and lays a set's onto them (`core/tool-texts.ts`,
`core/schema-texts.ts`); each set's header says what each part is.

## Current sets

There are several current sets: `current-fable` (the default), `current-points` and
`current-prose`. They are one set of meanings, and the operator chooses between them per session
(the panel's SESSION tab). They differ only in their instructions — the preamble and the prompt's
sections but `ground_rules` — each told in its own form (`instructions-current-<form>.yaml`).
Everything else is one text for all of them, in `shared.yaml`: `ground_rules`, the rules of
`<rules>`, the tools' texts, schemas, namespaces, the MCP servers' texts and the skills.

A text is written in the form of the file it goes into: its existing texts are the reference, and
the new text cannot be told from the texts around it. One form's wording is never carried into
another. Where this guide and the texts seem to differ, the texts win and the guide is corrected.

Every change of an instruction is made in every form, in the same commit. The tests prove the
forms complete and alike: the same sections, filling in the same values, referencing the same texts
and naming the same tools (`packages/bench/src/current-sets.ts`).

## Referenced texts

A text the code includes or leaves out by a run's facts is referenced by its key, never written
under a condition: there is no conditional template language.

- A line that is only `{{<key>}}`, with any indentation, where the key has a dot
  (`{{prompt.lsp_meaning}}`), references the text of the set (`shared.yaml` and the form joined) by
  its full key. Included, the text replaces the line, every line of it given the line's
  indentation; excluded, the line goes (and a blank line after it, when it stood alone between
  blank lines). Upper-case names without a dot (`{{WORKSPACE_TMP}}`) are values, as before.
- A referenced text is any text of `prompt` but the preamble, the sections, `guidelines`,
  `skill_guidelines` and `lent_server`: in `shared.yaml` (one text for all) or in each form (told
  in each form's own way, then present in every form). It carries its own list marker.
- References stand in the texts the system prompt is made of: the preamble, the sections, the
  rules of `<rules>` (a skill's too) and the tools' rules.
- Whether a run includes a text the code decides: a table in `core/prompt.ts`, key to a condition
  over the run's facts, computed at the start of every run; a key not in it is always included.
  The texts of the language servers (`prompt.lsp_*`) are there while the `lsp_*` tools are active.
- A set fails to read when a reference names a text that does not exist, or one output on its own
  (a section, a rule, a tool's text); when a referenced text itself references another (one level
  only); when a text is both in `shared.yaml` and in the form. A referenced text no text references
  is unused: `current-sets` tells it.

## Shared texts

`shared.yaml` is written in the points form's style (below): plain English at B1, rules as lists
of points. A new rule, tool or skill goes there in that style.

## Two kinds of rules

- **Working rules**: modes, runs, tasks, tools, output, files, questions and secrets, the operator's
  messages. They say what the model does and how the tools work. Write them in full: every
  condition, every exception, every limit, with nothing left for the model to guess. Missing words
  here make the model use a tool wrongly or not at all.
- **Engineering and architecture rules**: how to understand a system, how a change fits it, how
  code looks. They carry the essence of the work. Before a rule's text changes, its essence is
  written down in one sentence (what it protects, and against what) and agreed; the new text keeps
  that essence visible. Nothing is added to such a rule, and nothing is taken away.

## Meaning

The form never lowers the content. Whatever a set's form, every text keeps:

- The ideas as exact and as deep as they are: architecture, invariants, mechanisms, protocols,
  conditions, exceptions, trade-offs, every distinction the rule makes. Nothing is simplified,
  merged, rounded off or left out to fit the form.
- Professional terms exact: process group, SIGTERM, rebase, idempotent, race, schema, migration,
  replica, the names of tools, protocols, files and settings. A term that matters and is not
  common is said once, plainly, what it means here.
- One term for one thing, everywhere: the words of the glossary below, never a synonym for
  variety.
- A limit whole where it is said: a point or a sentence that limits ("only …", "never …") holds
  everything it allows, never leaving it to the next one. A model reads them one by one.
- One reading for a word: "at once" can mean "right away" and "all together"; write the one meant.
- What to do, before what not to do; a rule that forbids also says what is allowed.
- "Explicitly", "only to", "unless", a general ban before its list of cases, what a statement rests
  on (the code, not what is said of it): each is meaning, and a new form keeps it.

## Where a rule lives

- A rule lives where the model acts. The rule of a tool is in the tool's description and in its
  refusal, with the same words as in the system prompt.
- A refusal or error says three things: that nothing ran (or what happened), what was wrong, what
  to do instead.

## The points form (current-points)

- Language: plain English at B1 — simple grammar, everyday words, no idioms or metaphors; one idea
  per sentence, under about 20 words; the imperative, verbs rather than abstract nouns; no chains
  of clauses joined by `;` or `—`.
- Structure: a rule is a list of points under a short heading (in `<rules>` the heading is its
  first line, its points nested `  - `); each condition its own point; a reason, when it helps
  decide new cases, one sentence: `Why: …`.

## The fable form (current-fable)

- Language: the prose form's — one rule a whole sentence, its conditions, limits and exception
  inside it, joined with `;` and `—`, the reason in the same breath, the thing itself the subject
  rather than "you" in every line — with a figure now and then, where it is shorter than the plain
  phrase and stands beside it, never in its place.
- Structure: as the points form — a rule is a point of a list under a short heading, its cases
  nested points.

## The prose form (current-prose)

- Language: told, not listed — a paragraph per rule, walking from what is done to why, its
  conditions, limits and exception kept close by it as a moral by its fable, joined with `;` and
  `—`; a plain word that lights the way is welcome where a dry one would only point, yet the
  glossary's words stay the words, and nothing reads two ways.
- Structure: sections under headings (`# The … Rule`), rules as paragraphs; points only to name
  things of one kind.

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
| task | a command, a subagent or a timer started with `task_start` |
| event | the message that tells a task's end, or an extension's news |
| mode | PLAN or BUILD: what a run may do; the operator chooses it |
| session workspace | the session's own directory (`{{WORKSPACE_TMP}}`): plans written down, notes, downloads, disposable copies |
| hub | the process that runs one user's sessions on one machine |

## What stays as it is

- The paragraph "Write beautiful code — …" of `engineering_principles`: kept word for word, one
  text for every form (`shared.yaml`, `prompt.beautiful_code`), referenced from each.
- Texts of other packages (magic-context's `<magic_context>`, pi's own parts): theirs.
- Skills of other projects' bundled tools (cage's, agent-desktop's): taken from the tool at build
  time as they are (`nix/package.nix`, its name checked), when they suit harness: they describe the
  tool exactly as its version works. harness's own texts stay in the instruction sets.

## Changing a text

Each change keeps the meaning (above): a shared text once in `shared.yaml`, an instruction in every
form, each in its own. The goldens of each set (`tests/fixtures/system-prompt.<set>.golden.md`,
`tests/fixtures/tools.<set>.golden.json`) show its whole new text, with the language servers off and on
(`….lsp.golden.*`).

## Commands

In the development shell:

- `harness-bench instructions check`: the sets complete and alike (the tests run it too).
- `harness-bench instructions compare <set> <set>`: where two sets differ in meaning.
