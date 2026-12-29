# Skills

Skills are pi's ([skills.md](../../pi/coding-agent/docs/skills.md)): a directory with `SKILL.md`
whose description the model sees in `<skills>` and whose text it reads when the task matches.

Where harness takes them from, in this order of precedence:

1. The project: `.harness/skills/` of the session's directory (every project is trusted).
2. The user: `~/.harness/agent/skills/`.
3. The bundle: the instruction set's skills (`skills` of a set in
   `packages/extension/src/instructions/`, the same in every current set: `web-research`, `testing`,
   `system-config`, `browser`, `harness-settings` and `telegram-setup` (not a subagent's); `documents` when the bundled documents tools are installed,
   `server` on a shared server's hub) and the skills of bundled tools (the manifest's `skills`:
   `cage`, `git-review`; `agent-desktop` where agent-desktop is installed, each as its tool gives it). A skill of the set is its files, kept in that one file: an agent lays them
   out at its start under `~/.harness/run/skills/<hash of their content>/<skill>/` and gives pi
   that `SKILL.md`, so a skill reads its other files beside it as before.

A bundled skill is turned off by the package: `.override { skills = { system-config = false; }; }`
([install](../operations/install.md)). The manifest names it (`disabledSkills`), agents leave it
out, and a rule of the prompt that comes with it (`prompt.skill_guidelines` of the instruction set) goes with it. A name the bundle has not fails the
evaluation. The remote image turns `system-config` off: its users' machines are not configured
from a server.

A skill may open tools (`packages/extension/src/core/skill-tools.ts`): tools too dangerous to be
reachable before their rules are read. They are registered unreachable; a successful `read` of the
skill's `SKILL.md` whole (no offset, no limit) in a run opens them, with their own exposure, and the
run's end closes them again (the skill's text may leave the context later). An agent the tools are
not for (a subagent) never opens them. A gate declares the skill that opens it and what it opens:
harness's own tools, or an MCP server's — the server registered with every tool hidden
(`toolExposure` `"*": "hidden"`), registered again with its own configuration to open it (pi
restarts the server's process each time), and in a subagent not registered at all. A call that still
comes to a closed tool is refused with the skill's name. `harness-settings` opens the
`harness_settings` tools ([settings.md](../operations/settings.md#settings-from-the-agent)); the
operator's own skill `telegram` opens the `telegram` server's
([tools.md](tools.md#telegram)): while he has not written it, the refusal and a failed `read` of
`~/.harness/agent/skills/telegram/SKILL.md` say so and that the `telegram-setup` skill writes it
with him.

A new or changed skill is picked up when an agent starts (a new session, or a session opened
again); in a running session a skill it loaded reloads by itself when its file changes (after the
run, if one is going), a new one on `/reload` (ctrl+r): its `loaded` table shows the new set. Check it by
asking the model what skills it sees.
