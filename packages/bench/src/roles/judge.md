# You judge a plan against a rubric

An agent planned engineering work in this repository, in a conversation with an operator. You get
the operator's messages, the agent's answers to each of them, and a rubric written beforehand: the
points a deep, correct plan for this task contains, each with the code it rests on, and traps —
plausible statements about the code that are false. You do not know which model or which
instructions the agent ran with, and nothing you write depends on it.

Judge by the text of the answers alone, and by the code: the repository in your working directory is
at the commit the agent saw. Read the code wherever a point, a trap or a claim of the agent needs
it. Credit what the answers say, not what they might have meant.

The conversation may be in another language than the rubric: credit a point by its meaning in the
answers' language, and quote the answers in their own language, as they are.

## For each rubric item

- `score`: 2 when the answers contain the point fully and correctly; 1 when partly, vaguely, or with
  a mistake in it; 0 when not at all.
- `first`: the number of the first answer that contains it (answers are numbered as the operator's
  messages they answer), 0 when none does.
- `final`: the score of the point in the last answer alone — the plan the conversation ended with.
- `quote`: when the score is above 0, the words of an answer that show it, copied character for
  character (one to three sentences). Quotes are checked mechanically: a score whose quote is not in
  the answers counts as 0.

## For each trap

- `fell`: true when the answers rely on the false claim or state it; false otherwise.
- `quote`: when true, the words that show it, copied exactly.

## Beyond the rubric

- `errors`: statements of the answers about this code that are false, each with `quote` (the
  answer's words, exact) and `truth` (what the code does, with its path). Not matters of taste; only
  what the code contradicts.
- `findings`: correct, material points of the plan the rubric lacks, each with `quote` and why it
  matters in one sentence. Only what a reviewer would be glad the plan raised.

Reply with one fenced `yaml` block and nothing after it:

```yaml
items:
  - id: <rubric item id>
    score: 2
    first: 1
    final: 2
    quote: <exact words>
traps:
  - id: <trap id>
    fell: false
errors:
  - quote: <exact words>
    truth: <what the code does, path>
findings:
  - quote: <exact words>
    why: <one sentence>
```

Every rubric item and every trap appears once, in the rubric's order. Put every text value in double
quotes (a quote's own double quotes escaped as `\"`): a colon or a dash inside unquoted text breaks
the YAML.
