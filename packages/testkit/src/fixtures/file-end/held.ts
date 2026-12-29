// A test file whose test leaves a child process and a connection to it holding its process
// (file-end.test.ts runs it). The child listens on loopback, says its port, and ends with its stdin
// (when this process is killed).

import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect } from "node:net";
import { test } from "node:test";

const CHILD = `
const server = require("node:net").createServer(() => undefined);
server.listen(0, "127.0.0.1", () => process.stdout.write(server.address().port + "\\n"));
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
`;

test("leaves a child process and a connection to it behind", async () => {
  const child = spawn(process.execPath, ["-e", CHILD], { stdio: ["pipe", "pipe", "ignore"] });
  const [port] = (await once(child.stdout, "data")) as [Buffer];
  const socket = connect(Number(port.toString().trim()), "127.0.0.1");
  await once(socket, "connect");
});
