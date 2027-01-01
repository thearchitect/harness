// The command line's commands as data (no module of the window or the hub is loaded here): the help
// (`harness --help`), the dispatch in main.ts, and the shell's completions (complete.ts) are made of
// them. A command: its words, its flags, its arguments, one line of help.

import { PERMISSION_SERVICES } from "#protocol/permissions.ts";

/** What a value completes to: files, directories, fixed words, or a list read at the moment of completing. */
export type ValueKind = { kind: "file" } | { kind: "dir" } | { kind: "words"; words: string[] } | { kind: "dynamic"; list: DynamicList } | { kind: "none" };

/** The lists read while completing (complete.ts): this client's remote hubs, this machine's devices, its hub's direct list, the banners' fonts and frames. */
export type DynamicList = "remotes" | "devices" | "direct" | "fonts" | "boxes";

export type Flag = { name: string; short?: string; value?: ValueKind; help: string };

export type Command = {
  /** Its words after `harness`: `["hub", "device", "add"]`; `[]` for the window itself. */
  path: string[];
  /** The usage after its words: `[dir] [-c]`. */
  usage: string;
  help: string;
  flags?: Flag[];
  /** Its positional arguments in order; the last one repeats when `rest`. */
  args?: ValueKind[];
  rest?: boolean;
  /** Not in the help or the completions (run by harness itself). */
  hidden?: boolean;
};

const MODEL: Flag = { name: "model", short: "m", value: { kind: "none" }, help: "provider/family[:thinking] or an id" };

export const COMMANDS: readonly Command[] = [
  {
    path: [],
    usage: "[dir] [-c] [--session <id>] [-m <model>]",
    help: "the TUI: without dir the window as it was; with dir a new session in it (. is here); -c the latest of dir",
    flags: [{ name: "continue", short: "c", help: "the latest session of dir" }, { name: "session", value: { kind: "none" }, help: "a session by its id" }, MODEL],
    args: [{ kind: "dir" }],
  },
  { path: ["hub"], usage: "[--config F]", help: "the user's hub as a service (without a window)", flags: [{ name: "config", value: { kind: "file" }, help: "its configuration" }] },
  { path: ["hub", "attach"], usage: "", help: "stdio to this machine's running hub (what ssh runs)" },
  { path: ["hub", "device", "add"], usage: "[name]", help: "pair a device with the hub" },
  { path: ["hub", "device", "list"], usage: "", help: "the devices paired with the hub" },
  { path: ["hub", "device", "rename"], usage: "<name> <new>", help: "rename a device", args: [{ kind: "dynamic", list: "devices" }, { kind: "none" }] },
  { path: ["hub", "device", "revoke"], usage: "<name>", help: "revoke a device (it is disconnected at once)", args: [{ kind: "dynamic", list: "devices" }] },
  { path: ["hub", "agents"], usage: "", help: "the hub's agents, and whether they work (a restart stops them)" },
  {
    path: ["hub", "network"],
    usage: "[on|off] [--listen h:p] [--proxy] [--url U]",
    help: "its network access (behind a TLS proxy)",
    flags: [
      { name: "listen", value: { kind: "none" }, help: "host:port" },
      { name: "proxy", help: "behind a TLS proxy" },
      { name: "no-proxy", help: "not behind a proxy" },
      { name: "url", value: { kind: "none" }, help: "its public address" },
    ],
    args: [{ kind: "words", words: ["on", "off"] }],
  },
  {
    path: ["hub", "proxy"],
    usage: "[on|off] [--url U | --stdin]",
    help: "the proxy its agents reach their model providers through",
    flags: [
      { name: "url", value: { kind: "none" }, help: "socks5://, http:// or themakers-proxy+https://, without credentials" },
      { name: "stdin", help: "the whole address from stdin, its credentials inside" },
    ],
    args: [{ kind: "words", words: ["on", "off"] }],
  },
  { path: ["hub", "proxy", "browser"], usage: "[on|off]", help: "the machine's browser through it too, at once", args: [{ kind: "words", words: ["on", "off"] }] },
  { path: ["hub", "proxy", "webrtc"], usage: "[on|off]", help: "the browser's calls through it too; off, they show this machine's address", args: [{ kind: "words", words: ["on", "off"] }] },
  { path: ["hub", "proxy", "direct"], usage: "[list]", help: "what goes past that proxy, besides loopback and private networks" },
  { path: ["hub", "proxy", "direct", "add"], usage: "<host>", help: "a name, *.name (its subdomains), an address or a network goes past it", args: [{ kind: "none" }] },
  { path: ["hub", "proxy", "direct", "remove"], usage: "<host>", help: "it goes through the proxy again", args: [{ kind: "dynamic", list: "direct" }] },
  {
    path: ["hub", "service", "install"],
    usage: "[--config F]",
    help: "macOS: the hub as a launchd service, through Harness.app (after a window's hub)",
    flags: [{ name: "config", value: { kind: "file" }, help: "its configuration" }],
  },
  { path: ["hub", "service", "remove"], usage: "", help: "macOS: the service unloaded and removed" },
  { path: ["hub", "service", "status"], usage: "", help: "macOS: the service installed, loaded, its pid; whether the hub answers" },
  { path: ["hub", "router"], usage: "--config F", help: "a machine's one address in front of its users' hubs", flags: [{ name: "config", value: { kind: "file" }, help: "its configuration" }] },
  { path: ["connect"], usage: "<ssh://user@host | link>", help: "another machine's hub, over SSH or by a pairing link", args: [{ kind: "none" }] },
  { path: ["remote", "list"], usage: "", help: "other machines' hubs this client connects to" },
  { path: ["remote", "remove"], usage: "<name>", help: "forget a hub this client connects to", args: [{ kind: "dynamic", list: "remotes" }] },
  { path: ["browser", "run"], usage: "[URL]", help: "open this machine's browser, or bring it to the front; a link in it", args: [{ kind: "none" }] },
  { path: ["browser", "default"], usage: "", help: "make it the system's web browser: every link opens in it (your browser's data carried in first)" },
  {
    path: ["browser", "import"],
    usage: "[--from DIR]",
    help: "carry the system's browser's data into it (it has none yet)",
    flags: [{ name: "from", value: { kind: "dir" }, help: "a browser's data directory" }],
  },
  { path: ["app"], usage: "", help: "the app in a window, on this user's hub" },
  { path: ["permissions"], usage: "", help: "Harness.app's macOS permissions on this machine: each one's state, through the running hub" },
  {
    path: ["permissions", "request"],
    usage: "<service> [target]",
    help: "ask for one: macOS's question while it was never answered, else its System Settings pane",
    args: [{ kind: "words", words: [...PERMISSION_SERVICES] }, { kind: "none" }],
  },
  {
    path: ["logs"],
    usage: "[options]",
    help: "the logs of the hub, its agents and this client",
  },
  {
    path: ["output"],
    usage: "<b57|t12|<session>/t12> [--lines a:b] [--channel stdout|stderr|file|shown] [--screen] [--styles]",
    help: "a command's output as plain text, whole (a bash call's, a task's; in a command, of its own session)",
  },
  {
    path: ["keys"],
    usage: "[--list|--check [--wait s] [--skip k,...] [--out f]] [--json]",
    help: "what harness receives from this terminal, key by key; --list: the keys it expects; --check: each asked for in turn",
    flags: [
      { name: "list", help: "the keys harness expects" },
      { name: "check", help: "each key asked for in turn" },
      { name: "wait", value: { kind: "none" }, help: "seconds to wait for each key" },
      { name: "skip", value: { kind: "none" }, help: "keys not asked for" },
      { name: "out", value: { kind: "file" }, help: "where the report goes" },
      { name: "json", help: "as JSON" },
    ],
  },
  { path: ["secret", "set"], usage: "<ref> <VARIABLE> --stdin", help: "keep a value from stdin in your store of secrets (harness:, mcp:<server>.env, user:<name>.env)", flags: [{ name: "stdin", help: "the value from stdin" }], args: [{ kind: "none" }, { kind: "none" }] },
  {
    path: ["secret", "run"],
    usage: "[--no-mask] <ref>... - <command>",
    help: "a command with the secrets' variables (its output masked, or as it is with --no-mask)",
    flags: [{ name: "no-mask", help: "the command's output as it is (a stream another program reads)" }],
    args: [{ kind: "none" }],
    rest: true,
  },
  { path: ["secret", "get"], usage: "<ref>:<VARIABLE>", help: "a value on stdout (for an mcp.json's !command)", args: [{ kind: "none" }] },
  { path: ["secret", "list"], usage: "", help: "the secrets and their variables' names, never a value" },
  { path: ["secret", "reencrypt"], usage: "", help: "every secret encrypted again for every key of the store (a new machine's)" },
  {
    path: ["telegram", "login"],
    usage: "[--machine <machine>]",
    help: "a Telegram session of this machine (or another of your store) for the agents, kept in your store of secrets",
    flags: [{ name: "machine", value: { kind: "none" }, help: "the machine the session is for (user@host)" }],
  },
  {
    path: ["doctor"],
    usage: "[--project dir] [--fix] [--all] [--json]",
    help: "the state of what harness keeps: its files by format, broken ones set aside, sessions, left-over locks, the store of secrets",
    flags: [
      { name: "project", value: { kind: "dir" }, help: "a project's sessions too" },
      { name: "fix", help: "restore last good copies, make the store of secrets ready" },
      { name: "all", help: "every project's sessions" },
      { name: "json", help: "as JSON" },
    ],
  },
  {
    path: ["diagram"],
    usage: "[file|-] [--format text|svg|png] [-o file] [--width N] [--charset unicode|ascii] [--theme default|dark|neutral|forest] [--scale N]",
    help: "a Mermaid diagram as text, SVG or PNG: exit 1 on its error, 2 on a format its type cannot draw",
    flags: [
      { name: "format", value: { kind: "words", words: ["text", "svg", "png"] }, help: "text (the default), svg or png" },
      { name: "output", short: "o", value: { kind: "file" }, help: "the file it is written to (stdout without it)" },
      { name: "width", value: { kind: "none" }, help: "text: at most this many columns (a terminal's width by default)" },
      { name: "charset", value: { kind: "words", words: ["unicode", "ascii"] }, help: "text: its characters" },
      { name: "theme", value: { kind: "words", words: ["default", "dark", "neutral", "forest"] }, help: "svg and png: mermaid's theme" },
      { name: "scale", value: { kind: "none" }, help: "png: times the diagram's size (2 by default)" },
    ],
    args: [{ kind: "file" }],
  },
  {
    path: ["banner"],
    usage: "<text> [--size small|big | --font F] [--box D] [--comment P] [--width N] | --fonts | --boxes",
    help: "a banner of text in large letters on stdout: figlet's fonts, boxes' frames",
    flags: [
      { name: "size", value: { kind: "words", words: ["small", "big"] }, help: "small (the default) or big" },
      { name: "font", value: { kind: "dynamic", list: "fonts" }, help: "a font by its name (--fonts), not with --size" },
      { name: "box", value: { kind: "dynamic", list: "boxes" }, help: "a frame of boxes (--boxes)" },
      { name: "comment", value: { kind: "none" }, help: "a prefix before every line, frame included" },
      { name: "width", value: { kind: "none" }, help: "wrap at this many columns (80 by default)" },
      { name: "fonts", help: "the fonts: name, height, a sample" },
      { name: "boxes", help: "the frames' designs" },
    ],
    args: [{ kind: "none" }],
    rest: true,
  },
  {
    path: ["update"],
    usage: "[status|run|prepare|bump|build|switch|cancel|rollback]",
    help: "harness updated in the configuration that installs it, by its recipe, without a hub: bump, build, switch (run: all three)",
    args: [{ kind: "words", words: ["status", "run", "prepare", "bump", "build", "switch", "cancel", "rollback"] }],
  },
  { path: ["completions"], usage: "bash|zsh|fish", help: "the shell's completions of harness, to install by hand", args: [{ kind: "words", words: ["bash", "zsh", "fish"] }] },
  { path: ["claude-bridge"], usage: "mcp", help: "run by Claude Code for harness (claude-code models)", hidden: true },
  { path: ["mcp", "bridge"], usage: "<machine> <server>", help: "an MCP server another machine lends, over stdio (run by a session)", hidden: true },
  { path: ["__complete"], usage: "<shell> <word> <words...>", help: "the completions of a command line (run by the shell's script)", hidden: true },
  { path: ["__apps"], usage: "", help: "the Harness app and Harness Browser among the system's apps (run by an install)", hidden: true },
];

/** `harness --help`: every command but the hidden ones, aligned. */
export function helpText(): string {
  const shown = COMMANDS.filter((command) => command.hidden !== true);
  const heads = shown.map((command) => ["harness", ...command.path, command.usage].filter((part) => part !== "").join(" "));
  const width = Math.min(48, Math.max(...heads.map((head) => head.length)) + 2);
  const lines = shown.map((command, index) => {
    const head = heads[index] ?? "";
    return head.length < width ? `${head.padEnd(width)}${command.help}` : `${head}\n${" ".repeat(width)}${command.help}`;
  });
  return `${[...lines, "harness --version                             its version", ""].join("\n")}`;
}

/** The command a command line names (its longest matching words), and the words after them. */
export function commandOf(argv: readonly string[]): { command: Command; rest: string[] } {
  let best: Command | undefined;
  for (const command of COMMANDS) {
    const matches = command.path.length > 0 && command.path.every((word, index) => argv[index] === word);
    if (matches && (best === undefined || command.path.length > best.path.length)) {
      best = command;
    } else {
      // another command
    }
  }
  const window = COMMANDS.find((command) => command.path.length === 0);
  if (window === undefined) {
    throw new Error("the window's command is missing");
  } else {
    return best !== undefined ? { command: best, rest: argv.slice(best.path.length) } : { command: window, rest: [...argv] };
  }
}
