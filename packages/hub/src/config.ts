// A hub service's configuration (~/.harness/hub/config.json, or the file the NixOS module and the
// Fly image give with --config). Missing file: everything from the user's settings. A document
// (protocol/documents) harness only reads: a system writes it.

import { existsSync } from "node:fs";
import { HUB_CONFIG } from "#protocol/documents/kinds.ts";
import type { NetworkSettings } from "#protocol/hub.ts";
import { layoutOf } from "#protocol/layout.ts";
import { DocumentFile } from "#store/document-file.ts";
import { rootPath } from "#store/secrets.ts";

export type HubFileConfig = {
  /**
   * The network access for the user's devices (on when given), instead of the user's setting:
   * `listen` behind a TLS proxy, `url` the address devices reach it at (pairing links), e.g.
   * https://my-harness.fly.dev.
   */
  network?: Partial<NetworkSettings>;
  /** The hub's name behind a router (`harness hub router`): the first part of its tokens and pairing codes. */
  route?: string;
  /**
   * A file the hub keeps while it is idle — no client, no agent working — made when it became idle
   * (its time is that moment), removed when it is not: the machine's router stops the machine when
   * every hub has been idle long enough.
   */
  idleMarker?: string;
  /** A shared server (the Fly image): agents get the `server` skill (no root, installing into ~, credentials). */
  server?: boolean;
  /**
   * The proxy the agents reach their model providers through (proxy/gateway.ts), instead of the
   * user's setting. Its address is a secret (its credentials inside): the HARNESS_PROVIDER_PROXY line
   * of the dotenv `file` (a systemd credential), or else the hub's HARNESS_PROVIDER_PROXY. Declared,
   * it is off unless `enabled`; the operator's switch (/hub, `harness hub proxy on|off`) wins.
   * `direct`: hosts that go past it (protocol/direct-hosts.ts), beside the operator's own list.
   */
  providerProxy?: { file?: string; enabled?: boolean; direct?: string[] };
  /**
   * The user's store of secrets (store/secrets.ts): `root`, absolute or `~/…`, its directory — the
   * user's own git (his dotfiles), one store for all his machines; ~/.harness when none.
   */
  secrets?: { root?: string };
};

/** The store of secrets' root a configuration names, as a path; the harness home when it names none. */
export function secretsRootOf(home: string, config: HubFileConfig): string {
  const root = config.secrets?.root;
  return root !== undefined ? rootPath(root) : home;
}

/**
 * The store's root of the hub a window holds: its configuration's when it has one
 * (~/.harness/hub/config.json); a configuration that does not read leaves the harness home (the
 * service, which runs on it, says why).
 */
export function heldHubSecretsRoot(home: string): string {
  try {
    return secretsRootOf(home, readHubConfig(home));
  } catch {
    return home;
  }
}

/** `path`: an explicit file (the NixOS module's); otherwise ~/.harness/hub/config.json. */
export function readHubConfig(home: string, path?: string): HubFileConfig {
  const file = path ?? layoutOf(home).hubConfig;
  if (path !== undefined && !existsSync(path)) {
    throw new Error(`${path}: no such configuration`);
  } else {
    // a newer format is refused at once: a service never runs on a configuration it does not understand
    return new DocumentFile(HUB_CONFIG, file, {
      shared: true,
      report: (problem) => {
        throw new Error(`${problem.path}: ${problem.detail}`);
      },
    }).read();
  }
}

/** "host:port" or ":port" (all interfaces) or "port" (loopback). */
export function parseListen(listen: string): { host: string; port: number } {
  const match = /^(?:(.*):)?(\d+)$/.exec(listen);
  if (match === null) {
    throw new Error(`listen ${JSON.stringify(listen)}: use host:port`);
  } else {
    const host = match[1] === undefined ? "127.0.0.1" : match[1] === "" ? "0.0.0.0" : match[1];
    return { host, port: Number(match[2]) };
  }
}
