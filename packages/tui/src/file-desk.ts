// What the TUI does with a file shown in a session, on its own machine (client/files/ FileDesk):
// opens it with its default program, opens its folder, puts the file itself on the clipboard, saves
// a copy into the downloads folder. Programs are run without a shell.

import { execFile, spawn } from "node:child_process";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The effects outside the window (tests record them; the system's by default). */
export type FileEffects = {
  open(path: string): Promise<void>;
  reveal(path: string): Promise<void>;
  copyFile(path: string): Promise<void>;
};

function run(command: string, args: readonly string[], input?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (input === undefined) {
      execFile(command, [...args], (error) => (error !== null ? reject(error) : resolve()));
    } else {
      const child = spawn(command, [...args], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", reject);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${String(code)}`))));
      child.stdin.end(input);
    }
  });
}

/** The system's: `open` on macOS, `xdg-open` elsewhere; the clipboard's file by the pasteboard, wl-copy or xclip. */
export const systemFileEffects: FileEffects = {
  open: (path) => run(process.platform === "darwin" ? "open" : "xdg-open", [path]),
  reveal: (path) => (process.platform === "darwin" ? run("open", ["-R", path]) : run("xdg-open", [dirname(path)])),
  copyFile: async (path) => {
    if (process.platform === "darwin") {
      await run("osascript", ["-e", "on run argv", "-e", "set the clipboard to (POSIX file (item 1 of argv))", "-e", "end run", path]);
    } else {
      const uri = `${pathToFileURL(path).href}\n`;
      if (process.env.WAYLAND_DISPLAY !== undefined && process.env.WAYLAND_DISPLAY !== "") {
        await run("wl-copy", ["--type", "text/uri-list"], uri);
      } else {
        await run("xclip", ["-selection", "clipboard", "-t", "text/uri-list"], uri);
      }
    }
  },
};

/** The default downloads folder. */
export function downloadsDir(): string {
  return join(homedir(), "Downloads");
}

/** A copy of `path` in `downloads` under its name (`report (2).pdf` when the name is taken); where it went, as the operator reads it. */
export async function saveInto(downloads: string, path: string, name: string): Promise<string> {
  const extension = extname(name);
  const stem = extension !== "" ? name.slice(0, -extension.length) : name;
  await mkdir(downloads, { recursive: true });
  for (let index = 1; ; index += 1) {
    const candidate = join(downloads, index === 1 ? name : `${stem} (${index})${extension}`);
    const taken = await stat(candidate).then(
      () => true,
      () => false,
    );
    if (!taken) {
      await copyFile(path, candidate);
      const home = homedir();
      return candidate.startsWith(`${home}/`) ? `~/${candidate.slice(home.length + 1)}` : candidate;
    } else {
      // the next name
    }
  }
}
