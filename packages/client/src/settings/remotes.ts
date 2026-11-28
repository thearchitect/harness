// A client's other hubs, in its store (`remotes`): each by name, over the network with this
// client's token there (a TUI may also reach one over SSH: cli/remotes.ts writes those to the same
// file). Every client adds one the same way — the hub's address and a one-time code from it
// (`/hub` → add device there), redeemed at its /pair for this client's token — and opens them all
// when it starts.

import type { ClientStore } from "./client-settings.ts";

export type NetworkRemote = { name: string; url: string; token: string };

/** The remotes over the network (SSH ones are a TUI's alone). */
export async function networkRemotes(store: ClientStore): Promise<NetworkRemote[]> {
  const value = await store.read("remotes");
  return Array.isArray(value)
    ? value.filter((remote): remote is NetworkRemote => typeof remote === "object" && remote !== null && typeof remote.url === "string" && typeof remote.token === "string" && typeof remote.name === "string")
    : [];
}

/** Redeems a one-time code at a hub's /pair for this client's token there. */
export async function pairWith(url: string, code: string, deviceName: string): Promise<{ device: string; token: string }> {
  const base = url.replace(/^ws/, "http").replace(/\/+$/, "");
  const response = await fetch(`${base}/pair`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: code.trim(), name: deviceName }),
    signal: AbortSignal.timeout(20_000),
  });
  const answer = (await response.json()) as { device: string; token?: string } | { error: { message: string } };
  if ("error" in answer) {
    throw new Error(answer.error.message);
  } else if (answer.token === undefined) {
    throw new Error(`${base}: the hub gave no token`);
  } else {
    return { device: answer.device, token: answer.token };
  }
}

/** Pairs with a hub and keeps it among the client's remotes (one of the same name replaced). */
export async function addNetworkRemote(store: ClientStore, url: string, code: string, deviceName: string): Promise<NetworkRemote> {
  const { token } = await pairWith(url, code, deviceName);
  const remote: NetworkRemote = { name: new URL(url.replace(/^ws/, "http")).host, url: url.replace(/^http/, "ws").replace(/\/+$/, ""), token };
  await store.update("remotes", (current) => [...(Array.isArray(current) ? current : []).filter((known: { name?: unknown }) => known.name !== remote.name), remote]);
  return remote;
}
