// The system's proxy as harness reads it from an environment: the variables curl reads, their
// order, NO_PROXY's forms, loopback never proxied, and a malformed address named, never skipped.

import assert from "node:assert/strict";
import { test } from "node:test";
import { proxyFor, shownSystemProxy, systemProxy, systemProxyKind } from "./system-proxy.ts";

const via = (env: Record<string, string>, host: string, port: number): string | undefined => proxyFor(systemProxy(env), host, port)?.toString();

test("no variable, or an empty one: no system proxy", () => {
  assert.equal(systemProxy({}), undefined);
  assert.equal(systemProxy({ HTTPS_PROXY: "", http_proxy: "  " }), undefined);
});

test("HTTPS_PROXY for TLS ports, HTTP_PROXY for port 80, ALL_PROXY for what they leave; lower case before upper", () => {
  const env = { HTTPS_PROXY: "http://upper:3128", https_proxy: "http://lower:3128", HTTP_PROXY: "http://plain:8080" };
  assert.equal(via(env, "api.example.com", 443), "http://lower:3128/");
  assert.equal(via(env, "api.example.com", 80), "http://plain:8080/");
  assert.equal(via({ ALL_PROXY: "socks5://all:1080" }, "api.example.com", 443), "socks5://all:1080");
  assert.equal(via({ ALL_PROXY: "socks5://all:1080", HTTP_PROXY: "http://plain:8080" }, "api.example.com", 443), "socks5://all:1080");
  assert.equal(via({ HTTP_PROXY: "http://plain:8080" }, "api.example.com", 443), undefined, "HTTP_PROXY is not for TLS");
  assert.equal(via({ https_proxy: "", HTTPS_PROXY: "http://upper:3128" }, "api.example.com", 443), "http://upper:3128/", "an empty lower-case one leaves the upper-case one");
});

test("an address without a scheme is an HTTP proxy; credentials kept for the dial, left out when shown", () => {
  const system = systemProxy({ https_proxy: "user:secret@proxy.example:3128" });
  assert.equal(system?.https?.toString(), "http://user:secret@proxy.example:3128/");
  assert.equal(shownSystemProxy(system), "http://proxy.example:3128");
});

test("NO_PROXY: a host and its subdomains, a leading dot, a port, an IP, *; loopback never proxied", () => {
  const env = { HTTPS_PROXY: "http://proxy:3128", NO_PROXY: "example.com, .internal.test,api.other.test:8443 10.0.0.5" };
  assert.equal(via(env, "example.com", 443), undefined);
  assert.equal(via(env, "a.b.example.com", 443), undefined);
  assert.equal(via(env, "notexample.com", 443), "http://proxy:3128/");
  assert.equal(via(env, "x.internal.test", 443), undefined);
  assert.equal(via(env, "api.other.test", 8443), undefined);
  assert.equal(via(env, "api.other.test", 443), "http://proxy:3128/");
  assert.equal(via(env, "10.0.0.5", 443), undefined);
  assert.equal(via({ HTTPS_PROXY: "http://proxy:3128", no_proxy: "*" }, "anything.test", 443), undefined);
  for (const host of ["localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]"]) {
    assert.equal(via({ HTTPS_PROXY: "http://proxy:3128" }, host, 443), undefined, host);
  }
});

test("the kinds harness dials: http, socks5 and socks5h; others are none", () => {
  assert.equal(systemProxyKind(new URL("http://p:1")), "http");
  assert.equal(systemProxyKind(new URL("socks5://p:1")), "socks5");
  assert.equal(systemProxyKind(new URL("socks5h://p:1")), "socks5");
  assert.equal(systemProxyKind(new URL("https://p:1")), undefined);
  assert.equal(systemProxyKind(new URL("socks4://p:1")), undefined);
});

test("a malformed address throws, naming its variable", () => {
  assert.throws(() => systemProxy({ HTTPS_PROXY: "http://[bad" }), /^Error: HTTPS_PROXY is not a proxy's address/);
});
