// The hub's folders for a new session's choice: one its user may not read answers `forbidden` (the
// choice shows `⊘ no access`); one that is not there answers `not_found`.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { RequestError } from "#client/connection.ts";
import { createStand, type Stand } from "#testkit/stand/stand.ts";

const stands: Stand[] = [];
after(async () => {
  for (const stand of stands) {
    chmodSync(join(stand.project, "locked"), 0o700);
    await stand.down();
  }
});

test("dirs_list: a folder the user may not read is forbidden, a missing one not found", async () => {
  const stand = await createStand();
  stands.push(stand);
  mkdirSync(join(stand.project, "locked"));
  chmodSync(join(stand.project, "locked"), 0o000);
  const hub = await stand.connect();
  const listed = await hub.request("dirs_list", { path: stand.project });
  assert.deepEqual(
    listed.dirs.map((dir) => [dir.name, dir.hasChildren]),
    [["locked", false]],
  );
  const code = async (path: string): Promise<string | undefined> =>
    hub.request("dirs_list", { path }).then(
      () => undefined,
      (error: unknown) => (error instanceof RequestError ? error.code : String(error)),
    );
  assert.equal(await code(join(stand.project, "locked")), process.getuid?.() === 0 ? undefined : "forbidden");
  assert.equal(await code(join(stand.project, "absent")), "not_found");
});
