# Protocol of run2: models and instruction sets, the operator speaking Russian

Written and committed before the run; the run, its report and its interpretation follow it. What it
does not name is described, never concluded from.

## Questions

- H1: do Opus 5.5 and Opus 5.6 differ in how deep, autonomous and correct their plans are, with
  harness's instructions as they are?
- H2: do the three forms of the current instructions (`current-fable`, `current-points`,
  `current-prose`: one set of meanings told three ways) differ in the same?

## Design

- Cases: `browser-always-through-gateway` (8 messages, 37 rubric points, 8 traps) and
  `delete-session` (5 messages, 25 points, 7 traps), as committed with this protocol. The operator's
  messages are in Russian (`--lang ru`); the rubrics are in English and serve every language.
- Models: `anthropic/claude-opus-5-5:medium`, `anthropic/claude-opus-5-6:medium`.
- Sets: `current-fable`, `current-points`, `current-prose`.
- 7 repeats: 2 × 2 × 3 × 7 = 84 cells, seed 1, two at a time, on the bundle of this commit.
- Judges: `anthropic/claude-opus-5-5:medium`, `anthropic/claude-opus-5-6:medium`,
  `openai/gpt-6.3-astra:medium`, each judging every cell once, blind to the model and the set. A
  judge whose subscription reaches its limit stops; the run goes on with the others, and what it did
  judge stays in the report.

The number of repeats comes from run1's spread within a group (the plan's standard deviation: about
0.115 in `browser`, 0.05 in `delete-session`): with 7, a difference between the models of about 0.10
of the rubric shows four times in five in either case; between two sets, about 0.14 in `browser`
and 0.06 in `delete-session`. No cell is added after the run to make a difference show.

## Measures and decisions

- Every measure of the report counts: `depth`, `plan`, `autonomy`, `retention`, `traps`, `errors`,
  `findings`, `outputTokens`, `filesRead`, `planWords`, `planCode`.
- Comparisons: the two models (sets and cases pooled), each pair of sets (models pooled), each case a
  stratum (the mean of the cases' differences, labels permuted within each case): 11 measures × 4
  comparisons = 44 tests.
- The false discovery rate is held at 5% over the 44 (Benjamini–Hochberg). A difference is shown
  when its q is under 0.05 and every judge that judged both sides finds the same direction. With q
  under 0.05 and the judges apart, the result is the judges': it depends on who judges, and is
  reported as such.
- A difference not shown is reported with the smallest difference its comparison could show: what
  the run rules out, and what it does not.
- The judges are compared, not trusted: each one's strictness (its mean beside the others' on the
  same cells), each pair's agreement on the items (κ) and on the order of the cells (rank
  correlation; under 0.7 the judges are told to see the plans differently), and whether an Opus
  judge favours its own model more than the other judges do.

## Isolation

The bench's hub runs on its own home with its own XDG directories, without magic-context, without
the operator's MCP servers or browser, its own browsers headless; it ends as one process group,
and what of its home outlives that is ended. Every command that ran it fails if anything of its home
still runs after that, or a session of it shows in the operator's sessions or magic-context's store.
A program a model starts for a probe of its own may show a window: it is the model's work, and the
bench does not step in.

## Cost

The provider's list price of every session, and what each subscription's windows (Claude's 5h and
7d, Codex's) grew by at the run's answers, by role. The windows are the account's: the operator's
own sessions meanwhile grow them too.

## What it cannot tell

- Two cases of one repository: the conclusions hold for planning work on harness.
- The operator's messages are frozen: a hint comes whether or not the model raised its point;
  `autonomy` is "raised before the hint", not "raised without one". In `delete-session` five points
  are hinted, so its `autonomy` takes few values.
- The rubrics were written by Opus 5.5: they may lean to how it plans. The comparison of the
  models carries that, as far as the other judges do not correct it.
- Both models run at `medium`: the same setting, not necessarily the same effort.

## Commands

```bash
b=$(nix build --no-link --print-out-paths)
harness-bench run --name run2 --bundle $b --seed 1 --repeats 7 --parallel 2 --lang ru \
  --case packages/bench/cases/browser-always-through-gateway/case.yaml \
  --case packages/bench/cases/delete-session/case.yaml \
  --model anthropic/claude-opus-5-5:medium --model anthropic/claude-opus-5-6:medium \
  --set current-fable --set current-points --set current-prose
harness-bench judge run2 --parallel 2 --judge anthropic/claude-opus-5-5:medium \
  --judge anthropic/claude-opus-5-6:medium --judge openai/gpt-6.3-astra:medium
harness-bench report run2 --protocol packages/bench/protocols/run2.md
```
