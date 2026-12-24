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
forms complete and alike: the same sections, filling in the same values and naming the same tools
(`packages/bench/src/current-sets.ts`). That they mean the same is proved by `harness-bench
instructions compare` between the forms after a change of meaning, before the push.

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
| task | a command or a subagent started with `task_start` |
| event | the message that tells a task's end, or an extension's news |
| mode | PLAN or BUILD: what a run may do; the operator chooses it |
| session workspace | the session's own directory (`{{WORKSPACE_TMP}}`): plans written down, notes, downloads, disposable copies |
| hub | the process that runs one user's sessions on one machine |

## What stays as it is

- The paragraph "Write beautiful code — …" of `engineering_principles`: kept word for word, the
  same in every form.
- Texts of other packages (magic-context's `<magic_context>`, pi's own parts): theirs.

## Changing a text

Each change keeps the meaning (above): a shared text once in `shared.yaml`, an instruction in every
form, each in its own. The goldens of each set (`tests/fixtures/system-prompt.<set>.golden.md`,
`tests/fixtures/tools.<set>.golden.json`) show its whole new text. A change of meaning of an
instruction is compared between the forms (`harness-bench instructions compare <set> <set>`), and a
large one also with the text before it (`harness-bench instructions compare <archive> <set>`,
docs/extending/bench.md).

Before a push that changes the current sets, their report is its own commit, the last before the
long run: `harness-bench instructions report --slug <slug>` writes
`packages/extension/src/instructions/changes/<yyyy-mm-dd>-<slug>.md`, the diff of every changed
text since `origin/master` — the shared ones once, each form's under its set — and the sets' hashes. The long run fails when the
sets differ from the latest report (`harness-bench instructions reported`).

## Archives

A large change of the texts may be kept beside them as an archive of a set before it, so a session
can still run on it and models can be compared on both: `instructions-<yyyy-mm-dd>[-<label>].yaml`
in `packages/extension/src/instructions/`. An archive is taken only when the operator decides so,
and never changed afterwards (its `meta.sha256` is the hash of its texts; `harness-bench
instructions check` and the tests check it). What an archive lacks, a tool added after it, comes
from the current set the session chose the archive with (the hub's last chosen current set, kept
with the session's choice), and is named in the status line; a section of the prompt it lacks is
not added.

In the development shell:

- `harness-bench instructions archive <set> --why <text> [--label <label>]`: a current set, under
  today's date.
- `harness-bench instructions import <commit> --why <text> [--label <label>]`: what a commit gave
  the model, from that commit's own code (a commit before the instruction set too). It is proved
  the commit's: laid onto today's code, every tool gets exactly the description, rules and schemas
  that commit registered, and the MCP servers say what they said; otherwise nothing is written.
- `harness-bench instructions derive <changes.yaml> --why <text> (--label <label> | --into <set>)`:
  a set changed by a list — an archive for an experiment that parts one change from another, or a
  current set's form made from an archive (the list may change nothing the forms share). The list names its base and, for each text it changes, the
  path, the commit the change comes from, what it means and the whole new text (or `same_as: <set>`,
  that set's text, or `remove: true`); the result differs from its base by those texts alone, or
  nothing is written. `packages/bench/src/sets/translation-changes.yaml` holds the changes of
  meaning the prompt's rewrite into plain points made: its archive,
  `2026-12-21-before-translation-new-meaning`, stands between the sets before and after the
  rewrite. `packages/bench/src/sets/current-prose.yaml` made `current-prose` from that archive, before the
  sets shared their texts.
- `harness-bench instructions report --slug <slug> [--since <rev>]`: the report of a push's changes
  of the current sets (Changing a text).
