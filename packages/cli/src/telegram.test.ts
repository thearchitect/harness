// `harness telegram login` as the user runs it (the CLI's own process), its script run by the
// bundle's telegram-mcp Python (the development shell's manifest) with a fake Telethon first on its
// path — no Telegram: the session string goes into the store, under this machine's or the named
// machine's reference, and nowhere else (never on the command's stdout or stderr); the application's
// keys and the device's identity reach the login; the 2FA password from stdin, piped answers that
// end after a wrong one ending the login; a login that ends
// without a session stores nothing; without the application's keys it says how to keep them.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { SecretsStore } from "#store/secrets.ts";
import { entry } from "#protocol/app-root.ts";
import { SECRETS_ROOT_ENV, storedSecretFile } from "#protocol/secrets.ts";
import { readManifest } from "#extension/manifest.ts";
import { writeSshKey } from "#testkit/stand/stand.ts";

/** Telethon as the login uses it: a QR login that passes (or asks for the password: FAKE_TELEGRAM=2fa), the user, a session string made of what the client was given. */
const FAKE_TELETHON: Record<string, string> = {
  "telethon/__init__.py": `
import os
from datetime import datetime, timedelta, timezone
from . import errors
from .sessions import StringSession

FAKE = os.environ.get("FAKE_TELEGRAM", "")


class _Me:
    first_name = "Alice"
    username = "alice"


class _Qr:
    url = "tg://login?token=fake"

    def __init__(self):
        self.expires = datetime.now(timezone.utc) + timedelta(minutes=5)

    async def wait(self, timeout=None):
        if FAKE == "2fa":
            raise errors.SessionPasswordNeededError()

    async def recreate(self):
        pass


class TelegramClient:
    def __init__(self, session, api_id, api_hash, **identity):
        self.session = session
        session.value = f"the-session-{api_id}-{api_hash}-{identity.get('device_model')}-{identity.get('system_version')}-{identity.get('app_version')}"

    async def connect(self):
        pass

    async def disconnect(self):
        pass

    async def qr_login(self):
        return _Qr()

    async def sign_in(self, password=None, **_):
        if password != "right":
            raise errors.PasswordHashInvalidError()

    async def get_me(self):
        return None if FAKE == "unauthorized" else _Me()
`,
  "telethon/errors.py": `
class SessionPasswordNeededError(Exception):
    pass


class PasswordHashInvalidError(Exception):
    pass
`,
  "telethon/sessions.py": `
class StringSession:
    def __init__(self, string=None):
        self.value = string

    @staticmethod
    def save(session):
        return session.value
`,
};

const place = mkdtempSync(join(tmpdir(), "telegram-login-"));
after(() => rmSync(place, { recursive: true, force: true }));

const home = join(place, "harness");
const root = join(place, "dotfiles", "secrets");
const userHome = join(place, "user");
const fakes = join(place, "fakes");
const env: NodeJS.ProcessEnv = { ...process.env, HOME: userHome, HARNESS_HOME: home, CAGE_SSH_IDENTITY: "", [SECRETS_ROOT_ENV]: root, HARNESS_MACHINE: "alice@laptop", PYTHONPATH: fakes };
const store = new SecretsStore({ root, env });

before(() => {
  writeSshKey(userHome);
  for (const [path, text] of Object.entries(FAKE_TELETHON)) {
    mkdirSync(join(fakes, path, ".."), { recursive: true });
    writeFileSync(join(fakes, path), text);
  }
  assert.equal(store.initialize().state, "ready");
});

/** `harness telegram login …` with this stdin: its exit and everything it showed. */
async function login(args: string[], stdin: string, fake = ""): Promise<{ code: number | null; shown: string }> {
  const child = spawn(process.execPath, [entry("cli"), "telegram", "login", ...args], { env: { ...env, FAKE_TELEGRAM: fake }, stdio: ["pipe", "pipe", "pipe"] });
  const shown: string[] = [];
  child.stdout.on("data", (chunk: Buffer) => shown.push(chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => shown.push(chunk.toString("utf8")));
  child.stdin.end(stdin);
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  return { code, shown: shown.join("") };
}

const SESSION = "the-session-12345-the-hash-harness (alice@laptop)-telegram-mcp";

test("the bundle's telegram-mcp has the Python the login runs with", () => {
  const bundle = readManifest(env);
  assert.ok("manifest" in bundle && bundle.manifest.bin["telegram-python"] !== undefined, "the development shell's manifest names bin.telegram-python");
});

test("without the application's keys: nothing asked, it says how to keep them", async () => {
  const { code, shown } = await login([], "\n");
  assert.equal(code, 1);
  assert.match(shown, /no Telegram application's keys in harness:telegram-app\.env/);
  assert.match(shown, /harness secret set harness:telegram-app\.env TELEGRAM_API_ID --stdin/);
  assert.match(shown, /harness secret set harness:telegram-app\.env TELEGRAM_API_HASH --stdin/);
});

test("a login keeps this machine's session in the store and shows it nowhere; another machine's by --machine; the 2FA password from stdin", async () => {
  store.set("harness:telegram-app.env", "TELEGRAM_API_ID", "12345");
  store.set("harness:telegram-app.env", "TELEGRAM_API_HASH", "the-hash");
  const version = (() => {
    const bundle = readManifest(env);
    return "manifest" in bundle ? (bundle.manifest.versions["telegram-mcp"] ?? "") : "";
  })();

  const here = await login([], "\n");
  assert.equal(here.code, 0, here.shown);
  assert.match(here.shown, /Link Desktop Device/, "the QR code's words");
  assert.match(here.shown, /Signed in as Alice \(@alice\)/);
  assert.match(here.shown, /kept the Telegram session of alice@laptop in harness:telegram\.alice@laptop\.env/);
  assert.ok(!here.shown.includes("the-session"), `the session string is never shown:\n${here.shown}`);
  assert.equal(store.get("harness:telegram.alice@laptop.env", "TELEGRAM_SESSION_STRING"), `${SESSION}-${version}`, "the keys and the device's identity reached the login");

  const there = await login(["--machine", "alice@workstation"], "\nwrong\nright\n", "2fa");
  assert.equal(there.code, 0, there.shown);
  assert.match(there.shown, /Wrong password, again\./);
  assert.ok(!there.shown.includes("the-session") && !there.shown.includes("right\n"), there.shown);
  assert.equal(store.get("harness:telegram.alice@workstation.env", "TELEGRAM_SESSION_STRING"), `the-session-12345-the-hash-harness (alice@workstation)-telegram-mcp-${version}`);
});

test("piped answers that end after a wrong password end the login: nothing stored, no asking again", async () => {
  const { code, shown } = await login(["--machine", "alice@tablet"], "\nwrong\n", "2fa");
  assert.equal(code, 1, shown);
  assert.match(shown, /Wrong password, again\./);
  assert.match(shown, /no password: nothing stored/);
  assert.ok(!existsSync(join(root, storedSecretFile("harness", "telegram.alice@tablet.env"))));
});

test("a login without a session stores nothing", async () => {
  const { code, shown } = await login(["--machine", "alice@phone"], "\n", "unauthorized");
  assert.equal(code, 1);
  assert.match(shown, /Telegram did not authorize the session\./);
  assert.match(shown, /no session: nothing stored/);
  assert.ok(!existsSync(join(root, storedSecretFile("harness", "telegram.alice@phone.env"))));
});
