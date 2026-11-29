// Names of a session's resources as one reads them in its intro (inventory.ts): what tells them
// apart, where they come from being said beside them. Only the scheme and the host go; the owner,
// the name and the version stay.

import { basename } from "node:path";

/** Where names are read from: the hub user's home, the project, the user's and the project's extension directories. */
export type NameRoots = { home: string; cwd: string; extensions: string[] };

/** A path from the project, else from the home (`~/…`), else whole. */
export function pathName(path: string, roots: NameRoots): string {
  if (path.startsWith(`${roots.cwd}/`)) {
    return path.slice(roots.cwd.length + 1);
  } else if (roots.home !== "" && path.startsWith(`${roots.home}/`)) {
    return `~${path.slice(roots.home.length)}`;
  } else {
    return path;
  }
}

/**
 * A package's source: `npm:@scope/name@1.2.3` → `@scope/name@1.2.3`, `git:github.com/user/repo@v1`
 * → `user/repo@v1`, `https://github.com/user/repo.git` → `user/repo`, a local path as `pathName`.
 */
export function sourceName(source: string, roots: NameRoots): string {
  const npm = /^npm:(.+)$/.exec(source);
  const git = /^(?:git:|git\+)?(?:(?:https?|ssh|git):\/\/)?(?:[^@/]+@)?[^/:]+[/:](.+?)(?:\.git)?(@[^/]+)?$/.exec(source);
  if (npm !== null) {
    return npm[1] ?? source;
  } else if (source.startsWith("/") || source.startsWith("~") || source.startsWith(".")) {
    return pathName(source, roots);
  } else if (git !== null && (source.startsWith("git:") || source.includes("://") || source.startsWith("git@"))) {
    return `${git[1] ?? source}${git[2] ?? ""}`;
  } else {
    return source; // a bare npm name, or a form of its own
  }
}

/**
 * An extension: its package (under node_modules); harness's own by its file's name (inline:
 * "harness"); the user's and the project's by the path from their extensions directory, else as
 * `pathName`.
 */
export function extensionName(path: string, bundled: boolean, roots: NameRoots): string {
  const packaged = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path);
  const root = roots.extensions.find((candidate) => path.startsWith(`${candidate}/`));
  if (path.startsWith("inline:") || path.startsWith("<")) {
    return "harness";
  } else if (packaged !== null) {
    return packaged[1] ?? path;
  } else if (bundled) {
    return basename(path);
  } else if (root !== undefined) {
    return path.slice(root.length + 1);
  } else {
    return pathName(path, roots);
  }
}
