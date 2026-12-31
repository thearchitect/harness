# harness documentation

harness is a multi-session coding agent platform: a user's hub runs their agents on its machine and
serves their devices; the TUI (`harness`) and the app are clients of one protocol. Its agents are
built on pi as a library (its runtime, sessions, models, extension API and TUI components). These
documents describe harness — its paths, commands and behavior; for the library's API they link to
pi's documents of the version in this bundle (`../pi/coding-agent/docs/`), the reference of that
API only: where they speak of pi as a program (its home directory, its project directory, its
commands), harness's documents say what holds here.

## Which document for which task

| Task | Read |
|---|---|
| Understand the parts, processes and boundaries | [architecture.md](architecture.md) |
| Write a tool or an extension that works with every client | [extending/tools.md](extending/tools.md) |
| Add a skill | [extending/skills.md](extending/skills.md) |
| Write or change a text for the model: the system prompt, a tool's description or answer, a skill | [extending/prompt-style.md](extending/prompt-style.md) |
| Tasks, events (an extension's too) and subagents; run one in the foreground | [extending/subagents.md](extending/subagents.md) |
| Add or change a theme | [extending/themes.md](extending/themes.md) |
| Name a model without its version | [extending/models.md](extending/models.md) |
| Test a change, look at the screens, drive a stand | [extending/testkit.md](extending/testkit.md) |
| Measure how models plan with harness: instruction sets × models on frozen cases | [extending/bench.md](extending/bench.md) |
| Add a document harness keeps, change a format, move files between layouts | [extending/data.md](extending/data.md) |
| Talk to an agent (records, snapshot and stream) | [protocol/hap.md](protocol/hap.md), [reference](protocol/reference/hap.md) |
| Talk to a hub | [protocol/hub.md](protocol/hub.md), [reference](protocol/reference/hub.md) |
| Install and configure harness: a flake of your own, the bundled tools, your packages for harness | [operations/install.md](operations/install.md) |
| Run a hub, pair devices | [operations/hub.md](operations/hub.md) |
| Windows (WSL2, best effort) | [operations/windows.md](operations/windows.md) |
| The agents' model providers through a proxy (SOCKS5, HTTP, themakers/proxy) | [operations/proxy.md](operations/proxy.md) |
| The browser you work in with the models (`/browser`, `harness browser`); a session on another machine in this one's | [operations/browser.md](operations/browser.md) |
| Reviewing a branch in the working copy, fixes committed on top (`git review`) | [operations/git-review.md](operations/git-review.md) |
| A session in another folder: a moved project, `/fork` | [operations/sessions.md](operations/sessions.md) |
| Open the app (`harness app`, a hub's address), its settings | [operations/app.md](operations/app.md) |
| NixOS | [operations/nixos.md](operations/nixos.md) |
| Fly.io | [operations/fly.md](operations/fly.md) |
| Settings and files in `~/.harness` | [operations/settings.md](operations/settings.md) |
| Mermaid diagrams: how clients draw them, `harness diagram` | [operations/diagrams.md](operations/diagrams.md) |
| Banners: `harness banner`, its fonts and their licences, the model's `banner` tool | [operations/banners.md](operations/banners.md) |
| The keys, by group; the help (ctrl+h); what harness receives from a terminal (`harness keys`) | [operations/keys.md](operations/keys.md) |
| A key does not arrive, the terminal or multiplexer gets in the way: set up the operator's stack | [operations/environment.md](operations/environment.md) |
| Where harness keeps what, versions, a broken file, `harness doctor` | [operations/data.md](operations/data.md) |
| What the app does with your data | [legal/privacy.md](legal/privacy.md) |

## Sources

The sources ship next to these documents (`../src/`): `packages/<name>/src/`, each package with
its own responsibility ([architecture.md](architecture.md#packages)). The pi packages' type
declarations (`../pi/<package>/dist/*.d.ts`) are the contract of the pi API.
