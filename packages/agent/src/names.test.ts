// A session's resources are named by what tells them apart, nothing more cut away.

import assert from "node:assert/strict";
import { test } from "node:test";
import { extensionName, pathName, sourceName, type NameRoots } from "./names.ts";

const roots: NameRoots = { home: "/home/u", cwd: "/home/u/work/app", extensions: ["/home/u/.harness/agent/extensions", "/home/u/work/app/.harness/extensions"] };

test("a package's source: the scheme and the host go, the owner, name and version stay", () => {
  assert.equal(sourceName("npm:@scope/name@1.2.3", roots), "@scope/name@1.2.3");
  assert.equal(sourceName("npm:plain", roots), "plain");
  assert.equal(sourceName("git:github.com/user/repo@v1", roots), "user/repo@v1");
  assert.equal(sourceName("git:github.com/user/repo", roots), "user/repo");
  assert.equal(sourceName("https://github.com/user/repo.git", roots), "user/repo");
  assert.equal(sourceName("https://github.com/user/repo@v2", roots), "user/repo@v2");
  assert.equal(sourceName("git@github.com:user/repo.git", roots), "user/repo");
  assert.equal(sourceName("/home/u/work/app/vendor/pkg", roots), "vendor/pkg");
  assert.equal(sourceName("/home/u/src/pkg", roots), "~/src/pkg");
  assert.equal(sourceName("/opt/pkg", roots), "/opt/pkg");
});

test("an extension: its package, the bundle's file, the path from its extensions directory", () => {
  assert.equal(extensionName("/nix/store/x/node_modules/@cortexkit/pi-magic-context/dist/index.js", true, roots), "@cortexkit/pi-magic-context");
  assert.equal(extensionName("/build/source/packages/testkit/src/stand/probe-extension.ts", true, roots), "probe-extension.ts");
  assert.equal(extensionName("inline:harness", true, roots), "harness");
  assert.equal(extensionName("/home/u/.harness/agent/extensions/foo/index.ts", false, roots), "foo/index.ts");
  assert.equal(extensionName("/home/u/work/app/.harness/extensions/bar.ts", false, roots), "bar.ts");
  assert.equal(extensionName("/home/u/elsewhere/baz.ts", false, roots), "~/elsewhere/baz.ts");
});

test("a file: from the project, else from the home", () => {
  assert.equal(pathName("/home/u/work/app/AGENTS.md", roots), "AGENTS.md");
  assert.equal(pathName("/home/u/AGENTS.md", roots), "~/AGENTS.md");
  assert.equal(pathName("/etc/AGENTS.md", roots), "/etc/AGENTS.md");
});
