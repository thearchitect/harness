// The app's own rows of the panel's UI tab: the fonts of its two zones and, on web, browser
// notifications. They are this client's (its store: a phone's files, a web client's at the hub that
// served it), as every interface setting is.

import type { ClientModel } from "#client/model/client-model.ts";
import type { UiRow } from "#client/workbench/ui-section.ts";
import type { Workbench } from "#client/workbench/workbench.ts";
import { Dimensions } from "react-native";
import { defaultFont, FONT_FAMILIES, TERMINUS_SIZES, zoneOf, type FontFamily } from "./theme/theme.tsx";

const SIZES = [11, 12, 13, 14, 15, 16, 18, 20];

const ZONES = [
  { key: "ui.font.chat", id: "font.chat", label: "chat font" },
  { key: "ui.font.chrome", id: "font.panels", label: "panels font" },
] as const;

export function appUiRows(client: ClientModel, workbench: Workbench, notifications: { supported: boolean; request(): Promise<boolean> }): UiRow[] {
  // a zone's font unless chosen: the window's default (by its width now)
  const fallback = defaultFont(Dimensions.get("window").width);
  const fonts: UiRow[] = ZONES.map((zone) => {
    const current = zoneOf(client.ui.get(zone.key), fallback);
    return {
      section: "fonts",
      item: { kind: "action", id: zone.id, label: zone.label, hint: `${current.family} ${current.size}` },
      apply: () =>
        workbench.openPicker({
          id: `${zone.key}.family`,
          title: zone.label,
          items: (Object.keys(FONT_FAMILIES) as FontFamily[]).map((family) => ({ value: family, label: family })),
          choose: (family) =>
            workbench.openPicker({
              id: `${zone.key}.size`,
              title: `${zone.label}: ${family}`,
              items: (family === "terminus" ? TERMINUS_SIZES : SIZES).map((size) => ({ value: String(size), label: `${size}px` })),
              choose: (size) => client.ui.set(zone.key, { family, size: Number(size) }),
            }),
        }),
    };
  });
  const enabled = client.ui.get("ui.notifications") === true;
  const notify: UiRow[] = notifications.supported
    ? [
        {
          section: "window",
          item: { kind: "toggle", id: "notifications", label: "notifications", tone: "success", on: enabled },
          apply: async () => {
            if (enabled) {
              await client.ui.set("ui.notifications", false);
            } else if (await notifications.request()) {
              await client.ui.set("ui.notifications", true);
            } else {
              throw new Error("the browser does not allow notifications for this page");
            }
          },
        },
      ]
    : [];
  return [...fonts, ...notify];
}
