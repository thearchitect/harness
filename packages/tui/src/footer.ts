// The footer of the active session: the gate line (madness, simple) with the session id and, at
// its end, the panel's key; then where it runs, its model and thinking, how full its context is,
// what it cost.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";
import { cut } from "#extension/presentation/tui/cut.ts";
import type { AgentModel } from "#client/model/agent-model.ts";
import { formatCost } from "#extension/presentation/modes.ts";

export class Footer implements Component {
  model: AgentModel | undefined;
  hub = "";
  /** `user@host` the session's hub runs as. */
  account: string | undefined;
  /** The panel's key, said at the gate line's end (`[ctrl+\] for menu`, the key in the text's color). */
  menuKey = "";
  private readonly theme: () => Theme;

  constructor(theme: () => Theme) {
    this.theme = theme;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const theme = this.theme();
    const model = this.model;
    if (model?.session === undefined) {
      return []; // the choice of a new session's folder, or a session starting: nothing of a session to tell
    } else {
      const session = model.session;
      const home = process.env.HOME ?? "";
      const cwd = home !== "" && session.cwd.startsWith(home) ? `~${session.cwd.slice(home.length)}` : session.cwd;
      const left = `${this.hub}:${cwd}`;
      const context = session.usage.contextPercent !== undefined ? `${Math.round(session.usage.contextPercent)}%` : "?%";
      const right = [
        model.state.model !== undefined
          ? `${model.state.model.ref} → ${model.state.model.resolved.split("/").slice(1).join("/")}`
          : session.model !== undefined
            ? `${session.model.provider}/${session.model.id}`
            : "no model",
        session.thinkingLevel !== "off" ? session.thinkingLevel : undefined,
        `ctx ${context}`,
        formatCost(session.usage.costUsd),
      ]
        .filter((part) => part !== undefined)
        .join(" · ");
      const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right) - 2);
      const first = theme.fg("dim", cut(` ${left}${" ".repeat(gap)}${right} `, width));

      const state = model.state;
      const simple = state.variant === "simple" ? `${theme.fg("success", "simple")} ` : "";
      const gate = state.madness ? theme.fg("error", theme.bold("this is madness")) : theme.fg("dim", "you shall not pass");
      const account = this.account !== undefined ? `✻ ${this.account} ` : "";
      const menu = this.menuKey !== "" ? `${theme.fg("dim", " ✻ [")}${theme.fg("text", this.menuKey)}${theme.fg("dim", "] for menu")}` : "";
      const second = cut(` ${simple}${theme.fg("dim", "✻")} ${gate} ${theme.fg("dim", `${account}✻ session ${session.sessionId}`)}${menu}`, width);
      return [second, first];
    }
  }
}
