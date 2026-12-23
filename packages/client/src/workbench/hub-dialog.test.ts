// A hub's devices in the editor's place: a device's screen renames and revokes it; adding one makes
// a code whose state follows the hub's status (open, used, expired); ← goes back a screen, to the panel
// from the first.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { HubStatus } from "#protocol/hub.ts";
import { HubDialog, type DialogPairing, type HubDialogScreen } from "./hub-dialog.ts";

const NOW = Date.UTC(2026, 10, 27, 12, 0);

function status(pairings: HubStatus["pairings"]): HubStatus {
  return {
    network: { enabled: true, listen: "127.0.0.1:8790", proxy: false, source: "settings", running: true, url: "https://hub" },
    devices: [],
    pairings,
    providerProxy: { enabled: false, credentials: false, source: "settings", webrtc: true },
  };
}

function dialog(screen: HubDialogScreen) {
  const calls: unknown[][] = [];
  let current = status([]);
  let now = NOW;
  const pairing: DialogPairing = { id: "p1", code: "AAAAA-BBBBB-CCCCC", expires: NOW + 600_000, link: "https://hub/#pair=AAAAA-BBBBB-CCCCC", qr: { size: 1, modules: "1" } };
  const made = new HubDialog("local", screen, {
    status: () => current,
    pair: async (name) => {
      calls.push(["pair", name]);
      current = status([{ id: "p1", expires: pairing.expires }]);
      return pairing;
    },
    rename: async (name, to) => {
      calls.push(["rename", name, to]);
    },
    revoke: async (name) => {
      calls.push(["revoke", name]);
    },
    copy: (text) => calls.push(["copy", text]),
    now: () => now,
    changed: () => undefined,
    notify: () => undefined,
    close: () => calls.push(["close"]),
    panel: (device) => calls.push(["panel", device]),
  });
  return { made, calls, setNow: (at: number) => (now = at), set: (next: HubStatus) => (current = next) };
}

test("a device: its screen renames and revokes; ← goes to its row of the panel", async () => {
  const { made, calls } = dialog({ kind: "device", name: "phone" });
  assert.equal(made.title(), "device phone");
  made.type("my phone");
  await made.enter();
  assert.deepEqual(calls.at(-1), ["rename", "phone", "my phone"]);
  made.back();
  assert.deepEqual(calls.at(-1), ["panel", "my phone"]);
  made.move(1);
  await made.enter();
  assert.deepEqual(calls.slice(-2), [["revoke", "my phone"], ["panel", undefined]]);
});

test("adding a device: a code, its link copied, its state from the hub: open, used, expired", async () => {
  const { made, calls, setNow, set } = dialog({ kind: "add" });
  await made.enter(); // an empty name: the device's own
  assert.deepEqual(calls.at(-1), ["pair", undefined]);
  assert.equal(made.screen.kind as string, "pairing");
  const until = new Date(NOW + 600_000);
  assert.deepEqual(made.pairingState(), { kind: "open", until: `${String(until.getHours()).padStart(2, "0")}:${String(until.getMinutes()).padStart(2, "0")}` });
  await made.enter(); // copy link
  assert.deepEqual(calls.at(-1), ["copy", "https://hub/#pair=AAAAA-BBBBB-CCCCC"]);

  set(status([{ id: "p1", expires: NOW + 600_000, used: "Pixel 9" }]));
  assert.deepEqual(made.pairingState(), { kind: "used", device: "Pixel 9" });
  set(status([]));
  setNow(NOW + 600_000);
  assert.deepEqual(made.pairingState(), { kind: "expired" });
  made.back();
  assert.equal(made.screen.kind as string, "add");
  made.back();
  assert.deepEqual(calls.at(-1), ["panel", undefined]);
});
