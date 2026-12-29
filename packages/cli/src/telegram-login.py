"""`harness telegram login` (telegram.ts): a new Telegram session of a machine for telegram-mcp, run
with telegram-mcp's own Python (Telethon; the bundle's `bin.telegram-python`). A QR code (or a phone
and its code), then the 2FA password. Everything shown goes to stderr, every answer comes from stdin
(in a terminal, the password without echo); stdout gets the session string alone, which
`harness telegram login` keeps in the store of secrets and never shows. The application's keys and
the device's identity come from the environment (TELEGRAM_API_ID, TELEGRAM_API_HASH,
TELEGRAM_DEVICE_MODEL…), as telegram-mcp takes them."""

import asyncio
import getpass
import io
import os
import sys
from datetime import datetime, timezone

import qrcode
from telethon import TelegramClient, errors
from telethon.sessions import StringSession

from telegram_mcp.client_identity import client_identity_kwargs


def say(*lines):
    print(*lines, sep="\n", file=sys.stderr, flush=True)


def ask(prompt):
    print(prompt, end="", file=sys.stderr, flush=True)
    return sys.stdin.readline().strip()


def ask_secret(prompt):
    # a terminal: without echo, asked again after a wrong one; piped answers (a task): a line, and
    # their end ends the login (asking again would only meet the end again)
    if sys.stdin.isatty():
        return getpass.getpass(prompt, stream=sys.stderr)
    else:
        print(prompt, end="", file=sys.stderr, flush=True)
        line = sys.stdin.readline()
        if line == "":
            say("no password: nothing stored")
            sys.exit(1)
        else:
            return line.strip()


def show_qr(qr):
    code = qrcode.QRCode(border=1)
    code.add_data(qr.url)
    art = io.StringIO()
    code.print_ascii(out=art, invert=True)
    say(art.getvalue(), "Telegram on the phone: Settings → Devices → Link Desktop Device")


async def password(client):
    while True:
        try:
            await client.sign_in(password=ask_secret("2FA password: "))
            return
        except errors.PasswordHashInvalidError:
            say("Wrong password, again.")


async def by_qr(client):
    qr = await client.qr_login()
    while True:
        show_qr(qr)
        try:
            await qr.wait(timeout=max(1, (qr.expires - datetime.now(timezone.utc)).total_seconds() - 1))
            return
        except asyncio.TimeoutError:
            await qr.recreate()
        except errors.SessionPasswordNeededError:
            await password(client)
            return


async def by_phone(client):
    phone = ask("Phone: ")
    sent = await client.send_code_request(phone)
    try:
        await client.sign_in(phone=phone, code=ask("Code: "), phone_code_hash=sent.phone_code_hash)
    except errors.SessionPasswordNeededError:
        await password(client)


async def main():
    client = TelegramClient(
        StringSession(),
        int(os.environ["TELEGRAM_API_ID"]),
        os.environ["TELEGRAM_API_HASH"],
        **client_identity_kwargs(),
    )
    await client.connect()
    try:
        phone = ask("Login by QR code, or by phone (p)? [QR] ").lower() == "p"
        await (by_phone(client) if phone else by_qr(client))

        me = await client.get_me()
        if me is None:
            say("Telegram did not authorize the session.")
            sys.exit(1)
        else:
            say(f"Signed in as {me.first_name} (@{me.username}).")
            print(StringSession.save(client.session), flush=True)
    finally:
        await client.disconnect()


if __name__ == "__main__":
    asyncio.run(main())
