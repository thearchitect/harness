// A file shown to the operator, as the TUI shows it: display_file's result (its details) and the
// help's documents — Markdown drawn, code highlighted as a block, plain text as it is, a picture; the
// lines shown when not the whole file.

import { createContext, useContext, useEffect, useState } from "react";
import { Image, Linking, Platform, Pressable, View } from "react-native";
import type { ShownImage } from "#client/workbench/workbench.ts";
import { useTheme } from "../theme/theme.tsx";
import { CodeBlock, Markdown } from "./Markdown.tsx";
import { T } from "./primitives.tsx";
import { DETAIL_TYPES, entryValue, type ShownCard, type ShownFile } from "#protocol/documents/entries.ts";
import { formatSize } from "#protocol/file-types.ts";
import type { FileAction, FileDrift } from "#client/files/files.ts";

/** What a file's row asks of its window (the workbench's): the actions of the session shown, what it knows of a file, an action taken; told of a change. */
export type FileHost = {
  fileActions(): readonly FileAction[];
  fileDrift(card: ShownCard): FileDrift | undefined;
  fileAction(card: ShownCard, action: FileAction): void;
  onFilesChanged(listener: () => void): () => void;
};

export const FileHostContext = createContext<FileHost | undefined>(undefined);

const DRIFT_TEXT: Record<FileDrift, string> = { changed: "changed since shown", gone: "not on the hub" };

/** A file's actions: small buttons in `muted`, lit under the pointer (or focused); beside them what the row knows of the file. */
export function FileActions({ card }: { card: ShownCard }) {
  const host = useContext(FileHostContext);
  const [, setVersion] = useState(0);
  useEffect(() => host?.onFilesChanged(() => setVersion((version) => version + 1)), [host]);
  const actions = host?.fileActions() ?? [];
  const drift = host?.fileDrift(card);
  return host === undefined || actions.length === 0 ? null : (
    <View accessibilityLabel={`${card.file.name} actions`} style={{ flexDirection: "row", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
      {actions.map((action) => (
        <FileButton key={action} label={action} onPress={() => host.fileAction(card, action)} />
      ))}
      {drift !== undefined ? (
        <T zone="chat" color="warning">
          {DRIFT_TEXT[drift]}
        </T>
      ) : null}
    </View>
  );
}

function FileButton({ label, onPress }: { label: string; onPress: () => void }) {
  const [lit, setLit] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onHoverIn={() => setLit(true)} onHoverOut={() => setLit(false)} onFocus={() => setLit(true)} onBlur={() => setLit(false)}>
      <T zone="chat" color={lit ? "accent" : "muted"}>
        {label}
      </T>
    </Pressable>
  );
}

/** A file shown as a card: its name, size and type, its path on the hub (an older send_file's comment above them). */
export function FileCard({ card }: { card: ShownCard }) {
  const size = card.file.size > 0 || card.file.modified !== undefined ? ` · ${formatSize(card.file.size)}` : "";
  return (
    <View style={{ gap: 2 }}>
      {card.comment !== undefined ? (
        <T zone="chat" color="toolOutput" selectable>
          {card.comment}
        </T>
      ) : null}
      <T zone="chat" color="toolOutput" selectable>
        {card.file.name}
        <T zone="chat" color="muted">{`${size} · ${card.file.type}`}</T>
      </T>
      <T zone="chat" color="dim" selectable>
        {card.file.path}
      </T>
    </View>
  );
}

/** How a press on an image shows it over the window: the workbench's (the window's view), given by the shell. */
export const ShowImage = createContext<(image: ShownImage) => void>(() => undefined);

/** An image of a result: small in the row; a press shows it over the window, as a dialog. */
export function ZoomableImage({ uri, label = "tool image" }: { uri: string; label?: string }) {
  const show = useContext(ShowImage);
  return (
    <Pressable accessibilityRole="imagebutton" accessibilityLabel={`${label} (press to enlarge)`} onPress={() => show({ uri, label })}>
      <Image source={{ uri }} style={{ width: 320, height: 200 }} resizeMode="contain" />
    </Pressable>
  );
}

/**
 * The picture shown over the window (Screen.image): the window's dialog while it is there — Esc or a
 * press closes it, and only it (a run goes on).
 */
export function ImageOverlay({ image, onClose }: { image: ShownImage; onClose: () => void }) {
  const theme = useTheme();
  // a browser's Esc: the dialog's, before any other listener of the page
  useEffect(() => {
    if (Platform.OS !== "web") {
      return undefined; // a phone closes it by a press
    } else {
      const key = (event: KeyboardEvent): void => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else {
          // the dialog has no other key
        }
      };
      globalThis.addEventListener("keydown", key, true);
      return () => globalThis.removeEventListener("keydown", key, true);
    }
  }, [onClose]);
  return (
    <View accessibilityRole="none" accessibilityLabel="image shown" style={{ position: "absolute", inset: 0, zIndex: 20 } as never}>
      <Pressable accessibilityLabel="Close the image" onPress={onClose} style={{ flex: 1, backgroundColor: theme.colors.pageBg, padding: 16 }}>
        <Image accessibilityLabel={`${image.label}, enlarged`} source={{ uri: image.uri }} style={{ flex: 1 }} resizeMode="contain" />
      </Pressable>
    </View>
  );
}

/** display_file's details (extension/presentation/display_file.ts), as stored with its result. */
export type DisplayDetails =
  | { kind: "file"; path: string; file: ShownFile }
  | { kind: "text"; path: string; text: string; language: string | undefined; markdown: boolean; firstLine: number; lastLine: number; totalLines: number; file?: ShownFile }
  | { kind: "image"; path: string; data: string; mimeType: string; originalWidth: number; originalHeight: number; file?: ShownFile };

/** Whether a result's details are display_file's. */
export function displayDetailsOf(details: unknown): DisplayDetails | undefined {
  // read through its format (protocol/documents/entries.ts): one this client does not read shows as text
  return entryValue<typeof DETAIL_TYPES.displayFile.schema, DisplayDetails>(DETAIL_TYPES.displayFile, details);
}

/**
 * Where a link of a document of harness goes: another document of its hub shows in the transcript
 * too (App sets it from the workbench); any other link opens on this device.
 */
export const documentLinks: { current: ((item: { hub: string; path: string }, href: string) => void) | undefined } = { current: undefined };

export function DisplayView({ details, onLink }: { details: DisplayDetails; onLink?: (href: string) => void }) {
  const kind = details.kind;
  switch (kind) {
    case "file":
      return <FileCard card={{ kind: "file", file: details.file }} />;
    case "text": {
      const partial = details.totalLines > 0 && (details.firstLine > 1 || details.lastLine < details.totalLines);
      return (
        <View style={{ gap: 4 }}>
          {details.markdown ? (
            <Markdown source={details.text} {...(onLink !== undefined ? { onLink } : {})} />
          ) : details.language !== undefined ? (
            <CodeBlock text={details.text} lang={details.language} />
          ) : (
            <T zone="chat" color="toolOutput" selectable>
              {details.text}
            </T>
          )}
          {details.totalLines === 0 ? (
            <T zone="chat" color="dim">
              (empty file)
            </T>
          ) : partial ? (
            <T zone="chat" color="dim">{`lines ${details.firstLine}-${details.lastLine} of ${details.totalLines}`}</T>
          ) : null}
        </View>
      );
    }
    case "image":
      return <ZoomableImage uri={`data:${details.mimeType};base64,${details.data}`} />;
    default:
      throw new Error(`unknown display kind: ${String(kind satisfies never)}`);
  }
}

/** One of harness's documents, this window's own (the help): its path, its Markdown; its links open. */
export function DocumentBlock({ item }: { item: { hub: string; path: string; text: string } }) {
  const open = (href: string): void => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || documentLinks.current === undefined) {
      void Linking.openURL(href);
    } else {
      documentLinks.current(item, href);
    }
  };
  return (
    <View accessibilityLabel={`harness docs ${item.path}`} style={{ gap: 4 }}>
      <T zone="chat" color="dim">{`harness docs · ${item.path}`}</T>
      <DisplayView details={{ kind: "text", path: item.path, text: item.text, language: undefined, markdown: true, firstLine: 1, lastLine: 1, totalLines: 1 }} onLink={open} />
    </View>
  );
}
