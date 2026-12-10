# Browsers

harness gives the models a real Chromium (Patchright: the Playwright API without automation marks)
in two kinds:

- **The machine's browsers**: `default` and the ones you make. You work in them, and the models with
  you: logins, extensions and the system's keychain work, downloads go where the browser puts them.
  Each has its own profile (`~/.harness/browser/profiles/<id>`, its name in
  `~/.harness/browser/profiles.json`).
- **A session's own profile** (`<session workspace>/browser/<site>`): headless, for one session's
  work; a model shows it to you in a window when it needs you.

Both are kept by the **browser host**, a child of your hub: it starts at the first use, and stops
with the hub — the browsers close with it, their profiles stay. A hub held by a harness window lives
as long as that window; run the hub as a service for browsers that stay
([hub.md](hub.md)). Where no window can be shown (a server), the browsers run headless.

## Opening and managing them

`/browser` in a window lists this machine's browsers in the editor's place:

| Key | What it does |
|---|---|
| ↑ ↓ | Another browser; a name typed is applied |
| typing | Renames the selected browser (`default` keeps its name) |
| Enter | Opens it, or brings it to the front; on `+ new`, makes a browser of the name typed and opens it |
| Ctrl+D | Removes the selected browser and its profile: asked, then a second Ctrl+D (`default` stays) |
| Esc | Close; a name typed and not applied is dropped |

A name is unique, at most 40 characters, without `/` and `@`. The list follows the hub: a change in
another window shows at once. The command line does the same without a window, through the running
hub (it never starts one):

```bash
harness browser run [name]   # open one (default), or bring it to the front
harness browser list         # the browsers, open or closed
```

## Working with a model

A model works in a tab of its own, in a window of its own (opened behind yours). It sees your tabs in
a list — their titles and addresses — and reads or acts in one only when you point at it ("this
tab"); it never navigates or closes your tabs unasked. A dialog of your tab (alert, confirm) is
yours; one of the model's tab is dismissed and told to the model. Models do not make browsers: they
ask you.

## A session on another machine

A session on another hub (a workstation, a server) can work in this machine's browsers, through your
window: when the active session runs on another hub, `/browser` has a row **share with `<hub>`**.
Switched on, that hub's sessions get a server `browser-on-<machine>` — this machine's browsers —
and their scripts run here, in this machine's browser host. It works while the window is connected
to both hubs; with the window closed, its calls say the machine is not reachable.

The switch is this client's setting `mcp.offerTo` ([settings.md](settings.md)): the MCP servers of
this machine each hub may use (`{ "<hub>": ["browser"] }`); the other bundled servers (`lightpanda`,
`playwright`, `chromium-devtools`) can be lent the same way.
