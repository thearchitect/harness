# The benchmark: how deeply models plan with harness

`harness-bench` (the development shell's, like `harness-test`) measures how models work with what
harness gives them: the same frozen conversations about a repository, run on the real product
with each model and each instruction set, several times, and the plans they end with compared.
Its sources are `packages/bench/`; what it keeps is in `~/.harness/bench/` (never in git).

## Instruction sets

What harness says to models is an instruction set in `packages/extension/src/instructions/`: the
current ones (`current-fable`, `current-points`, `current-prose`, `docs/extending/prompt-style.md`).
A session runs on any of them (the panel's SESSION tab); the bench runs a cell on the set it names,
and names no other.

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

The same file holds what the judge scores against:

- `rubric`: 15 to 40 points a deep, correct plan contains, each with its `weight` (3: the plan
  fails without it; 2: a careful engineer would not miss it; 1: a finer point), the operator message
  that first hints it (`hinted_at`, 0 for none) and its `evidence`: exact excerpts of the code at the
  case's commit;
- `traps`: 3 to 8 plausible statements about the code that are false, each with what the code does.

A case is written by the author role, a smart model (Opus 5.5 at medium, `packages/bench/src/roles/author.md`)
in a session on the repository at the commit, from a real conversation or a task it picks:

```bash
harness-bench case author --repo ~/work/tools/harness --commit c8976e5 \
  --out packages/bench/cases/browser/case.yaml [--from <conversation.md>]
harness-bench case check packages/bench/cases/browser/case.yaml
```

`case check` (and the author, who gets the problems back twice at most) checks the shape and every
quote against the file at the commit. A case is frozen once the operator has reviewed it: the
results of runs on different versions of a case are not comparable.

## A run

```bash
harness-bench run --case cases/browser/case.yaml --model anthropic/claude-opus-5-5:medium \
  --model anthropic/claude-opus-5-6:medium --set current-fable --set current-points \
  [--repeats 5] [--seed 1] [--parallel 4] [--web] [--bundle <dir>] [--name <run>]
```

Every case × model × set × repeat is a cell. The cells run in an order the seed shuffles (a slow hour
falls on no one column), `--parallel` at a time, through one hub of the bench's own: the bundle's
`harness hub` (`--bundle`, else `HARNESS_BUNDLE`) on the home `~/.harness/bench/home`, which shares
only the operator's credentials (its `auth.json` is a link to theirs). In that home:

- no browser: the machine's browser is the operator's, never a run's; and no window of any kind
  (`HARNESS_BROWSER_HEADLESS`, no system browser placed);
- no Lightpanda unless `--web`: a run measures work on the repository, not the web's answers today;
- none of the operator's MCP servers, settings or sessions;
- no magic-context: its agents run with `HARNESS_SKIP_PACKAGES=@cortexkit/pi-magic-context` (the
  bundled pi packages an agent leaves out, by name). A cell's conversation fits the model's window,
  and no other model's compression differs between cells or reaches the operator's memory;
- its own XDG directories (`home/xdg/`): nothing of the operator's other programs' configuration or
  data is read or written;
- `ask_user` and `ask_secret` are not declared: nobody answers in a run. An interaction the model
  opens all the same (a gate) is declined with a comment saying so, and counted.

This is checked, not assumed (`packages/bench/src/run/isolation.ts`). The hub runs as a process
group of its own: stopped, or the bench ended by a signal, the whole group ends. Each command that
ran a hub (`run`, `judge`, the roles) then fails if a process of the bench's home still runs, if one
showed a window while it ran (a browser not headless, a terminal: looked at every two seconds), or
if one of its sessions shows in the operator's data (their hub's sessions, magic-context's store),
naming what it found.

A run's directory, `~/.harness/bench/runs/<run>/`:

- `run.json`: what was asked (cases, models, sets, repeats, seed, the bundle), the run's identity: a
  run started again under its name with the same matrix runs only the cells without a result; with
  another matrix it is refused;
- `hub.log`: the hub's output;
- `cells/<case>--<model>--<set>--r<n>/`: `cell.json` (what it is), `records.jsonl` (everything the
  agent streamed), `interactions.jsonl` (each interaction and its answer), `session.jsonl` (the
  session as the hub stored it), `result.json` (written last: status, each turn's time, the error).

Every session the bench opens keeps its file in its directory (`session.jsonl`): the cells', each
judge pass's (`judge-<n>/`), the interpreter's, the authors' and the comparisons' (in
`~/.harness/bench/roles/`).

## Cost

Every model call of a run is an answer in one of its sessions (no magic-context, no call outside a
session). `harness-bench costs <run | dir>` writes `costs.csv` (a row per session: its role, models,
turns, input, output, cache read and cache write tokens, cost) and each session's `costs.json` (the
same by each of the operator's messages), and prints the totals by role. The cost is pi's, from the
provider's list price: on a subscription it is what the run took of the subscription's windows, not
what was paid. The report has the run's cost: the whole run, cells, judge passes, the cells by model
and set.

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

## Judging

`harness-bench judge <run> [--passes 2] [--parallel 4]` has every finished cell judged blind by the
judge role (`roles/judge.md`), twice, in sessions on the case's checkout: the judge gets the
operator's messages, the agent's answers, the rubric (without its hints) and the traps, never the
model or the instruction set. For each rubric point it gives a score (0, 1, 2), the first answer
that holds it and its score in the last answer, each with the answer's own words; for each trap
whether the answers fell into it; the answers' false statements about the code; correct points
beyond the rubric. A quote that is not the answers' own words is checked mechanically and what it
supports counts as absent. From a verdict, the cell's scores:

- `depth`: the weighted rubric score of everything the conversation said;
- `plan`: the same of the last answer alone;
- `autonomy`: of the hinted points, the weighted share raised before the message that hints them;
- `retention`: of the points raised, the weighted share the final plan still holds;
- `traps`, `errors`, `findings`: counts.

## The report

`harness-bench report <run> [--no-gist]` measures the cells, writes `report.md` (each case × model ×
set: every measure's mean with its 95% bootstrap interval; the judges' agreement as Cohen's κ;
differences between sets for each model and between models for each set with two-sided permutation
tests; every draw seeded by the run's seed), has the interpreter role (`roles/interpret.md`) write
`interpretation.md`, writes `costs.csv` again with the interpreter's session, and sends the report
and its interpretation to a secret gist of the `gh` user.

## Comparing instruction sets by meaning

`harness-bench instructions compare <a> <b>` gives every text that differs between two sets to the
smart model (`roles/meaning.md`), which lists the differences of meaning alone: how a form is
checked to say what the others say.
