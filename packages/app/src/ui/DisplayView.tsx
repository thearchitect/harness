// A file shown to the operator, as the TUI shows it: display_file's result (its details) and the
// help's documents — Markdown drawn, code highlighted as a block, plain text as it is, a picture; the
// lines shown when not the whole file.

import { createContext, useContext, useEffect } from "react";
import { Image, Linking, Platform, Pressable, View } from "react-native";
import type { ShownImage } from "#client/workbench/workbench.ts";
import { useTheme } from "../theme/theme.tsx";
import { CodeBlock, Markdown } from "./Markdown.tsx";
import { T } from "./primitives.tsx";
import { DETAIL_TYPES, entryValue } from "#protocol/documents/entries.ts";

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
  | { kind: "text"; path: string; text: string; language: string | undefined; markdown: boolean; firstLine: number; lastLine: number; totalLines: number }
  | { kind: "image"; path: string; data: string; mimeType: string; originalWidth: number; originalHeight: number };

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
