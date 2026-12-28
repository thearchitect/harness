// What this machine lends a hub (mcp-lending.ts): every server its machine can lend but those the
// operator withheld from that hub; a server its machine never lends is never lent, named or not.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { McpServerListing } from "#protocol/hub.ts";
import { lentTo } from "./mcp-lending.ts";

const servers: McpServerListing[] = [
  { name: "lightpanda", description: "", lend: "never" },
  { name: "browser", description: "", lend: "yes" },
  { name: "desktop", description: "", lend: "yes" },
  { name: "docs", description: "", lend: "address" },
  { name: "quiet", description: "", lend: "off" },
];

test("by default every server that can be lent is, a new one too", () => {
  assert.deepEqual(lentTo({}, "remote", servers), ["browser", "desktop"]);
  assert.deepEqual(lentTo({}, "remote", [...servers, { name: "fresh", description: "", lend: "yes" }]), ["browser", "desktop", "fresh"]);
});

test("what is withheld from a hub is not lent to it alone; what its machine never lends never is", () => {
  const withheld = { remote: ["browser", "lightpanda"] };
  assert.deepEqual(lentTo(withheld, "remote", servers), ["desktop"]);
  assert.deepEqual(lentTo(withheld, "workstation", servers), ["browser", "desktop"]);
});
