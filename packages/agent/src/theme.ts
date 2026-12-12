// pi's process-wide theme instance (what ctx.ui.theme is in pi's own modes). pi exports the theme
// functions but not this instance, so it is imported from the file pi's own modules import: a static
// import by its path, one module instance (in the sources and in a bundle), initialized by initTheme().

import type { Theme } from "@earendil-works/pi-coding-agent";
import { theme } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";

export function getTheme(): Theme {
  return theme;
}
