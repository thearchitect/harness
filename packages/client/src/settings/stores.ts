// Client stores built on others: the web client's at the hub that served it (client_state_*), and a
// window's view (view-state.ts) kept in a client's store, merged by tab so two windows of one client
// keep each other's tabs.

import { RequestError } from "../connection.ts";
import { mergeWindowStates, type ViewStateStore } from "../workbench/view-state.ts";
import { loadClientFile, updateClientFile } from "./client-documents.ts";
import type { ClientStore } from "./client-settings.ts";
import type { HubOps } from "#protocol/hub.ts";

const UPDATE_ATTEMPTS = 8;

export type StateRequest = <K extends "client_state_get" | "client_state_set">(op: K, args: HubOps[K]["args"]) => Promise<HubOps[K]["result"]>;

/** The web client's store at the hub that served it: a change applies again to the current file when another tab wrote it meanwhile. */
export function hubClientStore(request: StateRequest): ClientStore {
  return {
    read: async (file) => (await request("client_state_get", { file })).value,
    update: async (file, change) => {
      for (let attempt = 0; ; attempt += 1) {
        const { value, revision } = await request("client_state_get", { file });
        const next = change(value);
        try {
          await request("client_state_set", { file, value: next, ifRevision: revision });
          return next;
        } catch (error) {
          if (error instanceof RequestError && error.code === "conflict" && attempt < UPDATE_ATTEMPTS) {
            // another tab of this client wrote it: once more on its content
          } else {
            throw error;
          }
        }
      }
    },
  };
}

/** A window's view in its client's store (`window`). */
export function viewStoreOf(store: ClientStore): ViewStateStore {
  return {
    load: async () => await loadClientFile(store, "window"),
    save: async (state) => {
      await updateClientFile(store, "window", (current) => mergeWindowStates(current, state));
    },
  };
}
