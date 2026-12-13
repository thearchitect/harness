# Themes

Themes are pi's format ([themes.md](../../pi/coding-agent/docs/themes.md#understand-the-theme-file)).
The client chooses the theme, not the agent: `ui.theme` in the client's own settings
([operations/settings.md](../operations/settings.md#interface-settings)) names one of the built-in
themes or a theme file in `~/.harness/agent/themes/` (of the hub, for the app); without it every
client draws `dark` (`packages/protocol/src/ui-theme.ts`). `system` — pi's theme from the terminal's
colors, light and dark followed — is chosen like any other. A change applies at once. Agents draw
bridged components with `dark`.
