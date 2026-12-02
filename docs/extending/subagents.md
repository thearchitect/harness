# Subagents

A subagent works on an instruction — with the agreed plan handed over whole, when there is one — in
its own context and returns a handover block. Only the model starts
one, with the `subagent` tool, and only when the operator asks for it or the active-mode selector
names an implementer (the prompt's rule; there is no way to start one from the UI).

## Profiles

```
<source>/subagents/<name>/
  SUBAGENT.md   # frontmatter: the profile; body: the role (the subagent's own instructions)
  SKILL.md      # the briefing the calling model reads before it delegates (skill subagent-<name>)
```

```yaml
---
name: explorer
description: Surveys a codebase and reports its structure; changes nothing
model: openai-codex/sol:medium   # a model reference (extending/models.md); the session's model when absent
mode: plan                 # plan | build | simple | inherit (the caller's mode)
tools: { allow: [read, "lsp_*"], deny: [lsp_refactor] }   # names and masks; ctx_* never
background: true           # the default of a call (the bundled profiles': in the background)
notify: wake               # what a background run's end does: wake | queue | none
color: accent              # its mark in its caller's transcript (foreground): accent | warning | success | error | mdHeading | mdLink
subagents: []              # profiles it may call itself (two levels at most)
---
```

Sources, the first one with a name wins: the project's `.harness/subagents/`,
`~/.harness/agent/subagents/`, the bundle's (`packages/extension/src/subagents/bundled/`:
`builder`, `explorer`). A profile with an error is left out and the session says why. Changes
apply to sessions started after them.

`SKILL.md` is a skill as pi documents it ([skills.md](../../pi/coding-agent/docs/skills.md)); its
description starts with "Only on the operator's explicit request" so the model never takes it as
an invitation.

A profile with `engine:` (of an earlier version) is left out with the reason: every subagent is a
harness agent, and its model is the `model` field — `claude-code/opus:medium` for Claude through
Claude Code (the bundled `builder`), [models.md](models.md#claude-code).

## The subagent

A child agent on the same hub — a pi session with harness, the profile's role as a prompt section,
its tools (declared and enforced), its mode and model. Its interactions reach the operator signed
with its name; the TUI shows its session when its row is selected, and the editor steers it.

## Calls

`subagent { agent, instruction, plan?, continue?, session?, background? }`. `instruction` says what to
do now; `plan` is the path of the agreed markdown plan (in the project or the session workspace, at
most 256 KB). The first message of a session carries the plan whole after the instruction, in a
`<plan path="…">` block; a later call with the same plan carries only the instruction, or the plan's
changes as a diff (`<plan-update>`) when it changed. The call's row shows the plan's path and, expanded,
the plan; the handover block and the subagent's row name it. `continue` resumes the profile's last
session, `session` a named one. A background call returns at once; its handover block arrives as a
message by the profile's `notify`; a background subagent outlives the caller's agent:
when the session opens again, a finished one reports, a running one is followed again. `/-` stops
a running call.

Where a call runs: `background` when the call names it; else the session's implementer (the panel's
`implementer`, not `self`) runs as the panel's `foreground` sets it — in the foreground, drawn in
the session's transcript, or in the background — and any other profile by its own `background`. A
call waited for moves into the background on the operator's `/background [session]` or the model's
`subagent_background`: the call returns at once, the hub keeps the subagent past its caller, its end
comes by `notify`. While a subagent runs in the foreground, the operator's messages go to it.

The model controls its subagents as the operator does: `subagent_status` (their state, where they
run, steps, cost), `subagent_send` (a message to a running one, taken at its next step),
`subagent_background`, `subagent_stop` (its run stops; its session stays and can be continued).

## The implementer's model

Under `implementer` the panel's SESSION has `model`: the model the implementer's runs take, its
profile's (noted `profile`) until the session chooses another in the model list (with its thinking
level; "as in the profile" goes back). The choice is the session's, kept in its entries
(`harness-implementer-model`), and remembered by profile for new sessions (`implementerModels` in
`defaults.json`, taken when a session first chooses that implementer). It applies to every run of
the implementer, a continued session's too; a reference without a level takes the profile's. With
`self` the row, like `foreground`, is there and dim.

## Foreground

When the session has an implementer, the panel's SESSION has a `foreground` switch under it (on by
default; the session's, kept in its entries, and the default of new sessions, as madness and simple
are). A call of the implementer that runs synchronously and starts its run while the switch is on
runs in the foreground: its transcript is drawn in the session's own, every line of its blocks
marked `▌` in the profile's `color`. Its messages are its child session's own; the caller's session
anchors them (`harness-lane` entries, `protocol/src/lanes.ts`): each message comes after the
session's entry that was last when it came, so the session reads the same live (`harness_lane`
records: the child's records with each ended message's key), in a snapshot and its pages, and in
the hub's `session_read` of the stored session. A fork or another branch of the session takes its
anchors along or leaves them. The caller's instruction stays in the call's row, which shows
only the call (the handover expanded, an error always); the operator's steering is in the lane. While
it runs, the session's editor steers it. Its row in the list opens its transcript alone, as any
subagent's.

A background run is always in its own window, and so is a run with the switch off; the switch
changes the runs started after it. One run at a time is in the foreground: the calls of one message
run one after the other.
