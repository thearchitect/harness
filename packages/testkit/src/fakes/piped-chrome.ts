// A stand-in for Chrome on the protocol's pipe (fd 3 its input, fd 4 its output, messages ended by
// NUL), for the browser's holder's tests (nix/browser-holder.c). It answers:
//   { id, method: "echo", params: { size } }     { id, result: { data: <size × "x"> } }
//   { id, method: "burst", params: { count, size } }   `count` events of `size` bytes, then the answer
//   { id, method: "exit", params: { code } }      ends with that code at once (what it was still saying lost, as a crash's)
// Every message it got that was not whole JSON is noted in $PIPED_CHROME_GARBLED (one a line). Its
// pipe's end is its own end, as Chrome's.

import { appendFileSync, createReadStream, createWriteStream } from "node:fs";

const input = createReadStream("", { fd: 3 });
const output = createWriteStream("", { fd: 4 });
const garbled = process.env.PIPED_CHROME_GARBLED;
let pending = "";

const say = (message: unknown): boolean => output.write(`${JSON.stringify(message)}\0`);

async function burst(count: number, size: number): Promise<void> {
  const data = "y".repeat(size);
  for (let index = 0; index < count; index += 1) {
    if (!say({ method: "Test.burst", params: { index, data } })) {
      await new Promise((resolve) => output.once("drain", resolve));
    } else {
      // room for more
    }
  }
}

input.setEncoding("utf8");
input.on("data", (chunk: string) => {
  pending += chunk;
  let end = pending.indexOf("\0");
  while (end >= 0) {
    const raw = pending.slice(0, end);
    pending = pending.slice(end + 1);
    end = pending.indexOf("\0");
    let message: { id?: number; method?: string; params?: { size?: number; count?: number; code?: number } };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      if (garbled !== undefined) {
        appendFileSync(garbled, `${raw.slice(0, 80)}\n`);
      } else {
        // nobody asks
      }
      continue;
    }
    switch (message.method) {
      case "echo":
        say({ id: message.id, result: { data: "x".repeat(message.params?.size ?? 0) } });
        break;
      case "burst":
        void burst(message.params?.count ?? 0, message.params?.size ?? 0).then(() => say({ id: message.id, result: {} }));
        break;
      case "exit":
        process.exit(message.params?.code ?? 0);
        break;
      default:
        say({ id: message.id, error: { message: `unknown ${String(message.method)}` } });
    }
  }
});
input.on("end", () => process.exit(0));
