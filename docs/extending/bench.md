# The benchmark: how deeply models plan with harness

`harness-bench` (the development shell's, like `harness-test`) measures how models work with what
harness gives them: the same frozen conversations about a repository, run on the real product
with each model and each instruction set, several times, and the plans they end with compared.
Its sources are `packages/bench/`; what it keeps is in `~/.harness/bench/` (never in git).

## Instruction sets

What harness says to models is one file, `packages/extension/src/instructions/instructions.yaml`,
and its archives beside it (`docs/extending/prompt-style.md`, Archives). A session runs on any of
them (`/instructions <name>`); the bench runs a cell on the set it names.

## Cases

A case is a `case.yaml`: a repository at a commit and the operator's turns of a conversation about
it, sent one by one in Plan Mode, each after the model settled on the one before.

```yaml
id: browser
title: "Planning: the browser always through the hub's proxy"
repo:
  source: ~/work/tools/harness   # a local clone (cloned --shared) or a URL
  commit: "c8976e5"              # quoted: YAML reads some commits as numbers
turns:
  - The first message…
  - The second…
```

The repository is checked out once per commit in `~/.harness/bench/cases/<id>/<commit>/` and shared
by the case's cells: they plan only, so nothing in it changes.

## A run

```bash
harness-bench run --case cases/browser/case.yaml --model anthropic/claude-opus-5-5:medium \
  --model anthropic/claude-opus-5-6:medium --set current --set 2026-12-21-before-translation \
  [--repeats 5] [--seed 1] [--parallel 4] [--web] [--bundle <dir>] [--name <run>]
```

Every case × model × set × repeat is a cell. The cells run in an order the seed shuffles (a slow hour
falls on no one column), `--parallel` at a time, through one hub of the bench's own: the bundle's
`harness hub` (`--bundle`, else `HARNESS_BUNDLE`) on the home `~/.harness/bench/home`, which shares
only the operator's credentials (its `auth.json` is a link to theirs). In that home:

- no browser: the machine's browser is the operator's, never a run's;
- no Lightpanda unless `--web`: a run measures work on the repository, not the web's answers today;
- none of the operator's MCP servers, settings or sessions;
- `ask_user` and `ask_secret` are not declared: nobody answers in a run. An interaction the model
  opens all the same (a gate) is declined with a comment saying so, and counted.

A run's directory, `~/.harness/bench/runs/<run>/`:

- `run.json`: what was asked (cases, models, sets, repeats, seed, the bundle), the run's identity: a
  run started again under its name with the same matrix runs only the cells without a result; with
  another matrix it is refused;
- `hub.log`: the hub's output;
- `cells/<case>--<model>--<set>--r<n>/`: `cell.json` (what it is), `records.jsonl` (everything the
  agent streamed), `interactions.jsonl` (each interaction and its answer), `session.jsonl` (the
  session as the hub stored it), `result.json` (written last: status, each turn's time, the error).

## Mechanical metrics

`harness-bench metrics <run>` measures every finished cell from its session (`metrics.json` beside
it) and writes the run's `metrics.csv`, a row per cell. They are counts anyone can check, not a
judgement of the plan:

- what the model spent: input, output and cached tokens, the cost the provider reported;
- what it looked at: tool calls by name, the files it read;
- each turn's last answer, and the plan the conversation ended with (the last turn's): its words,
  the shares of bullets, nested bullets and prose, code spans per 100 words, distinct code spans;
- what the plan cites, checked against the checkout: paths that exist, identifiers `git grep`
  finds, and the ones that do not (`missing`);
- the questions it leaves to the operator.
