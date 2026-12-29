// Telegram of the operator's own account for the agents (docs/extending/tools.md, "Telegram"): the
// bundle's telegram-mcp as the MCP server `telegram`, behind the operator's own skill `telegram`;
// each machine its own session (`harness telegram login`), kept in the store of secrets.

/** The MCP server of the operator's Telegram. */
export const TELEGRAM_SERVER = "telegram";

/** The operator's own skill, his rules of its use: reading it whole opens the server's tools in a run. */
export const TELEGRAM_SKILL = "telegram";

/** The bundled skill that sets Telegram up with the operator and writes his `telegram` skill. */
export const TELEGRAM_SETUP_SKILL = "telegram-setup";

/**
 * What Telegram shows of this client in Settings → Devices, sent on every connection (telegram-mcp's
 * client_identity.py): the login and the server send the same, or each connection would rename the
 * device's row.
 */
export function telegramDevice(machine: string, version: string): Record<string, string> {
  return {
    TELEGRAM_DEVICE_MODEL: `harness (${machine})`,
    TELEGRAM_SYSTEM_VERSION: "telegram-mcp",
    TELEGRAM_APP_VERSION: version,
  };
}
