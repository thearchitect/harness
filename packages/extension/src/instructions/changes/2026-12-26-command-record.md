---
since: origin/master (be9f211)
sets:
  current-fable: ef477a8ea36a8a3508132f3497e1381ca1c431fd3c2fc7fdb6300d424174e1b8
  current-points: 97187ae11b1261eb5cfcbaf9fc7aadf8e1c5550aa26ab86636311903ff8d0a9a
  current-prose: 2ba3bcf4c542653ad972cca70268af4e453ea467716d888677a83e7e66e69e42
---

# The current instruction sets since origin/master (be9f211)

## shared.yaml

### prompt.guidelines.output_capture (changed)

```diff
@@ -1,8 +1,7 @@
 Command output:
-  - Run commands as they are. Every bash call and command task saves its whole output to stdout.log, stderr.log and combined.log.
-  - The answer gives the exit status, the size of each stream (stdout, stderr, combined), the directory of the call's logs, and the output: all of it when it is short; otherwise its first 20 and last 80 lines and how many lines in between are not shown.
-  - To see more, read the log: `rg`, `read` with offset/limit, `jq`, `task_output`.
-  - Allowed: reading part of a file (`head -50 file`, `sed -n 10,20p file`); trimming inside `$(…)` to compute a value; `<(…)` to feed one command's output to another; `$?`; `2>&1`; a pipe into a command that keeps every line (`| rg`, `| jq`, `| sort`, `| wc -l`).
-  - Not allowed, because it trims or hides the command's output: `| head`, `| tail`, `| sed -n`, `| cut`, `| awk 'NR…'`; output sent to a file or /dev/null (`>`, `>>`, `2>`, `&>`); `tee`. Such a command is refused and does not run.
-  - Why: the line you need is often in the part you would cut, and `2>/dev/null` hides exactly the error.
-  - A file a command should produce is written by the command itself, with its own option (`-o file`, `--output file`), not by a redirect.
+  - harness runs your command as written, in bash, and records it whole: the status of every command in it, and its whole output — what your pipes filter and what goes to /dev/null included. Your filters and redirects shape only what you are shown.
+  - You get back the same block from bash, a task's end and task_output: the verdict (and which command failed), the last 20 lines of what the command showed (at most 4000 characters), and the path of the whole log, always.
+  - The log: combined.log has everything in order, each line stamped with the time since the command started (`+HH:MM:SS.mmm `); stdout.log and stderr.log keep the program's exact output. A time is when harness received the line: a program that buffers its output shows lines in bursts.
+  - The verdict counts every command that ran: the command fails when any command in it failed, and nothing after it changes that (`; echo …`, `|| true`, `if …`, `exit 0`, `set +o pipefail`). An answer is no failure: a test (`[ … ]`, `test`), `command -v`, a search that found nothing (status 1), a difference found (status 1).
+  - Why: the log is the evidence — from it you find the cause of a failure without running again, and the operator reads the same log in the task's output; the verdict is what you and the operator rely on.
+  - So filter as you like to see what matters, and read the log for more.
```

### prompt.guidelines.wait_on_completion (changed)

```diff
@@ -1,6 +1,6 @@
 Long work:
   - bash is for quick commands only: its timeout is required, and at most 30 seconds.
-  - Start anything that may take longer with task_start: builds, test suites, installs, deploys, network calls that may hang, servers, watchers. Give it a name and timeout_s: a number for a task with a result, null for a process that runs until stopped.
+  - Start anything that may take longer with task_start: builds, test suites, installs, deploys, network calls that may hang, servers, watchers. Give it a name, timeout_s and expect_s: numbers for a task with a result, null for a process that runs until stopped.
   - Why: the operator sees a task and can stop it, and you go on with your work meanwhile.
   - Do not start background processes from bash (`&`, `nohup`).
   - When your next step needs a task's result, end the run: the task's end starts a new run.
```

### tools.bash.description (changed)

```diff
@@ -1,5 +1,5 @@
 Run a quick command in the session's shell and wait for it.
 - timeout is required, at most {{BASH_MAX_S}} seconds; the command is stopped when it reaches it. Anything that may take longer: start it with task_start.
-- The whole output is saved to stdout.log, stderr.log and combined.log, in a directory of the call's own. The answer gives the exit status, the size of each stream, that directory, and the output: all of it when short; otherwise the first {{EXCERPT_HEAD_LINES}} and last {{EXCERPT_TAIL_LINES}} lines and how many lines are not shown.
-- Write the command as it is: no `| head`, `| tail`, `| sed -n`, `| cut`, `| awk 'NR…'`, no output sent to a file or /dev/null (`>`, `>>`, `2>`, `&>`), no `tee`. Such commands are refused without running; read more from the logs instead.
-- Allowed: reading part of a file (`head -50 file`, `sed -n 10,20p file`), trimming inside `$(…)`, `<(…)`, `$?`, `2>&1`, a pipe into a command that keeps every line (`| rg`, `| jq`, `| sort`, `| wc -l`).
+- Write the command as you need it: your filters and redirects shape only what you are shown; the whole output and the status of every command in it are recorded.
+- The answer: the verdict (and which command failed), the last {{ANSWER_LINES}} lines of what the command showed (at most {{ANSWER_CHARS}} characters), and the path of the whole log (combined.log, each line stamped with its time), always.
+- The verdict counts every command that ran: nothing after a failure (`; echo …`, `|| true`, `exit 0`) changes it.
```

### tools.bash.output.|0.failed (added)

```diff
@@ -1 +1 @@
-
+The command in it that failed, as written, and its status (the verdict)
```

### tools.bash.output.|0.stderr (changed)

```diff
@@ -1 +1 @@
-The whole stderr, when at most {{STREAM_MAX_MB}} MB (else only its log)
+What the command showed on stderr, exactly as printed, when at most {{STREAM_MAX_MB}} MB (else only its log)
```

### tools.bash.output.|0.stdout (changed)

```diff
@@ -1 +1 @@
-The whole stdout, when at most {{STREAM_MAX_MB}} MB (else only its log)
+What the command showed on stdout, exactly as printed, when at most {{STREAM_MAX_MB}} MB (else only its log)
```

### tools.task_output.description (changed)

```diff
@@ -1 +1 @@
-Read a command task's output, running or ended: `stream` combined (default), stdout or stderr; from a byte offset (`next` continues; a page of whole lines), the last lines (50 when nothing else is asked), or the lines matching a pattern. Its lines come as a terminal shows them (a progress line as it ended, no escape sequences); the logs keep them as written. A subagent's result is its report (task_get).
+A command task's block, running or ended: the same as its events give (the verdict or its state, the last lines of what it showed, its whole log). Asked for lines, they come from its whole log, stamped: from a byte offset (`next` continues; a page of whole lines), the last lines, or the lines matching a pattern (matched after the stamp). Its lines come as a terminal shows them (a progress line as it ended, no escape sequences). A subagent's result is its report (task_get).
```

### tools.task_start.description (changed)

```diff
@@ -1 +1 @@
-Start a task: `command` (a shell command in its own process group with the session's environment and secrets; its output goes into a directory of its own, like bash's: `stdout.log`, `stderr.log`, `combined.log`; its end event gives the exit status, each stream's size, the logs and the output: all of it when short, otherwise its first 20 and last 80 lines and how many are not shown) or `subagent` (a task for a named subagent: a session like yours, on the same hub, that sees nothing of this conversation). Exactly one of the two. Returns the task at once (a subagent in the `foreground`: after its end); its end comes as an event.
+Start a task: `command` (a shell command in its own process group with the session's environment and secrets, recorded as bash's: its whole output in a directory of its own; its end event gives the same block as bash's answer: the verdict, the last lines of what it showed, the path of its whole log) or `subagent` (a task for a named subagent: a session like yours, on the same hub, that sees nothing of this conversation). Exactly one of the two. Returns the task at once (a subagent in the `foreground`: after its end); its end comes as an event.
```

### tools.task_start.guidelines.0 (changed)

```diff
@@ -1,11 +1,12 @@
 Tasks:
   - A task is a command or a subagent, started with task_start. Each task ends with an event. You get each event once.
   - A command with a result (a build, tests, an install, a deploy) gets `timeout_s`: the longest it may take. It is stopped after that. Choose it from what the work needs, with room for a slow machine.
-  - A background process (a server, a watcher) gets `timeout_s: null`. It runs until it is stopped.
+  - It also gets `expect_s`: how long its work should take. When it runs longer, an event says so, with its latest lines and how long it has been quiet; decide then whether to wait or stop it. Another follows each time the time doubles.
+  - A background process (a server, a watcher) gets `timeout_s: null` and `expect_s: null`. It runs until it is stopped.
   - Give every command a short `name`: the operator sees it in the list of tasks.
   - Start a task your next step does not need, and go on with your work. Start several tasks at once when they do not depend on each other.
   - When your next step needs a task's result, end the run. The task's end starts a new run.
-  - While a task runs, you may read its output with `task_output`. Do not check it in a loop: its end comes to you by itself.
+  - While a task runs, `task_output` gives the block its end will give, as it is now. Do not check it in a loop: its end comes to you by itself.
   - `task_list` lists the tasks, one row each. `task_get` shows one task whole, with its events.
   - `event_list` lists the journal's events, extensions' events too, one row each. `event_get` shows one event whole.
   - `task_send` writes to a running task. `task_stop` stops one.
```

### tools.task_start.parameters.command.expect_s (added)

```diff
@@ -1 +1 @@
-
+How long its work should take, in seconds: past it, and each time the time doubles, an event says it runs longer than expected. null for a background process.
```

## current-fable

No text of its own changed.

## current-points

No text of its own changed.

## current-prose

No text of its own changed.
