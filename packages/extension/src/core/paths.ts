// Path classification for the change gate: containment of canonical paths (symlinks resolved,
// missing tails kept: store/session-workspace.ts, which also names the session workspace).

import { isAbsolute, relative, resolve, sep } from "node:path";
import { canonicalizeProspectivePath } from "#store/session-workspace.ts";

export function isInside(root: string, candidate: string): boolean {
  const pathFromRoot = relative(root, candidate);
  return pathFromRoot === "" || (!isAbsolute(pathFromRoot) && pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`));
}

/** Whether a path (relative to cwd) lies inside a root, both compared in their canonical form. */
export async function isInsideRoot(path: string, cwd: string, root: string): Promise<boolean> {
  return isInside(await canonicalizeProspectivePath(root), await canonicalizeProspectivePath(resolve(cwd, path)));
}
