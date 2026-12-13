# Browsers

harness gives the models a real Chrome (Patchright: the Playwright API without automation marks) in
two kinds:

- **The machine's browsers**: `default` and the ones you make. You work in them, and the models with
  you: logins, extensions and the system's keychain work, downloads go where the browser puts them,
  and Chrome's tabs of the last session come back when one opens. Each has its own profile
  (`~/.harness/browser/profiles/<id>`, its name in `~/.harness/browser/profiles.json`).
- **A session's own profile** (`<session workspace>/browser/<site>`): headless, for one session's
  work; a model shows it to you in a window when it needs you.

A model works in a browser only when you ask it to: the `browser` skill tells it how, and its tools
say so.

Both are kept by the **browser host**, a child of your hub: it starts at the first use, and stops
with the hub — the browsers close with it (as Chrome closes: the session saved), their profiles
stay. A hub held by a harness window lives as long as that window; run the hub as a service for
browsers that stay ([hub.md](hub.md)). Where no window can be shown (a server), the browsers run
headless. Its log is in the hub's: `harness logs --source browser`.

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

## A new browser

A browser made by harness (and `default`, the first time) starts with:

| Setting | Value |
|---|---|
| Theme | dark |
| Tabs | on the side (vertical) |
| Forward button, bookmarks bar on every tab | shown |
| Translating pages, saving passwords | off (sync brings your passwords) |
| Memory Saver | on, at its most |
| Energy Saver | on battery |
| Chrome's internal pages (`chrome://discards`, …) | on |

Notifications, the sites' permissions and the downloads' folder are Chrome's own. You change any of it
as in any Chrome; harness never touches a profile that exists. The rest of your settings comes with
signing in to your Google account in it (sync).

A browser runs with Chrome's sandbox (but on Linux without a display: a server, a container), and on
macOS as its own app for the system's privacy checks: the first time a page asks for the camera or
the microphone, macOS asks for **Google Chrome**, once.

## Working with a model

A model is attached only to the tabs it works in:

- **its own tab**, a background tab of your front window (the tab you are on stays in sight), and
  the tabs it opens from it: they
  stay attached while its session lives — their dialogs are dismissed and told to the model — and
  close when it ends;
- **a tab of yours** you point it at ("this tab": `active`, or by its id) — for that call alone;
- **every other tab**: never. Chrome treats it as any tab: Memory Saver discards it, Energy Saver
  throttles it, a dialog in it (alert, confirm) is yours and stands in no model's way.

The model sees your tabs in a list (their titles and addresses, from the browser's own list) and
never navigates or closes your tabs unasked. A tab Memory Saver discarded keeps its place and its
id: a model's call on it loads it again in the background, the tab in your sight stays. A tab with a
dialog open (alert, confirm) does not answer until you answer it: the model is told so and asks you.
Models do not make browsers: they ask you.

## A session on another machine

A session on another hub (a workstation, a server) can work in this machine's browsers, through your
window: when the active session runs on another hub, `/browser` has a row **share with `<hub>`**.
Switched on, that hub's sessions get a server `browser-on-<machine>` — this machine's browsers —
and their scripts run here, in this machine's browser host. It works while the window is connected
to both hubs; with the window closed, its calls say the machine is not reachable.

The switch is this client's setting `mcp.offerTo` ([settings.md](settings.md)): the MCP servers of
this machine each hub may use (`{ "<hub>": ["browser"] }`); the other bundled servers (`lightpanda`,
`playwright`, `chromium-devtools`) can be lent the same way.
