// The shell's completions of `harness` (commands.ts is what they know): `harness completions <shell>`
// prints a thin script for bash, zsh or fish; at every Tab the script runs
// `harness __complete <shell> <index> <words…>` (the launcher runs this module directly: nothing of
// the window or the hub loads), which prints the candidates — one a line, `word<TAB>help` — then
// one line that tells the shell what else it adds: `:file`, `:dir` or `:none`.
//
// The lists read while completing — this client's remote hubs, this machine's devices —
// come from their files and the running hub; one that cannot be read gives nothing, silently: a Tab
// prints nothing but candidates.

import { join } from "node:path";
import { homedir } from "node:os";
import { COMMANDS, type Command, type DynamicList, type ValueKind } from "./commands.ts";

export type Candidate = { word: string; help?: string };
export type Completion = { candidates: Candidate[]; add: "file" | "dir" | "none" };

/** What a dynamic list holds now. */
export type Lists = (list: DynamicList) => Promise<string[]>;

const shown = COMMANDS.filter((command) => command.hidden !== true);

/** The candidates of a value of a kind. */
async function valuesOf(kind: ValueKind | undefined, lists: Lists): Promise<Completion> {
  switch (kind?.kind) {
    case undefined:
    case "none":
      return { candidates: [], add: "none" };
    case "file":
      return { candidates: [], add: "file" };
    case "dir":
      return { candidates: [], add: "dir" };
    case "words":
      return { candidates: kind.words.map((word) => ({ word })), add: "none" };
    case "dynamic":
      return { candidates: (await lists(kind.list).catch(() => [])).map((word) => ({ word })), add: "none" };
    default:
      throw new Error(`unknown value kind ${JSON.stringify(kind satisfies never)}`);
  }
}

/** The completions of the word at `index` of a command line (`words[0]` is harness). */
export async function complete(words: readonly string[], index: number, lists: Lists): Promise<Completion> {
  const before = words.slice(1, index);
  const current = words[index] ?? "";

  // the command's words: as long as every word before is one of a command's words
  const deeper = shown.filter((command) => command.path.length > before.length && before.every((word, at) => command.path[at] === word));
  const exact = shown.find((command) => command.path.length === before.length && before.every((word, at) => command.path[at] === word));
  if (deeper.length > 0 && !current.startsWith("-")) {
    // each next word once, with the help of the command it is the last word of (none: a group's word)
    const next = [...new Set(deeper.map((command) => command.path[before.length] ?? ""))].map((word): Candidate => {
      const help = shown.find((command) => command.path.length === before.length + 1 && command.path.every((part, at) => part === [...before, word][at]))?.help;
      return help !== undefined ? { word, help } : { word };
    });
    // a command that is also a group (`harness hub`, the window): its own arguments too
    const own = exact !== undefined ? await argumentsOf(exact, [], current, lists) : { candidates: [], add: "none" as const };
    return { candidates: [...next, ...own.candidates], add: own.add };
  } else {
    const command = longest(before);
    return argumentsOf(command, before.slice(command.path.length), current, lists);
  }
}

/** The command a line's words name: the longest whose words begin it (the window when none). */
function longest(words: readonly string[]): Command {
  const named = shown.filter((command) => command.path.length > 0 && command.path.every((word, at) => words[at] === word)).sort((a, b) => b.path.length - a.path.length)[0];
  const window = COMMANDS.find((command) => command.path.length === 0);
  if (named !== undefined) {
    return named;
  } else if (window !== undefined) {
    return window;
  } else {
    throw new Error("the window's command is missing");
  }
}

/** A command's flags, a flag's value, or its next positional argument. */
async function argumentsOf(command: Command, given: readonly string[], current: string, lists: Lists): Promise<Completion> {
  const flags = command.flags ?? [];
  const flagOf = (word: string) => flags.find((flag) => word === `--${flag.name}` || (flag.short !== undefined && word === `-${flag.short}`));
  const previous = given.at(-1);
  const valued = previous !== undefined ? flagOf(previous) : undefined;
  if (valued?.value !== undefined) {
    return valuesOf(valued.value, lists);
  } else if (current.startsWith("-")) {
    return { candidates: flags.map((flag) => ({ word: `--${flag.name}`, help: flag.help })), add: "none" };
  } else {
    // the positional arguments given: the words that are no flags nor a flag's value
    let positional = 0;
    for (let at = 0; at < given.length; at += 1) {
      const flag = flagOf(given[at] ?? "");
      if (flag !== undefined) {
        at += flag.value !== undefined ? 1 : 0;
      } else if ((given[at] ?? "").startsWith("-")) {
        // an unknown flag
      } else {
        positional += 1;
      }
    }
    const args = command.args ?? [];
    const kind = positional < args.length ? args[positional] : command.rest === true ? args.at(-1) : undefined;
    return valuesOf(kind, lists);
  }
}

/** The lines `__complete` prints: the candidates (with their help where the shell shows it), then what the shell adds. */
export function completionLines(shell: string, completion: Completion): string[] {
  const described = shell === "fish" || shell === "zsh";
  return [...completion.candidates.map((candidate) => (described && candidate.help !== undefined && candidate.help !== "" ? `${candidate.word}\t${candidate.help}` : candidate.word)), `:${completion.add}`];
}

/** The script of a shell: what `harness completions <shell>` prints and the package installs. */
export function completionScript(shell: string): string {
  switch (shell) {
    case "bash":
      return [
        "# bash completion of harness (harness completions bash)",
        "_harness() {",
        '  local IFS=$\'\\n\' cur="${COMP_WORDS[COMP_CWORD]}" lines add',
        '  lines=($(harness __complete bash "$COMP_CWORD" "${COMP_WORDS[@]}" 2>/dev/null))',
        '  add="${lines[${#lines[@]}-1]}"',
        '  unset "lines[${#lines[@]}-1]"',
        '  COMPREPLY=($(compgen -W "${lines[*]}" -- "$cur"))',
        '  case "$add" in',
        '    :file) COMPREPLY+=($(compgen -f -- "$cur")) ;;',
        '    :dir) COMPREPLY+=($(compgen -d -- "$cur")) ;;',
        "  esac",
        "}",
        "complete -o filenames -F _harness harness",
        "",
      ].join("\n");
    case "zsh":
      return [
        "#compdef harness",
        "# zsh completion of harness (harness completions zsh)",
        "_harness() {",
        "  local -a lines values described",
        "  local add line",
        '  lines=("${(@f)$(harness __complete zsh $((CURRENT - 1)) "${words[@]}" 2>/dev/null)}")',
        "  add=${lines[-1]}",
        "  lines=(${lines[1,-2]})",
        "  for line in $lines; do",
        "    values+=(\"${line%%$'\\t'*}\")",
        "    described+=(\"${line//$'\\t'/  -- }\")",
        "  done",
        "  (( ${#values} )) && compadd -d described -a values",
        "  case $add in",
        "    :file) _files ;;",
        "    :dir) _files -/ ;;",
        "  esac",
        "}",
        'if [ "$funcstack[1]" = "_harness" ]; then',
        '  _harness "$@"',
        "else",
        "  compdef _harness harness",
        "fi",
        "",
      ].join("\n");
    case "fish":
      return [
        "# fish completion of harness (harness completions fish)",
        "function __harness_complete",
        "    set -l current (commandline -ct)",
        '    set -l words (commandline -opc) "$current"',
        "    set -l lines (harness __complete fish (math (count $words) - 1) $words 2>/dev/null)",
        "    set -l add $lines[-1]",
        "    set -e lines[-1]",
        "    printf '%s\\n' $lines",
        "    switch $add",
        "        case :file",
        '            __fish_complete_path "$current"',
        "        case :dir",
        '            __fish_complete_directories "$current"',
        "    end",
        "end",
        "complete -c harness -e",
        "complete -c harness -f -a '(__harness_complete)'",
        "",
      ].join("\n");
    default:
      throw new Error(`no completions for ${shell}: bash, zsh or fish`);
  }
}

/** The lists as this machine has them: the client's remotes (its file), the running hub's devices, the bundle's fonts and frames. */
export function machineLists(home: string): Lists {
  return async (list) => {
    switch (list) {
      case "remotes": {
        const { readRemotes } = await import("./remotes.ts");
        return readRemotes(home, () => undefined).map((remote) => remote.name);
      }
      case "devices":
      case "direct": {
        const { HubConnection } = await import("#client/connection.ts");
        const { socketAlive, socketPath } = await import("#hub/endpoints/unix.ts");
        const { unixTransport } = await import("#hub/endpoints/transports.ts");
        const { machineIdentity } = await import("#hub/machine.ts");
        const path = socketPath(home);
        if (!(await socketAlive(path))) {
          return []; // no hub runs here
        } else {
          const hub = await HubConnection.open(await unixTransport(path), { client: "completions", machine: machineIdentity() });
          try {
            const status = await hub.request("hub_status", {});
            return list === "devices" ? status.devices.map((device) => device.name) : (status.providerProxy.direct ?? []);
          } finally {
            hub.close();
          }
        }
      }
      case "fonts":
      case "boxes": {
        const { Banners, bannerKitOf } = await import("#extension/banner/draw.ts");
        const { readManifest } = await import("#extension/manifest.ts");
        const bundle = bannerKitOf(readManifest());
        if ("problem" in bundle) {
          return []; // outside the bundle: no fonts, no frames
        } else {
          const banners = new Banners(bundle.kit);
          return list === "fonts" ? banners.fonts().map((font) => font.name) : (await banners.designs()).names;
        }
      }
      default:
        throw new Error(`unknown list ${JSON.stringify(list satisfies never)}`);
    }
  };
}

/** `harness __complete <shell> <index> <words…>`. */
export async function completeCommand(args: readonly string[]): Promise<void> {
  const [shell = "bash", index = "1", ...words] = args;
  const configured = process.env.HARNESS_HOME;
  const home = configured !== undefined && configured !== "" ? configured : join(homedir(), ".harness");
  const completion = await complete(words, Number(index), machineLists(home));
  process.stdout.write(`${completionLines(shell, completion).join("\n")}\n`);
}
