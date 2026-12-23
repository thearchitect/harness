// The one policy of the browsers: the flags each kind is launched with on each platform, and a new
// profile seeded, or one just imported (any other that exists, never).

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { IMPORTED_MARKER } from "#protocol/browsers.ts";
import { enforce, launchArgs, PROFILE_POLICY, seed } from "./profile-policy.ts";

const root = mkdtempSync(join(tmpdir(), "profile-policy-"));
after(() => rmSync(root, { recursive: true, force: true }));

test("the operator's browser in a window: the sandbox, the keychain, the tabs restored, no marks of automation; a background tab's renderer keeps its priority, its timers are throttled", () => {
  const args = launchArgs("persistent", { dir: "/p", window: true, platform: "darwin", sandbox: true });
  assert.ok(args.includes("--remote-debugging-pipe") && args.includes("--user-data-dir=/p"));
  assert.ok(args.includes("--disable-blink-features=AutomationControlled"));
  assert.ok(args.includes("--restore-last-session") && args.includes("--hide-crash-restore-bubble"));
  assert.ok(args.includes("--disable-renderer-backgrounding"));
  for (const absent of ["--no-sandbox", "--use-mock-keychain", "--password-store=basic", "--enable-automation", "--headless=new", "--disable-background-timer-throttling"]) {
    assert.ok(!args.includes(absent), absent);
  }
});

test("a session's own profile, headless: the regular user agent, kept working behind; no sandbox only on Linux", () => {
  const mac = launchArgs("session", { dir: "/s", window: false, platform: "darwin", sandbox: true, userAgent: "UA" });
  assert.ok(mac.includes("--headless=new") && mac.includes("--user-agent=UA") && mac.includes("--use-mock-keychain"));
  assert.ok(mac.includes("--disable-renderer-backgrounding") && mac.includes("--disable-background-timer-throttling"));
  assert.ok(!mac.includes("--restore-last-session"));
  assert.ok(!mac.includes("--no-sandbox"), "macOS has its sandbox headless too");
  assert.ok(launchArgs("session", { dir: "/s", window: false, platform: "linux", sandbox: true }).includes("--no-sandbox"));
  assert.ok(!launchArgs("session", { dir: "/s", window: true, platform: "linux", sandbox: true }).includes("--no-sandbox"));
  assert.ok(launchArgs("persistent", { dir: "/p", window: true, platform: "darwin", sandbox: false }).includes("--no-sandbox"), "inside a sandbox Chrome's cannot nest in");
  const proxied = launchArgs("session", { dir: "/s", window: false, platform: "darwin", sandbox: true, proxy: "http://127.0.0.1:9" });
  assert.ok(proxied.includes("--proxy-server=http://127.0.0.1:9") && proxied.includes("--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
  assert.ok(!mac.some((arg) => /proxy|webrtc/.test(arg)));
  // the machine's browser: WebRTC as its extension sets it (the flag would be stronger), the extension loaded on its pipe
  const machine = launchArgs("persistent", { dir: "/p", window: true, platform: "darwin", sandbox: true, proxy: "http://127.0.0.1:9" });
  assert.ok(machine.includes("--proxy-server=http://127.0.0.1:9") && machine.includes("--enable-unsafe-extension-debugging"));
  assert.ok(!machine.some((arg) => arg.startsWith("--force-webrtc")));
  assert.ok(!mac.includes("--enable-unsafe-extension-debugging"));
  assert.equal(PROFILE_POLICY.persistent.attachment, "chosen");
  assert.equal(PROFILE_POLICY.session.attachment, "all");
});

test("the machine's browser's mandatory preferences: laid over every profile of it at each launch, the rest of each kept; a session's has none", () => {
  const dir = join(root, "mandatory");
  for (const profile of ["Default", "Profile 1"]) {
    mkdirSync(join(dir, profile), { recursive: true });
    writeFileSync(join(dir, profile, "Preferences"), JSON.stringify({ webrtc: { ip_handling_policy: "default", multiple_routes_enabled: true }, kept: profile }));
  }
  mkdirSync(join(dir, "Crashpad"));
  assert.equal(enforce("persistent", dir), 2);
  for (const profile of ["Default", "Profile 1"]) {
    assert.deepEqual(JSON.parse(readFileSync(join(dir, profile, "Preferences"), "utf8")), { webrtc: { ip_handling_policy: "disable_non_proxied_udp", multiple_routes_enabled: true }, kept: profile });
  }
  assert.equal(enforce("session", dir), 0);
  const fresh = join(root, "mandatory-fresh");
  seed("persistent", fresh);
  assert.equal((JSON.parse(readFileSync(join(fresh, "Default", "Preferences"), "utf8")) as Record<string, any>).webrtc.ip_handling_policy, "disable_non_proxied_udp");
});

test("a new profile is seeded by its kind; one that exists is left as it is", () => {
  const fresh = join(root, "fresh");
  assert.equal(seed("persistent", fresh), "made");
  const preferences = JSON.parse(readFileSync(join(fresh, "Default", "Preferences"), "utf8")) as Record<string, any>;
  assert.equal(preferences.browser.theme.color_scheme2, 2);
  assert.equal(preferences.vertical_tabs.enabled, true);
  assert.equal(preferences.translate.enabled, false);
  assert.equal(preferences.credentials_enable_service, false);
  assert.deepEqual(preferences.performance_tuning, { high_efficiency_mode: { state: 2, aggressiveness: 2 }, battery_saver_mode: { state: 2 } });
  assert.deepEqual(JSON.parse(readFileSync(join(fresh, "Local State"), "utf8")), { internal_only_uis_enabled: true });

  const existing = join(root, "existing");
  mkdirSync(join(existing, "Default"), { recursive: true });
  writeFileSync(join(existing, "Default", "Preferences"), "{}");
  assert.equal(seed("persistent", existing), undefined);
  assert.equal(readFileSync(join(existing, "Default", "Preferences"), "utf8"), "{}");
  assert.equal(existsSync(join(existing, "Local State")), false);
});

test("a profile just imported: the policy laid over every profile of it and its Local State, its data kept; once", () => {
  const imported = join(root, "imported");
  for (const profile of ["Default", "Profile 1"]) {
    mkdirSync(join(imported, profile), { recursive: true });
    writeFileSync(join(imported, profile, "Preferences"), JSON.stringify({ browser: { theme: { color_scheme2: 1 }, window_placement: { top: 5 } }, translate: { enabled: true }, profile: { name: profile } }));
  }
  mkdirSync(join(imported, "Crashpad"));
  writeFileSync(join(imported, "Local State"), JSON.stringify({ profile: { last_used: "Profile 1" } }));
  writeFileSync(join(imported, IMPORTED_MARKER), "/from\n");

  assert.equal(seed("persistent", imported), "imported");
  for (const profile of ["Default", "Profile 1"]) {
    const preferences = JSON.parse(readFileSync(join(imported, profile, "Preferences"), "utf8")) as Record<string, any>;
    assert.equal(preferences.browser.theme.color_scheme2, 2, "the policy's");
    assert.deepEqual(preferences.browser.window_placement, { top: 5 }, "the data's, kept beside it");
    assert.equal(preferences.translate.enabled, false);
    assert.equal(preferences.profile.name, profile);
  }
  assert.deepEqual(JSON.parse(readFileSync(join(imported, "Local State"), "utf8")), { profile: { last_used: "Profile 1" }, internal_only_uis_enabled: true });
  assert.equal(existsSync(join(imported, IMPORTED_MARKER)), false);
  assert.equal(seed("persistent", imported), undefined, "once");
});
