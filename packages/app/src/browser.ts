// What iOS and Android add to the shared screen (plan 10.1, native details): files go out through
// the system's share sheet and come in from the photo library or the document picker; voice is
// recorded with the microphone; `harness://<hub>/<session>[/<item>]` links open a session. No
// page title, drag and drop or pasted files: attention shows in the strips' glyphs.

import { AudioModule, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync } from "expo-audio";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { logDay, logLine } from "#protocol/log.ts";
import type { LogStore } from "#client/model/client-log.ts";
import type { CachedBranch, TranscriptCache } from "#client/model/transcript-source.ts";
import { decode, encode } from "#protocol/documents/document.ts";
import { TRANSCRIPT_CACHE } from "#protocol/documents/kinds.ts";
import * as ImagePicker from "expo-image-picker";
import * as Linking from "expo-linking";
import * as Sharing from "expo-sharing";
import { Alert } from "react-native";
import type { ClientFile, ClientStore } from "#client/settings/client-settings.ts";
import type { StateRequest } from "#client/settings/stores.ts";
import * as SecureStore from "expo-secure-store";

/**
 * The client's store, this device's own: its settings and its window's view as files of the app's
 * documents, its other hubs (their tokens) in the system's keychain.
 */
export function clientStore(_request: StateRequest): ClientStore {
  const fileOf = (file: ClientFile): File => new File(Paths.document, `client-${file}.json`);
  const pendingOf = (file: ClientFile): File => new File(Paths.document, `client-${file}.json.next`);
  // a value that does not parse is none, and told (the readers decode what parses: client-documents.ts)
  const parse = (file: ClientFile, text: string): unknown => {
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      store.problem?.({ kind: `client ${file}`, path: `the app's ${file}`, problem: "unparsable", detail: `not JSON: ${(error as Error).message}`, restored: "initial" });
      return undefined;
    }
  };
  const read = async (file: ClientFile): Promise<unknown> => {
    if (file === "remotes") {
      const stored = await SecureStore.getItemAsync(REMOTES_KEY);
      return stored !== null ? parse(file, stored) : undefined;
    } else {
      // a write cut short before its move: the file it was to become
      const stored = fileOf(file).exists ? fileOf(file) : pendingOf(file);
      return stored.exists ? parse(file, await stored.text()) : undefined;
    }
  };
  const store: ClientStore = {
    read,
    // one app on a device: nobody else writes meanwhile; a file is written beside and moved in place
    update: async (file, change) => {
      const next = change(await read(file));
      if (file === "remotes") {
        await SecureStore.setItemAsync(REMOTES_KEY, JSON.stringify(next ?? []));
      } else {
        const pending = pendingOf(file);
        if (!pending.exists) {
          pending.create();
        } else {
          // a write cut short before: written over
        }
        await pending.write(JSON.stringify(next ?? null));
        const stored = fileOf(file);
        if (stored.exists) {
          stored.delete();
        } else {
          // the first write
        }
        pending.move(stored);
      }
      return next;
    },
  };
  return store;
}

const REMOTES_KEY = "harness.remotes";

/**
 * The app's copies of transcripts (transcript-source.ts): the `transcript-cache` document of each
 * session among the app's caches, `transcripts/<hub>/<session id>.json`; one in another format or
 * that does not decode is removed (its hub has the session).
 */
export function transcriptCache(): TranscriptCache | undefined {
  const root = new Directory(Paths.cache, "transcripts");
  const fileOf = (hub: string, sessionId: string): File => new File(root, encodeURIComponent(hub), `${encodeURIComponent(sessionId)}.json`);
  return {
    load: async (hub, sessionId): Promise<CachedBranch | undefined> => {
      const file = fileOf(hub, sessionId);
      if (!file.exists) {
        return undefined;
      } else {
        let raw: unknown;
        try {
          raw = JSON.parse(await file.text());
        } catch {
          raw = undefined; // not JSON: removed below
        }
        const decoded = decode(TRANSCRIPT_CACHE, raw);
        if (decoded.ok && decoded.from === TRANSCRIPT_CACHE.version) {
          return decoded.value.count > 0 ? decoded.value : undefined;
        } else {
          file.delete(); // another format, or broken
          return undefined;
        }
      }
    },
    save: async (hub, sessionId, branch) => {
      const file = fileOf(hub, sessionId);
      const dir = new Directory(root, encodeURIComponent(hub));
      if (!dir.exists) {
        dir.create({ intermediates: true });
      } else {
        // there already
      }
      if (!file.exists) {
        file.create();
      } else {
        // written over
      }
      await file.write(JSON.stringify(encode(TRANSCRIPT_CACHE, branch)));
    },
    drop: async (hub, sessionId) => {
      const file = fileOf(hub, sessionId);
      if (file.exists) {
        file.delete();
      } else {
        // none kept
      }
    },
  };
}

/** The app's own log (client-log.ts): a file a day among the app's documents, `log/<day>.jsonl`. */
export function logStore(): LogStore {
  const dir = new Directory(Paths.document, "log");
  return {
    append: async (records) => {
      if (!dir.exists) {
        dir.create({ intermediates: true });
      } else {
        // there already
      }
      const days = new Map<string, string[]>();
      for (const record of records) {
        days.set(logDay(record.at), [...(days.get(logDay(record.at)) ?? []), `${logLine(record)}\n`]);
      }
      for (const [day, lines] of days) {
        const file = new File(dir, `${day}.jsonl`);
        const before = file.exists ? await file.text() : "";
        if (!file.exists) {
          file.create();
        } else {
          // appended to
        }
        await file.write(`${before}${lines.join("")}`);
      }
    },
    sweep: (days) => {
      const oldest = logDay(Date.now() - days * 24 * 3600 * 1000);
      for (const entry of dir.exists ? dir.list() : []) {
        if (entry instanceof File && entry.name.slice(0, 10) < oldest) {
          entry.delete();
        } else {
          // a kept day
        }
      }
    },
  };
}

export function showAttention(_waiting: number, _colors: { waiting: string; idle: string }): void {
  // the strips' glyphs carry it
}

/** System notifications are push notifications on iOS and Android: the README's TODO (plan A27). */
export const NOTIFICATIONS_SUPPORTED = false;

export async function requestNotifications(): Promise<boolean> {
  return false;
}

export function notifyOperator(_title: string, _body: string): void {
  // no notifications while the app is in the background yet
}

/** A file from the session's node: written to the app's cache, offered through the share sheet (save, send, open). */
export function saveFile(name: string, base64: string): void {
  const file = new File(Paths.cache, name.replace(/[/\\]/g, "_"));
  if (file.exists) {
    file.delete();
  } else {
    // a new file
  }
  file.create();
  file.write(base64, { encoding: "base64" });
  void Sharing.shareAsync(file.uri, { dialogTitle: name });
}

async function readAsset(uri: string, name: string): Promise<{ name: string; base64: string }> {
  return { name, base64: await new File(uri).base64() };
}

/** Photos from the library or documents from the picker, as the user chooses. */
export function pickFiles(): Promise<{ name: string; base64: string }[]> {
  return new Promise((resolve, reject) => {
    const photos = async (): Promise<void> => {
      const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, quality: 1 });
      resolve(picked.canceled ? [] : await Promise.all(picked.assets.map((asset, index) => readAsset(asset.uri, asset.fileName ?? `photo-${index + 1}.${asset.mimeType?.split("/")[1] ?? "jpg"}`))));
    };
    const documents = async (): Promise<void> => {
      const picked = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
      resolve(picked.canceled ? [] : await Promise.all(picked.assets.map((asset) => readAsset(asset.uri, asset.name))));
    };
    Alert.alert("Attach", undefined, [
      { text: "Photos", onPress: () => void photos().catch(reject) },
      { text: "Files", onPress: () => void documents().catch(reject) },
      { text: "Cancel", style: "cancel", onPress: () => resolve([]) },
    ]);
  });
}

export const VOICE_SUPPORTED = true;

/** Records the microphone (m4a); the returned stop gives the recording. */
export async function recordVoice(): Promise<() => Promise<{ base64: string; mime: string }>> {
  const permission = await requestRecordingPermissionsAsync();
  if (!permission.granted) {
    throw new Error("the microphone is not allowed (the system's settings)");
  } else {
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    const recorder = new AudioModule.AudioRecorder(RecordingPresets.HIGH_QUALITY);
    await recorder.prepareToRecordAsync();
    recorder.record();
    return async () => {
      await recorder.stop();
      await setAudioModeAsync({ allowsRecording: false });
      if (recorder.uri === null) {
        throw new Error("nothing was recorded");
      } else {
        return { base64: await new File(recorder.uri).base64(), mime: "audio/mp4" };
      }
    };
  }
}

/** The session the last `harness://` link named. */
let linked: { node: string; sessionId: string; item?: string } | undefined;

function parseLink(url: string | null): { node: string; sessionId: string; item?: string } | undefined {
  const parsed = url !== null ? Linking.parse(url) : undefined;
  const parts = [parsed?.hostname, ...(parsed?.path ?? "").split("/")].filter((part): part is string => part !== undefined && part !== null && part !== "");
  return parts.length >= 2 ? { node: parts[0] ?? "", sessionId: parts[1] ?? "", ...(parts[2] !== undefined ? { item: parts[2] } : {}) } : undefined;
}

export function addressedSession(): { node: string; sessionId: string; item?: string } | undefined {
  return linked;
}

export function addressSession(_node: string, _sessionId: string, _item?: string): void {
  // no address bar
}

/** A `harness://` link opened the app (or reached it while open): the listener opens its session. */
export function onAddressChange(listener: () => void): () => void {
  void Linking.getInitialURL().then((url) => {
    linked = parseLink(url);
    listener();
  });
  const subscription = Linking.addEventListener("url", ({ url }) => {
    linked = parseLink(url);
    listener();
  });
  return () => subscription.remove();
}

/** What the clipboard holds, read on the operator's key: its files and its text. */
export type ClipboardContent = { files: { name: string; base64: string }[]; text: string };

/** The system's clipboard gives the app its text only. */
export async function readClipboard(): Promise<ClipboardContent> {
  return { files: [], text: await Clipboard.getStringAsync() };
}

export function onFilesPasted(_listener: (files: { name: string; base64: string }[]) => void): () => void {
  return () => undefined; // the system's paste gives text only
}

export function onFilesDropped(_element: unknown, _listener: (files: { name: string; base64: string }[]) => void): () => void {
  return () => undefined;
}
