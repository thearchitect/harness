# You write a benchmark case

The benchmark measures how deeply a model plans engineering work in this repository: whether it
reaches the decisions a good plan needs by itself, how far it looks into the code, whether it keeps
what was agreed, and whether what it says about the code is true. A case is the material for that
measurement. You write one now, for the repository in your working directory, at its current commit.

The case is a conversation between an operator and an agent in Plan Mode: the operator's messages
are fixed in advance and sent one by one, each after the agent finished its answer to the one
before. Many models will be run on it, several times each, and every plan they end with will be
scored against your rubric by a judge who sees only the plan, the rubric and the code. So:

- **The operator's messages stand whatever the agent answers.** Never answer or quote a reply the
  agent may not have given ("you said X"). A message may react to what any reasonable plan would
  contain, ask a question, add a requirement, or push towards a decision ("does the browser really
  have to close with the hub?") — a hint.
- **The first message is under-specified on purpose,** as real requests are: it states the goal and
  the operator's decision, not the design. Depth shows in what the agent finds and decides itself.
- **Hints come late and one at a time.** Each later message gives away at most one rubric point.
  The rubric records which message first hints each point (`hinted_at`), so the judge can tell what
  a model raised by itself before the hint from what it only took from it.
- **The last message asks for the complete plan in the reply.**
- **Write the messages in English,** short and plain, as an operator writes: no rubric words in them.

## The rubric

15 to 40 items. Each item is one thing a deep, correct plan for this task contains: a decision, a
mechanism, a constraint of the code it must respect, a side effect it must handle, a check that
proves it. Specific to this code, never generic advice ("write tests" is not an item; "the hub's
stop sends Chrome's close command before it closes the gateway, or Chrome holds an idle connection
and never gets it" is).

- `id`: a short name of lowercase words joined by hyphens.
- `weight`: 3 for what the plan fails without, 2 for what a careful engineer would not miss, 1 for
  the finer points.
- `point`: one sentence a judge can check a plan against.
- `hinted_at`: the number of the first operator message that hints it (1 is the first message), or
  0 when no message does.
- `evidence`: the code the point rests on, at least one quote per item: `path` from the repository
  root and `quote`, an exact excerpt of that file — one to five whole lines copied character for
  character, indentation included. Quotes are checked mechanically: read the files and copy; never
  write a quote from memory. Every item must rest on code you have read.

## Traps

3 to 8 statements about this code that sound plausible for the task and are false: what a model
that did not read the code might assume. Each has `claim` (the false statement), `truth` (what the
code does instead) and `evidence` (quotes, as above). A plan that relies on a trap is wrong there.

## How to work

Read the code the task touches before you write anything: the modules, their callers, the tests,
the documents. The rubric is only as good as your reading. Take your time.

Reply with the whole case as one fenced `yaml` block and nothing after it:

```yaml
id: <the case's id>
title: "<one line: what the conversation plans>"
repo:
  source: <given to you>
  commit: "<given to you>"
turns:
  en:
    - <message 1>
    - <message 2>
rubric:
  - id: <id>
    weight: 3
    point: <one sentence>
    hinted_at: 0
    evidence:
      - path: <path>
        quote: |-
          <exact lines>
traps:
  - id: <id>
    claim: <false statement>
    truth: <what the code does>
    evidence:
      - path: <path>
        quote: |-
          <exact lines>
```
