# Skills

Skills are pi's ([skills.md](../../pi/coding-agent/docs/skills.md)): a directory with `SKILL.md`
whose description the model sees in `<skills>` and whose text it reads when the task matches.

Where harness takes them from, in this order of precedence:

1. The project: `.harness/skills/` of the session's directory (every project is trusted).
2. The user: `~/.harness/agent/skills/`.
3. The bundle: `packages/extension/src/skills/` (`web-research`, `testing`; `documents` when the
   bundled documents tools are installed, `server` on a shared server's hub) and the skills of
   bundled tools (the manifest's `skills`, e.g. cage's).

A new or changed skill is picked up when an agent starts (a new session, or a session opened
again); in a running session a skill it loaded reloads by itself when its file changes (after the
run, if one is going), a new one on `/reload` (Ctrl+R): its `loaded` table shows the new set. Check it by
asking the model what skills it sees.
