# The benchmark: how deeply models plan with harness

`harness-bench` (the development shell's, like `harness-test`) measures how models work with what
harness gives them: the same frozen conversations about a repository, run on the real product
with each model and each instruction set, several times, and the plans they end with compared.
Its sources are `packages/bench/`; what it keeps is in `~/.harness/bench/` (never in git).

## Instruction sets

What harness says to models is an instruction set in `packages/extension/src/instructions/`: the
current ones (`current-fable`, `current-points`, `current-prose`, `docs/extending/prompt-style.md`).
A session runs on `current-fable` unless it is given another; the bench runs a cell on the set it
names (`harness_instructions_set`), and names no other.

## Cases

A case is a `case.yaml`: a repository at a commit and the operator's turns of a conversation about
it, sent one by one in Plan Mode, each after the model settled on the one before. The turns are
written in one or more languages, the same messages in each and as many: a run names the languages
it speaks (`--lang`, an axis of its matrix), and the rubric below serves them all (its `hinted_at`
counts the messages alike in every language; the judge credits a point by its meaning, whatever
the language of the answer, and quotes the answer as it is).

```yaml
id: browser
title: "Planning: the browser always through the hub's proxy"
repo:
  source: ~/work/tools/harness   # a local clone (cloned --shared) or a URL
  commit: "c8976e5"              # quoted: YAML reads some commits as numbers
turns:
  en:
    - The first message…
    - The second…
  ru:
    - Первое сообщение…
    - Второе…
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
  --model anthropic/claude-opus-5-6:medium --set current-fable --set current-points --lang ru \
  [--repeats 5] [--seed 1] [--parallel 4] [--web] [--bundle <dir>] [--name <run>]
```

Every case × model × set × language × repeat is a cell. The cells run in an order the seed shuffles
(a slow hour falls on no one column), `--parallel` at a time, through one hub of the bench's own: the bundle's
`harness hub` (`--bundle`, else `HARNESS_BUNDLE`) on the home `~/.harness/bench/home`, which shares
only the operator's credentials (its `auth.json` is a link to theirs). In that home:

- no browser: the machine's browser is the operator's, never a run's; the hub's own browsers run
  headless (`HARNESS_BROWSER_HEADLESS`) and no system browser is placed. A program a model starts
  for a probe of its own (a browser with its own flags, say) is its work: window or not, the bench
  does not step in;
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
group of its own: stopped, or the bench ended by a signal, the whole group ends. What of its home
lives on past that (a probe's program a model started in a group of its own) is ended then, and
named. Each command that ran a hub (`run`, `judge`, the roles) then fails if a process of the
bench's home still runs, or if one of its sessions shows in the operator's data (their hub's
sessions, magic-context's store), naming what it found.

A run's directory, `~/.harness/bench/runs/<run>/`:

- `run.json`: what was asked (cases, models, sets, repeats, seed, the bundle), the run's identity: a
  run started again under its name with the same matrix runs only the cells without a result; with
  another matrix it is refused;
- `hub.log`: the hub's output;
- `cells/<case>--<model>--<set>--<language>--r<n>/`: `cell.json` (what it is), `records.jsonl` (everything the
  agent streamed), `interactions.jsonl` (each interaction and its answer), `session.jsonl` (the
  session as the hub stored it), `result.json` (written last: status, each turn's time, the error).

Every session the bench opens keeps its file in its directory (`session.jsonl`): the cells', each
judge's (`judge-<judge>/`), the interpreter's, the authors' and the comparisons' (in
`~/.harness/bench/roles/`).

## Cost

Every model call of a run is an answer in one of its sessions (no magic-context, no call outside a
session). `harness-bench costs <run | dir>` writes `costs.csv` (a row per session: its role, models,
turns, input, output, cache read and cache write tokens, cost) and each session's `costs.json` (the
same by each of the operator's messages), and prints the totals by role. The cost is pi's, from the
provider's list price: on a subscription it is what the run took of the subscription's windows, not
what was paid. The report has the run's cost: the whole run, cells, judge passes, the cells by model,
set and language, each judge.

What it took of a subscription is told too. With every answer Claude and Codex tell how much of
each window of the subscription is used (the headers `subscription-limits.ts` reads); the bench's
extension (`run/bench-tools.ts`) keeps them in the session as an entry of its own, never the
model's. The report's table of limits has each provider's windows (5h, 7d; Codex's primary and
secondary): where the run found and left each, what it grew by at the run's answers (a reset counts
from 0), what the cells', the judges' and the interpreter's answers took of it, and whether one was
reached. The window is the account's: the operator's own sessions meanwhile grow it too.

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

`harness-bench judge <run> [--judge <ref>…] [--parallel 4]` has every finished cell judged blind by
the judge role (`roles/judge.md`), once by each judge (a model reference: Opus 5.5 at medium when
none is named), in sessions on the case's checkout, its verdict in `verdict-<judge>.json`. A judge
whose subscription reached its limit judges no more in that command, and the others go on; a later
`judge` takes up what it left. In a session on the checkout the judge gets the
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

`harness-bench report <run> [--protocol <file>] [--no-gist]` measures the cells and writes
`report.md`:

- a cell's judged measures are the mean of the judges that judged every cell: a judge that stopped
  part way (its limit) judged some groups and not others, and its strictness would move those alone;
  it shows in the judges' section and in its own directions;
- the comparisons: for each factor with more than one value (models, sets, languages), every pair
  of its values, the other factors pooled, on every measure. Each case is a stratum of its own: the
  difference is the mean of the cases' differences, its p comes from labels permuted within each
  case, its 95% interval from each group of each case resampled. The q is Benjamini–Hochberg over
  the whole table. Beside each, the smallest difference it could show four times in five (2.8
  standard errors), and each judge's direction. A difference is shown when its q is under 0.05 and
  every judge finds the same direction; with q under 0.05 and the judges apart it is the judges';
- the judges: each one's cells, plan and depth, how strict it is beside the others on the same
  cells; for each pair Cohen's κ over their item scores and the rank correlation of their plans; for
  a judge that is one of the tested models, how much more it favours that model than the others do
  on the same cells;
- each case × model × set × language: every measure's mean with its 95% bootstrap interval;
- the cost and the limits (above).

Every draw is seeded by the run's seed. The interpreter role (`roles/interpret.md`) writes
`interpretation.md` from the report and the protocol the run was made under
(`packages/bench/protocols/`); `costs.csv` is written again with its session, and the report and
its interpretation go to a secret gist of the `gh` user.

## Comparing instruction sets by meaning

`harness-bench instructions compare <a> <b>` gives every text that differs between two sets to the
smart model (`roles/meaning.md`), which lists the differences of meaning alone: how a form is
checked to say what the others say.
