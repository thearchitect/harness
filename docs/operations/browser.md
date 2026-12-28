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

Both are kept by the **browser host**, a child of your hub: it starts at the first use (at once, when
the machine's browser runs), and stops with the hub.

The machine's browser outlives the hub: a hub stopped, restarted or updated, your tabs, their pages
and the browser's way out stay as they are. A small process of its own, its **holder**
(`harness-browser-holder`), runs Chrome and keeps the protocol's pipe to it; the next hub takes the
browser as it finds it. The models' tabs close as their hub stops (a hub that crashed leaves them to
the next, which closes them); your tabs never do. The browser ends when you quit it (its holder ends
with it), and opens again by the next use, its tabs back. On Linux the holder runs as a service of
yours (`systemd-run --user`): a hub's service stopped would otherwise end it; without a service
manager of yours (a server, a container) the browser ends with the hub's service, which the hub's
log says (`browser_holder_unscoped`). A session's own profile closes with the hub (as Chrome
closes: the session saved), its profile stays.

The holder's state is `~/.harness/run/browser/` (its socket, its processes, what the hub left for
the next), its log `harness logs --source browser-holder`. A new version of Chrome starts working
when you quit the browser and it opens again; a restart from inside Chrome (`chrome://restart`)
takes it out of harness's hands. On Linux a hub outside your graphical session (a system
service, a hub over ssh) opens its windows in it: at each launch it asks your service manager
(`systemctl --user show-environment`) for the session's display and bus, which the session gives it
— the bus is also what the browser's keyring is reached by. Where no window can be shown (a server,
nobody logged in), the browsers run headless. Its log is in the hub's: `harness logs --source browser`.

The browser has harness's extension (its button in the toolbar, named harness), loaded by the hub
as it takes the browser: it sets the browser's way out as the hub's providers' proxy settings say
([proxy.md](proxy.md)), and shows it. It also tells the hub which tab is in front of the window you
were in last (a model's `active` tab), puts each session's tabs in a group of their own (named after
the session, a color of its own), and loads a tab Memory Saver discarded again in its place, its
history kept, when a model works in it. Removing or turning it off leaves the browser on its own
proxy, which goes the providers' proxy whenever that is on; the next hub loads it again.

## Sending from it to a session

The browser's menu (right click) has harness: **Send selection**, **Send link**, **Send page
address**, **Send visible area**, **Send whole page**. What you send goes into the message of the
session shown in the harness window you worked in last (a key or a click in a window makes it that
one), at its end, and is not sent: a text as it is (a long one as a file, as a paste does), an
address, a picture as a file among the session's attachments (`@path`), on the session's hub
whichever hub runs the browser. A whole page taller than a picture holds (16 384 pixels) is cut, and
the window says so. With no session shown the window says so; with no window open, or no hub
running, nothing is sent and the extension's window says why (its badge `!`).

**Send as a secret** (on a selection or a field) gives the selected text, or the field's whole
value, to the session as a secret, as an `ask_secret` answer is (`$EXAMPLE_COM_SECRET`, made its own
with `_2`, `_3`… when the name is taken): the message gets its name, the value goes from the
browser's hub to the session's agent and is in no log.

## Secrets in a model's scripts

A session's secrets never go into a script's text. The script names the ones it fills in, and
`secrets.fill(field, NAME)` types one in; `secrets.take(field, NAME)` keeps a field's value as a new
secret of the session. The values go between the session's agent and the browser by the session's
hub (a lent browser's too, through the call), are masked in the text the call returns, and are in
no log. A screenshot is not masked: the browser skill tells the model to take a secret before it
pictures a page.

## Opening it

`/browser` (ctrl+b) in a window opens this machine's browser, or brings it to the front. The command line
does the same without a window, through the running hub (it never starts one) — with no hub, the
browser that runs is reached directly, and a closed one waits for a hub; with a link it opens
it, a new tab in front of your front window (beside the tabs it restores when it opens now):

```bash
harness browser run [URL]
```

### Harness Browser

The hub, at its start, places the machine's browser among the system's browsers and keeps it
current: you start it like any browser (Spotlight, Launchpad, a launcher such as rofi), and it can
be the system's web browser — every link you open elsewhere (a mail, a chat, the terminal) then
opens in it, a new tab in front:

```bash
harness browser default   # make it the system's web browser
```

- macOS: `~/Applications/Harness Browser.app`, a small app of the bundle: started, it opens the
  browser; given a link, it hands it to `harness browser run` and quits. `harness browser default`
  asks macOS to make it the default: macOS asks you to confirm. With no hub running, a link is told
  in an alert, not lost silently.
- Linux: a desktop entry `harness-browser.desktop` (`~/.local/share/applications`), a web browser to
  launchers; `harness browser default` makes it the default by `xdg-settings`.

Another browser becomes the default again by the system's own setting (macOS: System Settings →
Desktop & Dock → Default web browser; Linux: `xdg-settings set default-web-browser …`).

### Your browser's data

While harness's browser has no profile yet, `harness browser default` first carries the data of
the browser you used into it; `harness browser import [--from DIR]` does that alone:

- from Chrome on macOS (`~/Library/Application Support/Google/Chrome`), from Chromium, else Chrome,
  on Linux (`~/.config/chromium`, `~/.config/google-chrome`); `--from` names another;
- all of it, every profile: bookmarks, history, logins (cookies), passwords, extensions, open tabs
  — without the caches, which Chrome makes again. Logins and passwords stay readable: Chrome reads
  them with the same key of the system (macOS's keychain, the Secret Service on Linux);
- its settings then follow harness's policy (below), laid over the data at the browser's next open;
- the source is left as it is.

It is refused, and the default left as it is: while the browser it comes from runs (quit it
first), while harness's browser runs, when harness's browser already has data (two browsers' data are not merged), or when the
source is of a later browser than harness's (Chrome opens no profile of a later version).

A link opens through the running hub (or, without one, in the browser that runs). Chrome comes
with harness's updates, from the browser's next open. After a crash its tabs come back too, the
page that crashed it among them.

It can go out through the providers' proxy: [proxy.md](proxy.md#the-browser).

### An earlier harness

An earlier harness had named browsers, each with its profile: the first start of this one moves
`default`'s profile to `~/.harness/browser/profile` and keeps the others' in
`~/.harness/browser/profiles-unused` (never deleted; the hub's log says so at each start while it
is there). It does not move a profile a Chrome still runs on: close the browser (the older hub) and
start again.

## A new profile

The profile, made by harness the first time (or imported, laid over your data once), starts with:

| Setting | Value |
|---|---|
| Theme | dark |
| Tabs | on the side (vertical) |
| Forward button, bookmarks bar on every tab | shown |
| Translating pages, saving passwords | off (sync brings your passwords) |
| Memory Saver | on, at its most |
| Energy Saver | on battery |
| Chrome's internal pages (`chrome://discards`, …) | on |

Chrome runs with one flag of its own, `--disable-renderer-backgrounding`: a background tab keeps its
process's priority (the model works in background tabs; a busy machine would starve them for minutes),
while its timers are throttled as in any Chrome.

Notifications, the sites' permissions and the downloads' folder are Chrome's own. You change any of it
as in any Chrome; harness never touches a profile that exists after that. The rest of your settings comes with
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
window: that hub's sessions get a server `browser-on-<machine>` (`<machine>`: `<user>@<short host>`
of this machine, `@` and dots as `-`) — this machine's browser — and
their scripts run here, in this machine's browser host. It works while a window of this machine is
connected to both hubs; when the last one closes, the server leaves that hub's sessions (a call in
flight says the machine is not reachable).

It is on for every hub you connect to until you switch it off: the panel's HUB tab of that hub,
LENDING, the row **browser** (`/panel lend.browser`). While it is on, the agents of that hub can work
in the browser you are logged in with, so switch it off for a hub that is not yours.

The other servers of this machine are lent the same way, each its own row of LENDING: `desktop`,
the servers of your `~/.harness/agent/mcp.json`. The switches are this client's setting
`mcp.withheldFrom` ([settings.md](settings.md)); a server with `lend: false` is never lent
(`lightpanda`, `playwright`, `chromium-devtools`: [tools.md](../extending/tools.md)).
