---
name: testing
description: "Read when you design how a change will be verified — before a plan names its tests or checks, and before any test is written, changed or run: which kind of test proves what, and what is not tested."
---

# Testing

## What a part of the system is

Every part of the system is of one of these types, by what it is and who depends on it.

### Tested: requirements

| Type | What it is | Who depends on it |
|---|---|---|
| **business rule** | a rule of the domain: prices, limits, permissions, state transitions, validation of input | the product |
| **contract** | what another module, service or client relies on: API, schema, protocol, events, routes | other code |
| **user scenario** | what a user does and the outcome they observe | the user |
| **invariant** | what must always or never hold: a payment is charged once, a secret is never logged, a user sees only their own data | everyone |
| **failure mode** | how a rule, contract or scenario handles errors, timeouts and empty data, including what the user learns of it | everyone |

### Not tested

| Type | What it is | Verified by |
|---|---|---|
| **implementation detail** | the inner workings: which function or hook is called, internal state, call order | review; indirectly by the tests of the requirements |
| **wiring** | code that only connects parts: passing props, registering handlers, dependency injection, composition | the scenario that passes through it |
| **design detail** | wording, styling, layout, animation, the channel of feedback (toast, banner, inline message) | looking at the screen, a screenshot |
| **configuration** | values: timeouts, addresses, constants, flag values | review; loading and validating configuration is a contract |
| **dependency behavior** | what someone else's code guarantees: a framework, a library, an external service | its own tests; our contract with it is tested against a fake |
| **type guarantee** | what the compiler or type checker rules out | the type check |
| **generated code** | clients and servers generated from protobuf, OpenAPI, schemas | the generator; the source of the contract is a contract |
| **observability** | logs, metrics, traces | looking at the telemetry |
| **tooling** | development scripts, CI, build, dev-only tools, storybook | running it |

### Not separate types

| Looks like a type | Is |
|---|---|
| security | invariant (leaks, isolation of data) and business rule (permissions) |
| accessibility | user scenario: roles and accessible names are how a scenario finds its outcome |
| concurrency, idempotency | invariant |
| data migration | contract (the schema after it) and invariant (no data lost) |
| i18n, copy | design detail; a translation present for every key is an invariant where it is checked |
| removed functionality | no type: the requirement leaves with its tests; its absence is tested only when the absence is itself an invariant |

## Testing Rules

- Tests are the product's specification of its requirements: they state what the system must do in each scenario, not record how the code happens to work. A failing test means the code is wrong, unless the requirement is being changed deliberately — never fit an assertion to the output.
- Every requirement is covered, and no test is redundant: each test states a requirement no other test states. Coverage means requirements, failure modes included, not lines. Completeness and minimality are never traded against each other.
- A change of a requirement is a change of its tests, in the same piece of work: extend the test that already owns the requirement — its table, its scenario — and add a new test only for a requirement that has none. A requirement taken out of use takes its tests with it.
- The state to return to after every task: a minimal, complete suite that reads as if it had been written as a whole in advance and the system then built to it.
- The suite is always green and current; a failure unrelated to the task is reported to the operator, never skipped or ignored.
- Two suites: unit — pure, stateless checks next to the module they test, by the language's convention; integration — scenarios in a dedicated directory, run by the project's test harness.
- A task writes the tests of the requirements it adds or changes. Where the tests it changes do not follow these rules, they are brought to them; missing coverage and a wider restructuring are proposed in the plan, not done in passing.

### Test Determinism

- A test is deterministic: the same code gives the same verdict on every run, on any machine, under any load. A flaky test is a bug fixed at its cause — never retried, skipped or given a longer timeout.
- Synchronize on events, never on elapsed time. A test waits for the fact it depends on — a resolved promise, a closed channel, a callback, a record in the store, a message in the queue — never for a `sleep` or a polling interval that is "long enough".
- Time is an input. Logic that depends on time — TTLs, debounce, retries and backoff, deadlines, schedules — takes its clock as a dependency; the test injects a fake clock and advances it explicitly, so a thirty-second wait is checked instantly and identically on every run.
- Asynchronous code exposes its completion: a returned promise or future, a done channel, a flush or drain hook. When the code under test offers no such point, add one to the code instead of guessing its timing in the test.
- Deferred consistency is tested at the moment the system signals convergence, not after a guessed delay.
- No test waits by time, as a class: no pause, no deadline of a wait or a test, no verdict read off a clock. A wait is for a condition that is looked at until it holds, or for an event; it has no deadline of its own.
- Absence is proven by an event the system emits after the point where the unwanted effect would have appeared — the answer to the very action that could cause it, a state its code sets once it decided. Neither a pause nor the answer to an unrelated request proves it: requests may be handled concurrently.
- A hang is detected by silence, not by duration: a watchdog of the test harness fails a wait when the system under test stops making progress — no record in its logs, no frame, no request (a process that only spins is no progress) — and names the wait, where the test waits, and what each part did last. A loaded machine slows a test, never fails it.
- Every other source of nondeterminism is pinned the same way: seeded randomness, no reliance on map iteration or scheduling order, no state shared between tests.

### Races Are Found by Reading

A test that fails sometimes most often shows a race in the code under test, not in the test. Reruns do not find races and do not prove them gone: a run under another load meets another order. The race is found by reading the code along the order of its events, against these rules for the code itself:

- Completion is told once everything it promises holds: a done event, a resolved promise, an exit fires after the state the next step reads (a log closed, a checkpoint recorded, a record written), never before it.
- Subscribe before starting: every listener is attached before the work whose events it follows can emit; events that may come earlier are kept for the first listener.
- One fact, one source: whether something runs, ended or is ready is decided in one place; a snapshot and a stream that tell the same fact at different moments are joined into one state, not read side by side.
- A copy of another process's state is kept by sequence: the source numbers its records, its snapshot names the last it includes, and the copy applies the snapshot and then exactly the records after it (a replica), whatever turn they arrive in. Its test delivers the answer and the records in one turn, and the records before the answer.
- After an `await`, the state is read again: what another actor may change in between (the active item, a flag, a list) is not trusted from before the await, and what the operator does meanwhile acts on the state as it is then.
- Input acts on the current state, not on the last frame drawn: a key handler reads the model and the field as the previous keys left them.
- Only the platform's guarantees are relied on: a file watcher may name either file of a rename or none, and starts late — what changed before it runs is never told, so the watched state is compared once the watch runs; a timer may fire late; events of two sources come in any order.
- Every end is told on every path: a process that dies, a stream that closed early, a peer that went away end their task with an event, never leave it running forever.

A race's fix comes with a test that sets the order of events explicitly — a scripted process, a fake child, held frames, a manual clock — and fails without the fix; reruns are a later check, never the proof.

### Test Instrumentation

The test harness:
- reports every failure with its full context — the scenario step, inputs, expected and actual values, the logs of the system under test, a screenshot for UI — written to files, so a failure is diagnosed from the report without a rerun; a hang's report says what was awaited, where, and what each part of the system did last;
- runs everything, any one suite, or any single test or scenario;
- serves the operator and the agent alike: one command per run, readable output, reports in a known place;
- can be driven by the agent step by step: bring up the environment, run a scenario to a given step, inspect the state, capture screenshots;
- keeps the development loop fast: isolated tests run in parallel, and nothing waits on time;
- for UI, captures a screenshot of any step on request.
