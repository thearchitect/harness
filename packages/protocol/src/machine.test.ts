import assert from "node:assert/strict";
import { test } from "node:test";
import { lentServerName, machineName } from "./machine.ts";

test("a machine is its user and its host name up to the first dot", () => {
  assert.equal(machineName("artem.nikiforov", "LUX-IN-G6J63GTQH7.local"), "artem.nikiforov@LUX-IN-G6J63GTQH7");
  assert.equal(machineName("oksana", "ox-mac.corp.example.com"), "oksana@ox-mac");
  assert.equal(machineName("alice", "harness"), "alice@harness");
});

test("a lent server's name: <server>-on-<machine>, in pi's letters", () => {
  assert.equal(lentServerName("browser", "artem.nikiforov@LUX-IN-G6J63GTQH7"), "browser-on-artem-nikiforov-LUX-IN-G6J63GTQH7");
  assert.equal(lentServerName("desktop", "phone"), "desktop-on-phone");
});
