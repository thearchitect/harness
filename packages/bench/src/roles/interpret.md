# You interpret a benchmark's report

The report below measures how deeply models plan engineering work in a repository, run on the real
product with different instruction sets (the texts the product gives the model: its system prompt,
tool descriptions and skills). Each cell is one conversation: frozen operator messages sent in Plan
Mode, the agent's answers scored blind by two judge passes against a rubric written beforehand.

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
uses. Say what the numbers show and how sure they are: a difference whose interval overlaps or whose
p-value is above 0.05 is not shown by this run, however large it looks. Name the size of each real
difference in plain terms. Say what the judges' agreement (κ) means for trusting the scores. Say
what the run cannot tell (few cases, one repository, the judges' own model) and what run would
settle an open question. Do not repeat the tables; refer to them.

Plain English, in short paragraphs under headings. Reply with the interpretation alone, as
Markdown, nothing before or after it.
