// The page's own parts drawn by the theme: the browser's controls and scrollbars are dark or light
// as the theme is (`color-scheme`), and a scrollbar the page draws itself is thin, in the theme's
// `scrollbarThumb`, on no track. Lists and the transcript scroll through Scrollable, whose own thumb
// is drawn over its content: the browser's scrollbar is hidden there (`data-scrollable`).

import { useEffect } from "react";
import type { Theme } from "./theme.tsx";

const STYLE_ID = "harness-page-look";

/** The page's look for `theme`, kept as the theme changes. */
export function usePageLook(theme: Theme): void {
  const thumb = theme.colors.scrollbarThumb;
  useEffect(() => {
    document.documentElement.style.colorScheme = theme.appearance;
    const text = [
      `* { scrollbar-width: thin; scrollbar-color: color-mix(in srgb, ${thumb} 40%, transparent) transparent; }`,
      "[data-scrollable] { scrollbar-width: none; }",
      "[data-scrollable]::-webkit-scrollbar { display: none; }",
    ].join("\n");
    const existing = document.getElementById(STYLE_ID);
    if (existing !== null) {
      existing.textContent = text;
    } else {
      const element = document.createElement("style");
      element.id = STYLE_ID;
      element.textContent = text;
      document.head.appendChild(element);
    }
  }, [theme.appearance, thumb]);
}
