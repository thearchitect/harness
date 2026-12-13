// The app: pairs with a hub (or takes the local token of `harness app`), connects, and draws the
// workbench — the same model, zones and actions as the TUI — in the user's theme and fonts.

import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, KeyboardAvoidingView, Linking, Platform, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { HubConnection } from "#client/connection.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import { ClientModel } from "#client/model/client-model.ts";
import { Workbench, type Screen } from "#client/workbench/workbench.ts";
import { wsTransport } from "#client/ws-transport.ts";
import type { ActionId } from "#client/input/actions.ts";
import { modeOfText } from "#protocol/modes.ts";
import { uiTheme } from "#protocol/ui-theme.ts";
import { usePageLook } from "./theme/page";
// platform modules (`*.web.ts` next to the native one) are imported without an extension: Metro picks the file
import { forgetDevice, onPhone, readEndpoint, saveDevice, type Endpoint } from "./connect/endpoint";
import { parsePairingLink } from "./connect/pairing.ts";
import * as AppLinking from "expo-linking";
import { listenKeys } from "./keyboard";
import {
  addressedSession,
  addressSession,
  notifyOperator,
  NOTIFICATIONS_SUPPORTED,
  onAddressChange,
  onFilesDropped,
  onFilesPasted,
  readClipboard,
  pickFiles,
  recordVoice,
  requestNotifications,
  saveFile,
  showAttention,
  clientStore,
  logStore,
  transcriptCache,
  VOICE_SUPPORTED,
} from "./browser";
import { ClientLog } from "#client/model/client-log.ts";
import { ClientSettings } from "#client/settings/client-settings.ts";
import { viewStoreOf } from "#client/settings/stores.ts";
import { addNetworkRemote, networkRemotes, type NetworkRemote } from "#client/settings/remotes.ts";
import { keymapOf } from "#client/input/policy.ts";
import { isLogLevel, LOG_RETENTION_DAYS } from "#protocol/log.ts";
import { appSettings } from "./settings.ts";
import { loadFonts } from "./theme/fonts";
import { charWidth, DEFAULT_THEME, defaultFont, ThemeContext, zoneOf, type Colors, type Theme } from "./theme/theme.tsx";
import { chatFieldPaste, chatFieldSubmit } from "./ui/ChatField.tsx";
import { ShowImage } from "./ui/DisplayView.tsx";
import { Gallery } from "./ui/Gallery.tsx";
import { Pairing } from "./ui/Pairing.tsx";
import { T } from "./ui/primitives.tsx";
import { Shell, type DeviceActions } from "./ui/Shell.tsx";
import { transcriptPager } from "./ui/Transcript.tsx";
import { focusList } from "./ui/web-events";

/** How many frames the keyboard waits for a strip that comes over the screen to be drawn. */
const STRIP_FRAMES = 30;

/** `themeNames`: the themes the home hub has (theme_get), for /settings. */
type Connected = { client: ClientModel; workbench: Workbench; endpoint: Endpoint; themeNames: string[]; log: ClientLog };

async function connect(endpoint: Endpoint): Promise<Connected> {
  // this client's store: a phone's files, or the hub that served this page (once connected)
  const store = clientStore((op, args) => client.homeRequest(op, args));
  // its files' problems in the window's notifications (the workbench takes them once it is up)
  store.problem = (problem) => client.reportProblem(undefined, problem);
  const client: ClientModel = new ClientModel(new ClientSettings(store));
  // its copies of transcripts between its runs: this browser's IndexedDB, a phone's caches
  client.transcriptCache = transcriptCache();
  // the app's log: kept on this device (IndexedDB, a phone's files) and on its hub
  const logs = logStore();
  const log = new ClientLog({
    source: "app",
    base: { client: `app-${Platform.OS}-${Math.random().toString(36).slice(2, 8)}`, platform: Platform.OS },
    local: { store: logs, mirror: true },
    upload: () => (client.home !== undefined && client.connections.has(client.home) ? (records) => client.homeRequest("logs_put", { records }) : undefined),
    level: () => {
      const level = client.ui.get("log.level");
      return isLogLevel(level) ? level : "info";
    },
  });
  client.log = log.logger;
  client.log.info("start", { url: endpoint.url, platform: Platform.OS });
  // extensions' components show here as a remote terminal (ComponentView)
  await client.addEndpoint(async () => HubConnection.open(await wsTransport(endpoint.url), "app", endpoint.token, ["component-bridge"]), { home: true }).first;
  await client.ui.load();
  // the client's other hubs, each with its token there, connecting in the background (their state
  // in the strip; one that does not answer comes back by itself)
  const openRemote = (remote: NetworkRemote): Promise<string> =>
    client.addEndpoint(async () => HubConnection.open(await wsTransport(remote.url), "app", remote.token, ["component-bridge"]), { home: false, name: remote.name }).first;
  for (const remote of await networkRemotes(store)) {
    // its failure is the hub's state and the client's log (connect_failed)
    openRemote(remote).catch(() => undefined);
  }
  const themeNames: string[] = [];
  // no directory of its own: new sessions ask for one on their hub
  const workbench: Workbench = new Workbench(client, {
    themes: () => themeNames,
    viewStore: viewStoreOf(store),
    // + add in the strip: another hub's address and its one-time code; its token goes to this client's store
    addHub: async (url, code) => {
      await openRemote(await addNetworkRemote(store, url, code, `${Platform.OS} app`));
    },
    uiSettings: () => appSettings(client, workbench, { supported: NOTIFICATIONS_SUPPORTED, request: requestNotifications }),
    // an exported session comes to this device
    copyText: (text) => void Clipboard.setStringAsync(text),
    offerFile: (node, path) =>
      void client
        .connection(node)
        .request("files_get", { path })
        .then((file) => saveFile(path.split("/").at(-1) ?? "file", file.base64))
        .catch((reason: unknown) => workbench.notify("error", `download: ${reason instanceof Error ? reason.message : String(reason)}`)),
  });
  // the window as it was on this device; without tabs, the choice of a new session's folder
  await workbench.restoreViews();
  if (workbench.tabs().length === 0 && client.home !== undefined) {
    workbench.openNewSession(client.home);
  } else {
    // the window's tabs: the active one shows
  }
  // days of this device's log past the retention go
  const days = client.ui.get("log.retentionDays");
  void Promise.resolve(logs.sweep(typeof days === "number" && days > 0 ? days : LOG_RETENTION_DAYS)).catch(() => undefined);
  return { client, workbench, endpoint, themeNames, log };
}

/** The user's theme and fonts from the home node: theme_get for the colors, ui.font.* for the zones. */
function useUserTheme(connected: Connected | undefined, version: number): Theme {
  const [colors, setColors] = useState<Colors>(DEFAULT_THEME.colors);
  const [name, setName] = useState(DEFAULT_THEME.name);
  const [appearance, setAppearance] = useState(DEFAULT_THEME.appearance);
  const settings = connected?.client.ui.values ?? {};
  const wanted = uiTheme(settings);
  // the zones' font unless chosen: by the window's width (a narrow one keeps room for the strip)
  const fallback = defaultFont(useWindowDimensions().width);
  useEffect(() => {
    if (connected !== undefined) {
      void connected.client
        .homeRequest("theme_get", { name: wanted })
        .then((theme) => {
          setColors({ ...DEFAULT_THEME.colors, ...theme.colors } as Colors);
          setName(theme.name);
          setAppearance(theme.appearance);
          connected.themeNames.splice(0, connected.themeNames.length, ...theme.names);
        })
        .catch(() => undefined);
    } else {
      // not connected: the fallback theme
    }
  }, [connected, wanted]);
  return useMemo(
    () => ({ name, appearance, colors, chrome: zoneOf(settings["ui.font.chrome"], fallback), chat: zoneOf(settings["ui.font.chat"], fallback) }),
    [name, appearance, colors, settings["ui.font.chrome"], settings["ui.font.chat"], version, fallback],
  );
}

/** The gallery route (web): `/gallery?fixture=<name>`. */
function galleryFixture(): string | undefined {
  const location = (globalThis as { location?: { pathname: string; search: string } }).location;
  return location?.pathname === "/gallery" ? (new URLSearchParams(location.search).get("fixture") ?? "") : undefined;
}

export function App() {
  const fixture = galleryFixture();
  return fixture !== undefined ? <GalleryApp fixture={fixture} /> : <WorkbenchApp />;
}

function GalleryApp({ fixture }: { fixture: string }) {
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    void loadFonts().finally(() => setFontsReady(true));
  }, []);
  usePageLook(DEFAULT_THEME);
  return <ThemeContext.Provider value={DEFAULT_THEME}>{fontsReady ? <Gallery fixture={fixture} /> : <View />}</ThemeContext.Provider>;
}

function WorkbenchApp() {
  const [fontsReady, setFontsReady] = useState(false);
  const [endpoint, setEndpoint] = useState<Endpoint | undefined | null>(null);
  /** A pairing link opened on a phone's browser: the app may take it, or this page. */
  const [offered, setOffered] = useState<{ code: string; hub: string } | undefined>(undefined);
  const [connected, setConnected] = useState<Connected | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [version, setVersion] = useState(0);
  // the message being written, with the tab it is of: on a switch the field never takes one tab's
  // text as another's while the new tab's comes (`shownTab` below)
  const [editor, setEditor] = useState<{ tab: string; text: string }>({ tab: "", text: "" });
  const editorText = editor.text;
  const shownTabRef = useRef("");
  const setEditorText = useCallback(
    (next: string | ((current: string) => string)): void => setEditor((current) => ({ tab: shownTabRef.current, text: typeof next === "function" ? next(current.text) : next })),
    [],
  );
  // the message as it is now, for the window's "send" without a field shown
  const editorTextRef = useRef(editorText);
  editorTextRef.current = editorText;
  const { width } = useWindowDimensions();
  const theme = useUserTheme(connected, version);
  usePageLook(theme);
  const prefillSeen = useRef<string | undefined>(undefined);

  useEffect(() => {
    void loadFonts().finally(() => setFontsReady(true));
    const pairWith = (code: string, hub: string): void =>
      void saveDevice(code, hub)
        .then(setEndpoint)
        .catch((reason: unknown) => {
          // a pairing link whose code failed: say why and ask for a code
          setError(reason instanceof Error ? reason.message : String(reason));
          setEndpoint(undefined);
        });
    void readEndpoint()
      .then((arrival) => {
        if (arrival.kind === "endpoint") {
          setEndpoint(arrival.endpoint);
        } else if (arrival.kind === "pair" && onPhone()) {
          setOffered({ code: arrival.code, hub: arrival.hub });
          setEndpoint(undefined);
        } else if (arrival.kind === "pair") {
          pairWith(arrival.code, arrival.hub);
        } else {
          setEndpoint(undefined);
        }
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : String(reason));
        setEndpoint(undefined);
      });
    // a pairing link handed to the app (harness://pair?…, a hub's link on the phone)
    const take = (url: string | null): void => {
      const link = url !== null ? parsePairingLink(url) : undefined;
      if (link !== undefined) {
        pairWith(link.code, link.hub);
      } else {
        // another link (a session's), or none
      }
    };
    void AppLinking.getInitialURL().then(take);
    const subscription = AppLinking.addEventListener("url", ({ url }) => take(url));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (endpoint === null || endpoint === undefined) {
      return;
    } else {
      let disposed = false;
      let current: Connected | undefined;
      connect(endpoint)
        .then((made) => {
          if (disposed) {
            made.client.dispose();
          } else {
            current = made;
            setConnected(made);
            setError(undefined);
            // redraw at most once a frame
            let pending = false;
            made.client.onChange(() => {
              if (!pending) {
                pending = true;
                requestAnimationFrame(() => {
                  pending = false;
                  setVersion((value) => value + 1);
                });
              } else {
                // a redraw is coming
              }
            });
            void made.workbench.activate(0);
          }
        })
        .catch((reason: unknown) => {
          const message = reason instanceof Error ? reason.message : String(reason);
          setError(message);
          if (/unauthorized|unknown|revoked|token/i.test(message) && !endpoint.local) {
            void forgetDevice().then(() => setEndpoint(undefined));
          } else {
            // the hub is unreachable: the client keeps trying once connected; here, say so
          }
        });
      return () => {
        disposed = true;
        current?.client.dispose();
      };
    }
  }, [endpoint]);

  // the editor's mode follows its text (a leading "!" asks for BUILD) in the active session's variant
  const variant = useRef<"advanced" | "simple">("advanced");
  const screen: Screen | undefined = useMemo(() => {
    if (connected === undefined) {
      return undefined;
    } else {
      const drawn = connected.workbench.screen(Math.floor(width / charWidth(theme.chrome)), { mode: modeOfText(editorText, variant.current).mode });
      variant.current = drawn.agent?.state.variant ?? "advanced";
      return drawn;
    }
  }, [connected, version, width, editorText, theme.chrome]);

  // the page or the app going to the background: what is typed goes to the hub now
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => (state !== "active" ? void Promise.all([connected?.workbench.flushDrafts(), connected?.log.flush()]) : undefined));
    return () => subscription.remove();
  }, [connected]);

  // each tab has its own message being written: it comes back with the tab, and is kept as it is typed
  const shownTab = screen?.tab !== undefined ? `${screen.tab.hub}/${screen.tab.sessionId}` : "";
  shownTabRef.current = shownTab;
  useEffect(() => {
    // the tab's draft as its hub has it (begun on another device, maybe); typing here then owns it
    setEditorText(screen?.tab !== undefined ? (connected?.workbench.draftText(screen.tab) ?? "") : "");
  }, [shownTab]);
  // the prompt editor's text, when it closes, is the message
  useEffect(() => {
    const edited = screen?.tab !== undefined ? connected?.workbench.takeEditedDraft(screen.tab) : undefined;
    if (edited !== undefined) {
      setEditorText(edited);
    } else {
      // nothing came back from the editor
    }
  });
  useEffect(() => {
    const tab = connected?.workbench.activeTab();
    if (tab !== undefined && `${tab.hub}/${tab.sessionId}` === shownTab && connected?.workbench.draftText(tab) !== editorText) {
      connected?.workbench.setDraft(tab, editorText);
    } else {
      // the tab's draft already, or another tab coming
    }
  }, [editorText]);

  // what this screen shows, by meaning: test drivers compare it with the TUI's (plan 16.4)
  useEffect(() => {
    const target = globalThis as unknown as { __harnessScreen?: () => unknown };
    target.__harnessScreen = () => ({
      tabs: (screen?.tabs ?? []).map((tab) => ({ title: tab.title, glyph: tab.glyph, node: tab.hub })),
      active: screen?.active ?? 0,
      items: (screen?.items ?? []).map((item) => ({ label: item.label, glyph: item.glyph, kind: item.kind })),
      editor: screen?.zones.editor.kind ?? "none",
      input: screen?.input ?? "editor",
      overlays: screen?.zones.overlays ?? [],
      status: (screen?.zones.aboveEditor.status ?? []).map((line) => line.text),
      running: screen?.zones.aboveEditor.running,
      extensionStatus: screen?.zones.extensionStatus,
      // read when asked, not when drawn: the completion's asks are answered between frames
      completionsAnswered: connected?.workbench.completionsAnswered() ?? true,
      // whether the shown session's transcript has all its entries (its source read them)
      transcriptComplete: screen?.agent?.complete ?? true,
      // the message the model writes now, its text; whether the shown session's agent runs
      streaming: screen?.agent?.streaming !== undefined ? JSON.stringify(screen.agent.streaming.content) : undefined,
      working: screen?.agent?.running ?? false,
    });
  }, [screen, connected]);

  // attention: the sessions that wait for the operator
  const waiting = screen?.tabs.filter((tab) => tab.glyph === "◆").length ?? 0;
  useEffect(() => showAttention(waiting, { waiting: theme.colors.warning, idle: theme.colors.dim }), [waiting, theme.colors.warning, theme.colors.dim]);
  // a system notification when one more session starts waiting (if the user turned them on)
  const waited = useRef(0);
  useEffect(() => {
    if (waiting > waited.current && connected?.client.ui.get("ui.notifications") === true) {
      const titles = screen?.tabs.filter((tab) => tab.glyph === "◆").map((tab) => tab.title) ?? [];
      notifyOperator("harness: waiting for you", titles.join(", "));
    } else {
      // no new waiting session, or notifications are off
    }
    waited.current = waiting;
  }, [waiting]);
  // and when a session finishes (✓ or ✗, not looked at yet)
  const finishedTitles = screen?.tabs.filter((tab) => tab.glyph === "✓" || tab.glyph === "✗").map((tab) => `${tab.glyph} ${tab.title}`) ?? [];
  const finished = useRef(0);
  useEffect(() => {
    if (finishedTitles.length > finished.current && connected?.client.ui.get("ui.notifications") === true) {
      notifyOperator("harness: finished", finishedTitles.join(", "));
    } else {
      // nothing new finished, or notifications are off
    }
    finished.current = finishedTitles.length;
  }, [finishedTitles.length]);

  // the address names the active session; an address (a bookmark, back/forward) opens its session
  const activeTab = screen?.tab;
  const selectedItem = screen?.selected;
  useEffect(() => {
    if (activeTab !== undefined) {
      addressSession(activeTab.hub, activeTab.sessionId, selectedItem);
    } else {
      // no session to name
    }
  }, [activeTab?.hub, activeTab?.sessionId, selectedItem]);
  useEffect(() => {
    if (connected === undefined) {
      return;
    } else {
      const open = (): void => {
        const wanted = addressedSession();
        const index = wanted !== undefined ? connected.workbench.tabs().findIndex((tab) => tab.hub === wanted.node && tab.sessionId === wanted.sessionId) : -1;
        if (wanted === undefined) {
          // the address names no session
        } else if (index >= 0) {
          void connected.workbench.gotoTab(index).then(() => {
            const tab = connected.workbench.activeTab();
            if (tab !== undefined) {
              connected.workbench.select(tab, wanted.item ?? "session");
            } else {
              // the tab went away meanwhile
            }
          });
        } else {
          void connected.client
            .sessions(wanted.node)
            .then((sessions) => sessions.find((session) => session.id === wanted.sessionId))
            .then((session) => (session !== undefined ? connected.workbench.openSession(wanted.node, session) : connected.workbench.notify("warning", `no session ${wanted.sessionId} on ${wanted.node}`)))
            .catch((reason: unknown) => connected.workbench.notify("error", String(reason)));
        }
      };
      open();
      return onAddressChange(open);
    }
  }, [connected]);

  // files handed to the session (dropped on the window, picked) go to its hub and into the message as @path
  const upload = useCallback(
    (files: { name: string; base64: string }[]): void => {
      const tab = connected?.workbench.activeTab();
      if (connected === undefined || tab === undefined) {
        connected?.workbench.notify("warning", "open a session to hand it files");
      } else {
        void Promise.all(files.map((file) => connected.client.connection(tab.hub).request("attachments_put", { session: tab.sessionId, name: file.name, base64: file.base64 })))
          .then((stored) => setEditorText((text) => `${text}${text === "" || text.endsWith(" ") ? "" : " "}${stored.map((file) => `@${file.path}`).join(" ")} `))
          .catch((reason: unknown) => connected.workbench.notify("error", `upload: ${String(reason)}`));
      }
    },
    [connected],
  );
  useEffect(() => (connected !== undefined ? onFilesDropped(globalThis.document?.body, upload) : undefined), [connected, upload]);
  useEffect(() => (connected !== undefined ? onFilesPasted(upload) : undefined), [connected, upload]);

  // a voice message: recorded here, transcribed on the session's hub, inserted into the message
  const [stopRecording, setStopRecording] = useState<(() => Promise<{ base64: string; mime: string }>) | undefined>(undefined);
  const voice = (): void => {
    const tab = connected?.workbench.activeTab();
    if (connected === undefined || tab === undefined) {
      connected?.workbench.notify("warning", "open a session to talk to");
    } else if (stopRecording === undefined) {
      recordVoice()
        .then((stop) => setStopRecording(() => stop))
        .catch((reason: unknown) => connected.workbench.notify("error", `microphone: ${String(reason)}`));
    } else {
      setStopRecording(undefined);
      connected.workbench.notify("info", "transcribing…");
      void stopRecording()
        .then((audio) => connected.client.connection(tab.hub).request("transcribe", audio))
        .then(({ text }) => setEditorText((current) => `${current}${current === "" || current.endsWith(" ") ? "" : " "}${text}`))
        .catch((reason: unknown) => connected.workbench.notify("error", `voice: ${reason instanceof Error ? reason.message : String(reason)}`));
    }
  };

  const device: DeviceActions = {
    download: (path, name) => {
      const tab = connected?.workbench.activeTab();
      if (connected !== undefined && tab !== undefined) {
        void connected.client
          .connection(tab.hub)
          .request("files_get", { path })
          .then((file) => saveFile(name, file.base64))
          .catch((reason: unknown) => connected.workbench.notify("error", `download: ${reason instanceof Error ? reason.message : String(reason)}`));
      } else {
        // no session: no hub to fetch from
      }
    },
    attach: () => {
      void pickFiles()
        .then(upload)
        .catch((reason: unknown) => connected?.workbench.notify("error", String(reason)));
    },
    voice: VOICE_SUPPORTED ? voice : undefined,
    recording: stopRecording !== undefined,
  };

  // a sign-in link of the active session (an MCP server's): this device's browser, once
  const urlOpened = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (screen?.openUrl !== undefined && screen.openUrl.key !== urlOpened.current) {
      urlOpened.current = screen.openUrl.key;
      void Linking.openURL(screen.openUrl.url).catch(() => undefined);
    } else {
      // no new link
    }
  }, [screen?.openUrl?.key]);

  // the agent's (or a branch's) text for the editor, once per key
  useEffect(() => {
    if (screen?.prefill !== undefined && screen.prefill.key !== prefillSeen.current) {
      prefillSeen.current = screen.prefill.key;
      setEditorText(screen.prefill.text);
    } else {
      // nothing new for the editor
    }
  }, [screen?.prefill?.key]);

  // the chat field's completion open: its keys are its own (the window's keys leave them)
  const completing = useRef(false);
  const onCompleting = useCallback((open: boolean) => void (completing.current = open), []);

  const act = useCallback(
    (action: ActionId): void => {
      if (connected === undefined) {
        return;
      } else if (action === "editor.submit") {
        if (chatFieldSubmit.current !== undefined) {
          chatFieldSubmit.current();
        } else {
          submitRef.current(editorTextRef.current);
        }
      } else if (action === "editor.newline") {
        setEditorText((current) => `${current}\n`);
      } else if (action === "transcript.pageUp" || action === "transcript.pageDown") {
        transcriptPager.current?.(action === "transcript.pageUp" ? -1 : 1);
      } else if (action === "transcript.top") {
        // the session's start read first: the beginning is the session's
        const model = screenRef.current?.agent;
        const loading = model !== undefined ? (connected.client.sourceOf(model)?.focus("start") ?? Promise.resolve()) : Promise.resolve();
        void loading
          .then(() => transcriptPager.current?.("top"))
          .catch((error: unknown) => connected.workbench.notify("error", `older entries: ${error instanceof Error ? error.message : String(error)}`));
      } else if (action === "transcript.bottom") {
        transcriptPager.current?.("bottom");
      } else if (action === "clipboard.paste") {
        // harness's paste (the platform's own paste key stays the browser's): files to the session,
        // text into the field as the browser's paste goes (a large one folded)
        void readClipboard()
          .then((content) => {
            if (content.files.length > 0) {
              upload(content.files);
            } else {
              // no files
            }
            if (content.text === "") {
              // no text
            } else if (chatFieldPaste.current !== undefined) {
              chatFieldPaste.current(content.text);
            } else {
              setEditorText((current) => `${current}${content.text}`);
            }
          })
          .catch(() => connected.workbench.notify("warning", `the browser keeps the clipboard: paste with ${/Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "Cmd" : "Ctrl"}+V`));
      } else if (action === "strip.tabs") {
        // the keyboard into the strip (its sessions); a hidden one comes over the screen first
        if (screen?.strips.left === true || screen?.zones.overlays.includes("tabs") === true) {
          focusList("sessions");
        } else {
          // the strip comes over the screen once it is drawn: the keyboard goes into it then
          const into = (frames: number): void => void (focusList("sessions") || frames === 0 ? undefined : requestAnimationFrame(() => into(frames - 1)));
          void connected.workbench.act(action).then(() => into(STRIP_FRAMES));
        }
      } else {
        void connected.workbench.act(action);
      }
    },
    [connected, screen?.strips.left, screen?.zones.overlays],
  );
  // actions chosen in the panel act as their keys do
  useEffect(() => {
    if (connected !== undefined) {
      connected.workbench.uiAct = act;
    } else {
      // not connected yet
    }
  }, [connected, act]);

  // the window's state as the keyboard's policy reads it (the strip's focus is found by the keyboard)
  const screenRef = useRef(screen);
  screenRef.current = screen;
  useEffect(
    () =>
      listenKeys(act, () => ({
        input: screenRef.current?.input ?? "editor",
        panel: screenRef.current?.zones.overlays.includes("panel") === true,
        terminal: screenRef.current?.terminal?.program.kind === "shell",
        prompt: screenRef.current?.terminal?.program.kind === "prompt",
        completing: completing.current,
      }), () => keymapOf(connected?.client.ui.values ?? {}), (command) => void connected?.workbench.runCommand(command, () => undefined)),
    [act, connected],
  );

  const submit = (text: string): void => {
    if (connected === undefined || text.trim() === "") {
      return;
    } else {
      setEditorText("");
      void (async () => {
        if (!(await connected.workbench.clientCommand(text, () => undefined))) {
          const variant = screen?.agent?.state.variant ?? "advanced";
          const { mode, text: message } = modeOfText(text, variant);
          transcriptPager.current?.("bottom"); // the message sent and its answer in sight
          await connected.workbench.prompt(message, mode);
        } else {
          // the client ran it
        }
      })();
    }
  };
  // the panel's "send" acts on the message as it is now
  const submitRef = useRef(submit);
  submitRef.current = submit;

  const loadOlder = (agent: AgentModel): void => {
    // the entries just above what is shown first (its source reads them all anyway)
    // the session's first item (this window's own, the intro, may come before it)
    const gap = agent.items.find((item) => item.kind !== "local" && item.kind !== "document");
    const source = connected?.client.sourceOf(agent);
    if (source !== undefined && gap?.kind === "gap") {
      void source.focus(gap.to - 1);
    } else if (source !== undefined) {
      void source.load();
    } else {
      // nothing to load into
    }
  };

  const body = !fontsReady || endpoint === null ? (
    <View style={{ flex: 1, backgroundColor: theme.colors.pageBg }} />
  ) : endpoint === undefined ? (
    <Pairing
      error={error}
      offered={offered}
      onPair={(code, url) =>
        void saveDevice(code, url)
          .then((made) => {
            setOffered(undefined);
            setEndpoint(made);
          })
          .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      }
    />
  ) : screen === undefined || connected === undefined ? (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.pageBg }}>
      <T color={error !== undefined ? "error" : "muted"}>{error ?? "connecting…"}</T>
    </View>
  ) : (
    // a press on an image shows it over the window: the workbench's (the window's view)
    <ShowImage.Provider value={(image) => connected.workbench.showImage(image)}>
      <Shell screen={screen} workbench={connected.workbench} editorText={editorText} editorTab={editor.tab} onEditorText={setEditorText} onSubmit={submit} onCompleting={onCompleting} onLoadOlder={loadOlder} device={device} panes={connected.client.ui.get("ui.panes")} onPanes={(panes) => void connected.client.ui.set("ui.panes", panes)} />
    </ShowImage.Provider>
  );
  // the system's bars and keyboard never cover the screen (native; on web the insets are zero)
  return (
    <SafeAreaProvider>
      <ThemeContext.Provider value={theme}>
        <SafeAreaView edges={["top", "bottom", "left", "right"]} style={{ flex: 1, backgroundColor: theme.colors.pageBg }}>
          <KeyboardAvoidingView behavior={Platform.OS === "web" ? undefined : "padding"} style={{ flex: 1 }}>
            {body}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </ThemeContext.Provider>
    </SafeAreaProvider>
  );
}
