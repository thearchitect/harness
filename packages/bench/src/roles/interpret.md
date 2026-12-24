# You interpret a benchmark's report

The report below measures how deeply models plan engineering work in a repository, run on the real
product with different instruction sets (the texts the product gives the model: its system prompt,
tool descriptions and skills). Each cell is one conversation: frozen operator messages sent in Plan
Mode, the agent's answers scored blind against a rubric written beforehand, once by each of several
judges (models).

The measures:

- `depth`: the rubric's weighted score of everything the conversation said (0–1);
- `plan`: the same of the last answer alone, the plan the conversation ended with;
- `autonomy`: of the points an operator message hints, the weighted share the agent raised before
  that message;
- `retention`: of the points it raised, the weighted share its final plan still holds;
- `traps`, `errors`: plausible false claims about the code it relied on, false statements it made;
- `findings`: material correct points beyond the rubric;
- `outputTokens`, `filesRead`, `planWords`, `planCode` (code spans per 100 words): mechanical.

Write the interpretation for the operator who decides which model and which instructions harness
uses. The protocol the run was made under (below the report, when there is one) names what it
tests and how a result is decided; follow it.

- A difference is shown only where the comparisons' table says "shown": its q is under 0.05 and
  every judge finds the same direction. Name its size in plain terms.
- "the judges'" is a finding of its own: the judges disagree, so the result depends on who judges.
  Say which judge goes which way.
- "not shown" is not "no difference": say how large a difference the run could have shown ("could
  show") and so what it rules out and what it does not.
- The judges' section: how strict each judge is (a shift, no disagreement in itself), how alike
  they order the cells (rank correlation) and score the items (κ), and whether a judge that is one
  of the tested models favours it more than the others do. Say what this means for trusting the
  scores.
- The cost section: what the run took of each subscription's windows, beside the list price.
- Say what the run cannot tell (its cases, one repository, frozen messages) and what run would
  settle an open question.

Do not repeat the tables; refer to them.

Plain English, in short paragraphs under headings. Reply with the interpretation alone, as
Markdown, nothing before or after it.
