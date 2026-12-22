import assert from "node:assert/strict";
import { isIP } from "node:net";
import { test } from "node:test";
import { directEntry, goesDirect } from "./direct-hosts.ts";

test("the machine itself and private networks go direct with no list; the world, and 198.18/15, do not", () => {
  const direct = ["localhost", "app.localhost", "127.0.0.1", "127.8.0.1", "::1", "[::1]", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "169.254.169.254", "fd12::1", "fe80::1%en0", "::ffff:10.0.0.1", "metadata.google.internal", "LOCALHOST"];
  const proxied = ["api.anthropic.com", "8.8.8.8", "172.32.0.1", "100.128.0.1", "198.18.0.7", "2606:4700::1111", "localhost.example.com", "google.internal", ""];
  assert.deepEqual(direct.filter((host) => !goesDirect(host, [])), []);
  assert.deepEqual(proxied.filter((host) => goesDirect(host, [])), []);
});

test("the list: a name is itself alone, `*.` its subdomains alone, networks by address", () => {
  const list = ["db.example.com", "*.infra.example.com", "203.0.113.0/24", "2001:db8::/32", "198.51.100.7"];
  const direct = ["db.example.com", "DB.Example.com.", "a.infra.example.com", "a.b.infra.example.com", "203.0.113.200", "2001:db8::5", "198.51.100.7"];
  const proxied = ["x.db.example.com", "example.com", "infra.example.com", "evilinfra.example.com", "203.0.114.1", "2001:db9::1", "198.51.100.8"];
  assert.deepEqual(direct.filter((host) => !goesDirect(host, list)), []);
  assert.deepEqual(proxied.filter((host) => goesDirect(host, list)), []);
});

test("an address is one exactly where Node takes it for one", () => {
  const texts = [
    ...["0.0.0.0", "255.255.255.255", "256.1.1.1", "1.2.3", "1.2.3.4.5", "01.2.3.4", "1.2.3.", "::", "::1", "1::", "1::2", "1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9"],
    ...["1:2:3:4:5:6:7::", "::2:3:4:5:6:7:8", "1:2:3:4::5:6:7:8", "1::2::3", ":1", "1:", ":::", "12345::", "g::", "::ffff:1.2.3.4", "::1.2.3", "::1.2.3.256", "1:2:3:4:5:6:1.2.3.4", "1:2:3:4:5:6:7:1.2.3.4"],
  ];
  // a network of the whole family is taken as an entry only when its address is one
  const taken = (text: string): boolean => {
    try {
      return directEntry(`${text}/8`) !== "";
    } catch {
      return false;
    }
  };
  assert.deepEqual(texts.filter((text) => taken(text) !== (isIP(text) !== 0)), []);
});

test("an entry is kept plain; what is no host is refused with the forms", () => {
  assert.deepEqual([" DB.Example.com ", "*.Infra.example.com", "203.0.113.0/24", "[2001:db8::1]", "intranet"].map(directEntry), ["db.example.com", "*.infra.example.com", "203.0.113.0/24", "2001:db8::1", "intranet"]);
  for (const wrong of ["", "https://db.example.com", "db.example.com:5432", "203.0.113.0/40", "203.0.113", "a b", "*", "*.*.example.com", "10.0.0.0/8/2", "db.example.com/24"]) {
    assert.throws(() => directEntry(wrong), /is not a host: a name/, wrong);
  }
});
