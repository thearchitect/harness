// An ssh for tests (HARNESS_SSH, drivers/product.ts sshMachine): it runs the remote command here, on
// the far machine's home (WITHHOLDING_SSH_HOME), joined to the client's stdio record by record, and
// never passes on the answers to the requests of one operation of the hub (WITHHOLDING_SSH_OP): what
// waits for them stays waiting, as behind a link that holds them. The product is not touched: the
// hub answers, the way between it and the window does not deliver.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const command = process.argv.at(-1) ?? "";
const home = process.env.WITHHOLDING_SSH_HOME;
const op = process.env.WITHHOLDING_SSH_OP;

/** A record of the protocol (one JSON object a line), or undefined for anything else. */
function record(line: string): { k?: unknown; id?: unknown; op?: unknown } | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === "object" && parsed !== null ? (parsed as { k?: unknown; id?: unknown; op?: unknown }) : undefined;
  } catch {
    return undefined; // not a record: passed on as it is
  }
}

if (home === undefined || op === undefined) {
  process.stderr.write("withholding-ssh: WITHHOLDING_SSH_HOME and WITHHOLDING_SSH_OP are not set\n");
  process.exit(2);
} else {
  const child = spawn("sh", ["-c", command], { env: { ...process.env, HARNESS_HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  // the requests of the operation, by id: their answers withheld
  const held = new Set<string>();
  createInterface({ input: process.stdin })
    .on("line", (line) => {
      const frame = record(line);
      if (frame?.k === "req" && frame.op === op) {
        held.add(String(frame.id));
      } else {
        // another request, or another record
      }
      child.stdin.write(`${line}\n`);
    })
    .on("close", () => child.stdin.end());
  createInterface({ input: child.stdout }).on("line", (line) => {
    const frame = record(line);
    if (frame?.k === "res" && held.has(String(frame.id))) {
      // withheld: the client waits for it
    } else {
      process.stdout.write(`${line}\n`);
    }
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}
