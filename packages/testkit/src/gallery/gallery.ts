// The TUI gallery: every fixture drawn by the TUI's own components on a virtual terminal, captured
// as text, ANSI and PNG into `.test-reports/<run>/gallery/` with an index.html. A tool for looking,
// not a test: it fails only when a fixture cannot be drawn (an exception, an empty screen).
// `--compare <dir>` lists, per fixture, the earlier capture next to the new one for review.

import { initTheme } from "@earendil-works/pi-coding-agent";
import { Container, CURSOR_MARKER, TuiAltScreen, type Component, type TUI } from "@earendil-works/pi-tui";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { GateDialog } from "#extension/presentation/tui/gate.ts";
import { DialogFrame } from "#extension/presentation/tui/dialog-frame.ts";
import { interactionTitle } from "#client/workbench/dialogs.ts";
import { AskUserView } from "#tui/ask-user.ts";
import { LoginView } from "#tui/login.ts";
import { SecretDialog } from "#extension/presentation/tui/secret.ts";
import { choiceDialog, piDialog } from "#extension/presentation/tui/dialogs.ts";
import type { InteractionRequest } from "#protocol/interactions.ts";
import { SideStrip, type StripActions } from "#tui/columns.ts";
import { getTheme } from "#tui/pi-internals.ts";
import { appWebDir } from "#hub/endpoints/static.ts";
import { startAppWindow } from "#hub/app-window.ts";
import { browserEnv, bundledBrowser, gridHtml, NoBrowserError, screenshot } from "../capture/rasterize.ts";
import { VirtualTerminal } from "../drivers/terminal.ts";
import { INTERACTIONS, ITEMS, HUBS, SESSION_ROWS, TABS } from "../fixtures/fixtures.ts";
import { reportsRoot } from "../report/report.ts";
import { until } from "../wait.ts";
import { watched } from "../watchdog.ts";

/** The strips are only drawn here. */
const STRIP_INERT: StripActions = { open: () => undefined, close: () => undefined, name: () => undefined, applyName: () => undefined, cancelName: () => undefined };

type Exhibit = { name: string; width: number; component(tui: TUI): Component };

function interaction(tui: TUI, request: InteractionRequest): Component {
  const theme = getTheme();
  const answer = (): void => undefined;
  switch (request.kind) {
    case "gate":
      return new GateDialog(tui, theme, request.payload, answer);
    case "secret":
      return new SecretDialog(tui, theme, request.payload, answer);
    case "questions":
      return new AskUserView(tui, getTheme, request.payload, answer, () => undefined);
    case "choice":
      return choiceDialog(tui, request.payload, answer);
    case "pi-dialog":
      return piDialog(tui, request.payload, answer);
    case "login":
      return new LoginView(tui, getTheme, request.payload, answer, { open: () => undefined, copy: async () => undefined, notify: () => undefined });
    case "display":
      throw new Error("display has no dialog in the TUI");
    default:
      throw new Error(`unknown interaction: ${JSON.stringify(request satisfies never)}`);
  }
}

export function exhibits(): Exhibit[] {
  const theme = () => getTheme();
  return [
    // in the dialogs' frame, as the editor's place shows them
    ...Object.entries(INTERACTIONS).map(([name, request]) => ({
      name: `interaction-${name}`,
      width: 100,
      component: (tui: TUI) => new DialogFrame(theme, () => interactionTitle(request), interaction(tui, request)),
    })),
    {
      // the strip's three blocks: hubs, sessions (every glyph), the active session's items
      name: "strip-all-glyphs",
      width: 18,
      component: () => {
        const strip = new SideStrip(theme, () => 24, STRIP_INERT);
        strip.content = { hubs: HUBS, hub: "laptop", tabs: TABS, sessions: SESSION_ROWS, active: 1, naming: undefined, newSession: false, items: ITEMS, selected: "t2" };
        return strip;
      },
    },
    {
      name: "strip-empty",
      width: 18,
      component: () => {
        const strip = new SideStrip(theme, () => 12, STRIP_INERT);
        strip.content = { hubs: [{ name: "default", label: "inprocess", glyph: "" }], hub: "default", tabs: [], sessions: [{ kind: "new" }], active: -1, naming: undefined, newSession: true, items: [], selected: "session" };
        return strip;
      },
    },
  ];
}

/** Draws one exhibit: its lines on a terminal as wide as the exhibit and as tall as its lines. */
async function draw(exhibit: Exhibit): Promise<VirtualTerminal> {
  const probe = new VirtualTerminal(exhibit.width, 1);
  const tui = new TuiAltScreen(probe); // never started: the dialogs only need its render requests
  const frame = new Container();
  frame.addChild(exhibit.component(tui));
  // pi-tui's cursor markers (APC "pi:…") are for the TUI to place cursors, never written to a terminal
  const drawn = (): string[] => frame.render(exhibit.width).map((line) => line.split(CURSOR_MARKER).join("").replace(/\x1b_pi:[^\x07]*\x07/g, ""));
  // some prompts show once their tool got going (ask_user runs pi-ask-user's tool first): waited for
  await until(() => drawn().some((line) => line.trim() !== ""), `${exhibit.name}: drawn`);
  const lines = drawn();
  if (lines.length === 0) {
    throw new Error(`${exhibit.name}: draws nothing`);
  } else {
    const terminal = new VirtualTerminal(exhibit.width, lines.length);
    terminal.write(lines.join("\r\n"));
    await terminal.flushed();
    return terminal;
  }
}

export type GalleryResult = { dir: string; index: string; exhibits: string[]; changed?: string[]; web: boolean };

/**
 * The app's side: its gallery route on `harness app`'s server, one page per fixture, the exhibit's
 * element captured. Undefined when this machine has no web build or browser (the TUI side still runs).
 */
async function webGallery(): Promise<{ shoot(name: string): Promise<Buffer>; close(): Promise<void> } | undefined> {
  const staticDir = appWebDir();
  const executablePath = bundledBrowser();
  if (staticDir === undefined || executablePath === undefined) {
    return undefined;
  } else {
    const app = await startAppWindow({ staticDir, open: () => Promise.reject(new Error("the gallery connects to no node")) });
    const origin = new URL(app.url).origin;
    const { chromium } = await import("playwright-core");
    const browser = await watched(chromium.launch({ executablePath, args: ["--no-sandbox", "--font-render-hinting=none", "--force-color-profile=srgb"], env: browserEnv() }), "the gallery's browser started");
    const page = await watched(browser.newPage({ viewport: { width: 1000, height: 800 }, deviceScaleFactor: 1 }), "the gallery's page");
    page.setDefaultTimeout(0); // no deadline of the page's own: its waits are the watchdog's
    return {
      shoot: async (name) => {
        await watched(page.goto(`${origin}/gallery?fixture=${encodeURIComponent(name)}`), `the gallery's ${name}`);
        const exhibit = page.locator('[aria-label="exhibit"]');
        await watched(exhibit.waitFor(), `the gallery's ${name} drawn`);
        return await watched(exhibit.screenshot(), `the gallery's ${name} shot`);
      },
      close: async () => {
        await watched(browser.close(), "the gallery's browser closed");
        app.close();
      },
    };
  }
}

export async function runGallery(options: { filter?: string; compare?: string; dir?: string } = {}): Promise<GalleryResult> {
  initTheme("dark", false);
  const run = process.env.HARNESS_TEST_RUN ?? new Date().toISOString().replace(/[:.]/g, "-");
  const dir = options.dir ?? join(reportsRoot(), run, "gallery");
  mkdirSync(dir, { recursive: true });
  const chosen = exhibits().filter((exhibit) => options.filter === undefined || exhibit.name.includes(options.filter));
  const rows: string[] = [];
  const changed: string[] = [];
  const web = await webGallery();
  try {
  for (const exhibit of chosen) {
    const terminal = await draw(exhibit);
    const text = `${terminal.text().join("\n")}\n`;
    writeFileSync(join(dir, `${exhibit.name}.txt`), text);
    writeFileSync(join(dir, `${exhibit.name}.ansi`), terminal.ansi);
    // no browser here: text and ANSI only; any other failure of the capture is the gallery's
    const png = await screenshot(gridHtml(terminal.cells())).catch((error: unknown) => {
      if (error instanceof NoBrowserError) {
        return undefined;
      } else {
        throw error;
      }
    });
    if (png !== undefined) {
      writeFileSync(join(dir, `${exhibit.name}.png`), png);
    } else {
      // no browser: text and ANSI only
    }
    const before = options.compare !== undefined ? join(options.compare, `${exhibit.name}.txt`) : undefined;
    const differs = before !== undefined && (!existsSync(before) || readFileSync(before, "utf8") !== text);
    if (differs) {
      changed.push(exhibit.name);
    } else {
      // unchanged, or nothing to compare with
    }
    const image = png !== undefined ? `<img src="${exhibit.name}.png">` : `<pre>${text.replace(/</g, "&lt;")}</pre>`;
    const was = differs && options.compare !== undefined && existsSync(join(options.compare, `${exhibit.name}.png`)) ? `<img src="${relative(dir, join(options.compare, `${exhibit.name}.png`))}">` : "";
    let webCell = "";
    if (web !== undefined) {
      writeFileSync(join(dir, `${exhibit.name}.web.png`), await web.shoot(exhibit.name));
      webCell = `<img src="${exhibit.name}.web.png">`;
    } else {
      // no web build here: the TUI column only
    }
    rows.push(`<tr><th>${exhibit.name}${differs ? " (changed)" : ""}</th><td>${was}</td><td>${image}</td><td>${webCell}</td></tr>`);
  }
  } finally {
    await web?.close();
  }
  const index = join(dir, "index.html");
  writeFileSync(index, `<!doctype html><meta charset="utf-8"><title>harness gallery</title><style>body{background:#111;color:#ccc;font-family:monospace}td,th{vertical-align:top;padding:8px;text-align:left}</style><table><tr><th>fixture</th><th>before</th><th>TUI</th><th>web</th></tr>${rows.join("")}</table>`);
  return { dir, index, exhibits: chosen.map((exhibit) => exhibit.name), ...(options.compare !== undefined ? { changed } : {}), web: web !== undefined };
}
