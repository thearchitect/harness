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

  namespace privacy.network {
    const webRTCIPHandlingPolicy: Setting<"default" | "default_public_and_private_interfaces" | "default_public_interface_only" | "disable_non_proxied_udp">;
  }

  namespace storage {
    type Area = {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(key: string): Promise<void>;
    };
    const local: Area;
  }

  namespace action {
    function setBadgeText(details: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string }): Promise<void>;
    function setTitle(details: { title: string }): Promise<void>;
  }
}
