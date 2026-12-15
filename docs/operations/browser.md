# Browsers

harness gives the models a real Chrome (Patchright: the Playwright API without automation marks) in
two kinds:

- **The machine's browser**: one, yours. You work in it, and the models with you: logins,
  extensions and the system's keychain work, downloads go where the browser puts them, and Chrome's
  tabs of the last session come back when it opens. Its profile is `~/.harness/browser/profile`.
- **A session's own profile** (`<session workspace>/browser/<site>`): headless, for one session's
  work; a model shows it to you in a window when it needs you.

A model works in a browser only when you ask it to: the `browser` skill tells it how, and its tools
say so.

Both are kept by the **browser host**, a child of your hub: it starts at the first use, and stops
with the hub — the browsers close with it (as Chrome closes: the session saved, its tabs back at
the next open), their profiles stay. A hub held by a harness window lives as long as that window; run the hub as a service for
browsers that stay ([hub.md](hub.md)). Where no window can be shown (a server), the browsers run
headless. Its log is in the hub's: `harness logs --source browser`.

## Opening it

`/browser` in a window opens this machine's browser, or brings it to the front. The command line
does the same without a window, through the running hub (it never starts one); `--url` opens a link
in it, a new tab in front of your front window (beside the tabs it restores when it opens now):

```bash
harness browser run [--url URL]
```

### Links

The machine's browser can be the system's web browser: every link you open elsewhere (a mail, a
chat, the terminal) opens in it, a new tab in front.

```bash
harness browser default        # make it the system's web browser
harness browser default --off  # no more
```

- macOS: harness places `~/Applications/Harness Browser.app` (a small app of the bundle: it hands
  each link to `harness browser run --url` and quits; macOS's list of browsers shows it, and its
  link to the harness it runs is kept current by the hub's start) and asks macOS to make it the
  default: macOS asks you to confirm. The same choice is in System Settings → Desktop & Dock →
  Default web browser. With no hub running, a link is told in an alert, not lost silently.
- Linux: a desktop entry `harness-browser.desktop` (`~/.local/share/applications`), made the default
  by `xdg-settings`.

A link opens through the running hub: the browser lives as long as the hub (a hub restart closes
it; its tabs come back at the next open), and Chrome comes with harness's updates.

### An earlier harness

An earlier harness had named browsers, each with its profile: the first start of this one moves
`default`'s profile to `~/.harness/browser/profile` and keeps the others' in
`~/.harness/browser/profiles-unused` (never deleted; the hub's log says so at each start while it
is there). It does not move a profile a Chrome still runs on: close the browser (the older hub) and
start again.

## A new profile

The profile, made by harness the first time, starts with:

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

## A session on another machine

A session on another hub (a workstation, a server) can work in this machine's browser, through your
window: when the active session runs on another hub, the panel (Ctrl+\\) has a switch **lend
browser** to that hub. Switched on, that hub's sessions get a server `browser-on-<machine>` — this
machine's browser — and their scripts run here, in this machine's browser host. It works while the window is connected
to both hubs; with the window closed, its calls say the machine is not reachable.

The switch is this client's setting `mcp.offerTo` ([settings.md](settings.md)): the MCP servers of
this machine each hub may use (`{ "<hub>": ["browser"] }`); the other bundled servers (`lightpanda`,
`playwright`, `chromium-devtools`) can be lent the same way.
