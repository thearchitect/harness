# Sessions

A session is the hub's: its file lives on the hub's machine under
`~/.harness/hub/sessions/--<its folder>--/` (pi's format), its agent runs there, in the folder its
file names. Its tab, its draft and what the window shows are the workspace's and the client's
([architecture.md](../architecture.md)).

## Copying a session, moving a project

A session works in the folder it started in. To try another way from where it is, or to go on with
it in another folder — a project moved or copied, a session to be carried into another checkout —
fork it:

- **`/fork`** copies the session. It opens the choice of a new session's folder under the heading
  `Copy <session> to`, browsing the session's own folder with `· this folder` chosen: Enter copies it
  there, `←` and `→` reach another folder. The copy, named `<session> fork` (rename it in the panel),
  opens as a new tab right after the original, with an empty field; the original stays as it is,
  with its draft. A session that is working is copied once it is idle.
- **A session whose folder is gone** (moved, removed) does not start: its tab opens the same choice
  under `<folder> is gone: fork <session> into`. Nothing else can be done with it there.

The fork is the library's own, as its command line forks a session: a new session with a new id and
the whole history, its header's parent the original. Started in the new folder:

- **magic-context takes the original's state** — the session's history it compressed, its tags,
  notes and facts — by its own inheritance for pi's forks: the session goes on as it was;
- **the model is told once**, with your next message, where the history's paths were: that the
  session works in the new folder now, that paths under the old one refer to the old location, and,
  when the old folder still exists (a copy), never to change files there. The message shows in the
  transcript.

A project's memory in magic-context follows the project by its git repository; a folder without
git is known by its path, and its memory does not follow it to another.

## What a request cost

The transcript tells, in yellow, a cache miss (the previous request's prompt billed again; after a
model switch or an idle gap, it says so), what a compaction billed and reasoning a provider dropped,
as pi does. A miss's causes follow it, a line each, when the agent saw them: before each request it
compares what goes to the provider with the request before (`core/prefix-change.ts`) and records
what of the cached prefix changed as a hidden `harness-prefix-change` entry — the history rewritten
from a message on (magic-context's compaction), another system prompt, other tools. A new start
on purpose (a pi compaction, a move in the tree, another model) is compared with nothing.
