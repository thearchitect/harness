// The part of the extensions' API (https://developer.chrome.com/docs/extensions/reference/api) the
// extension of the machine's browser uses, as Chrome 159 has it.

declare namespace chrome {
  type Listener<T extends (...args: never[]) => unknown> = { addListener(listener: T): void };

  type LevelOfControl = "not_controllable" | "controlled_by_other_extensions" | "controllable_by_this_extension" | "controlled_by_this_extension";

  type Setting<T> = {
    set(details: { value: T; scope?: "regular" }): Promise<void>;
    get(details: { incognito?: boolean }): Promise<{ value: T; levelOfControl: LevelOfControl }>;
    clear(details: { scope?: "regular" }): Promise<void>;
    onChange: Listener<(details: { value: T; levelOfControl: LevelOfControl }) => void>;
  };

  namespace runtime {
    const id: string;
    const onMessage: Listener<(message: unknown, sender: unknown, respond: (answer: unknown) => void) => boolean | undefined>;
    function sendMessage(message: unknown): Promise<unknown>;
  }

  namespace proxy {
    type ProxyConfig = { mode: "system" | "pac_script" | "direct" | "auto_detect" | "fixed_servers"; pacScript?: { data: string; mandatory?: boolean } };
    const settings: Setting<ProxyConfig>;
    const onProxyError: Listener<(details: { fatal: boolean; error: string; details: string }) => void>;
  }

  namespace webRequest {
    type Completed = { url: string; fromCache: boolean; statusCode: number; responseHeaders?: { name: string; value?: string }[] };
    const onCompleted: {
      addListener(listener: (details: Completed) => void, filter: { urls: string[] }, extraInfoSpec?: "responseHeaders"[]): void;
      removeListener(listener: (details: Completed) => void): void;
    };
  }

  namespace privacy.network {
    const webRTCIPHandlingPolicy: Setting<"default" | "default_public_and_private_interfaces" | "default_public_interface_only" | "disable_non_proxied_udp">;
  }

  namespace storage {
    type Area = {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
    const local: Area;
  }

  namespace tabs {
    type Tab = { id?: number; windowId: number; active: boolean; discarded: boolean; groupId: number };
    function query(query: { active?: boolean; windowId?: number; discarded?: boolean }): Promise<Tab[]>;
    function group(options: { tabIds: number[]; groupId?: number }): Promise<number>;
    function ungroup(tabIds: number[]): Promise<void>;
    function reload(tabId: number): Promise<void>;
    const onActivated: Listener<(info: { tabId: number; windowId: number }) => void>;
    const onUpdated: Listener<(tabId: number, change: { discarded?: boolean; status?: string }) => void>;
    const onReplaced: Listener<(added: number, removed: number) => void>;
    const onRemoved: Listener<(tabId: number) => void>;
    const onCreated: Listener<(tab: Tab) => void>;
  }

  namespace tabGroups {
    function get(groupId: number): Promise<{ id: number; windowId: number }>;
    function update(groupId: number, properties: { title?: string; color?: string; collapsed?: boolean }): Promise<unknown>;
  }

  namespace windows {
    const WINDOW_ID_NONE: number;
    function getLastFocused(options: { windowTypes: ("normal" | "popup")[] }): Promise<{ id?: number }>;
    const onFocusChanged: Listener<(windowId: number) => void>;
  }

  namespace contextMenus {
    type Clicked = { menuItemId: string | number; frameUrl?: string; pageUrl?: string; selectionText?: string; linkUrl?: string; editable: boolean };
    function create(properties: { id: string; parentId?: string; title: string; contexts: readonly string[] }): void;
    function removeAll(): Promise<void>;
    const onClicked: Listener<(info: Clicked, tab?: { id?: number }) => void>;
  }

  namespace runtime {
    const onInstalled: Listener<() => void>;
  }

  namespace action {
    function setBadgeText(details: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string }): Promise<void>;
    function setTitle(details: { title: string }): Promise<void>;
  }
}
