// The command line's commands as data: every command it runs has a description, every description a
// command it runs (main.ts's dispatch, read as text: importing it would start harness); the help is
// made of them. The completions (complete.ts): a command's words, its flags, a flag's value, its
// arguments, the lists read at the moment; the scripts of the three shells.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { COMMANDS, commandOf, helpText } from "./commands.ts";
import { complete, completionLines, completionScript, type Lists } from "./complete.ts";

test("every top word main.ts runs is a command described, and every command's top word is run", () => {
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const dispatched = new Set([...main.matchAll(/^ {4}case "([a-z_-]+)":/gm)].map((match) => match[1] ?? "").filter((word) => !word.startsWith("-")));
  const described = new Set(COMMANDS.map((command) => command.path[0]).filter((word): word is string => word !== undefined));
  assert.deepEqual([...dispatched].sort(), [...described].sort());
});

test("the help lists the shown commands, not the hidden ones", () => {
  const help = helpText();
  assert.match(help, /^harness browser run \[URL\]\s+open this machine's browser/m);
  assert.match(help, /^harness hub device revoke <name>/m);
  assert.doesNotMatch(help, /__complete|claude-bridge|mcp bridge/);
});

test("a command line's command: its longest words; the window when none", () => {
  assert.deepEqual(commandOf(["hub", "device", "revoke", "phone"]).command.path, ["hub", "device", "revoke"]);
  assert.deepEqual(commandOf(["hub", "--config", "f"]).rest, ["--config", "f"]);
  assert.deepEqual(commandOf(["."]).command.path, []);
});

const lists: Lists = async (list) => ({ remotes: ["workstation", "remote"], devices: ["phone"], direct: ["db.example.com"], fonts: ["compact", "bloody"], boxes: ["stone"] })[list];
const words = (line: string): string[] => ["harness", ...line.split(" ")];
const at = async (line: string): Promise<string[]> => {
  const all = words(line);
  return (await complete(all, all.length - 1, lists)).candidates.map((candidate) => candidate.word);
};

test("completions: the commands' words, a group's words, a command's own arguments beside them", async () => {
  assert.ok((await at("")).includes("browser"));
  assert.ok(!(await at("")).includes("__complete"), "hidden");
  assert.deepEqual(await at("browser "), ["run", "default", "import"]);
  assert.deepEqual(await at("hub device "), ["add", "list", "rename", "revoke"]);
  assert.equal((await complete(words(""), 1, lists)).add, "dir", "the window takes a folder");
});

test("completions: the lists read at the moment; flags, a flag's value; nothing past the arguments", async () => {
  assert.deepEqual(await at("browser run "), []);
  assert.deepEqual(await at("browser default --"), []);
  assert.deepEqual(await at("browser run https://a "), [], "one link");
  assert.deepEqual(await at("browser import --"), ["--from"]);
  assert.equal((await complete(words("browser import --from "), 4, lists)).add, "dir");
  assert.deepEqual(await at("remote remove "), ["workstation", "remote"]);
  assert.deepEqual(await at("hub device rename "), ["phone"]);
  assert.deepEqual(await at("hub device rename phone "), []);
  assert.deepEqual(await at("hub network "), ["on", "off"]);
  assert.ok((await at("doctor --")).includes("--project"));
  assert.equal((await complete(words("doctor --project "), 3, lists)).add, "dir");
  assert.equal((await complete(words("hub --config "), 3, lists)).add, "file");
  assert.deepEqual(await at("banner --font "), ["compact", "bloody"]);
  assert.deepEqual(await at("banner --box "), ["stone"]);
  assert.deepEqual(await at("banner --size "), ["small", "big"]);
  const failing: Lists = async () => {
    throw new Error("no hub");
  };
  assert.deepEqual((await complete(words("remote remove "), 3, failing)).candidates, [], "a list that cannot be read: nothing");
});

test("the lines a shell reads: help where it shows it, then what it adds; a script for bash, zsh and fish", async () => {
  const completion = await complete(words("browser "), 2, lists);
  assert.deepEqual(completionLines("bash", completion), ["run", "default", "import", ":none"]);
  assert.match(completionLines("fish", completion)[0] ?? "", /^run\topen this machine's browser/);
  for (const shell of ["bash", "zsh", "fish"]) {
    assert.match(completionScript(shell), /harness __complete/);
  }
  assert.throws(() => completionScript("tcsh"), /bash, zsh or fish/);
});
