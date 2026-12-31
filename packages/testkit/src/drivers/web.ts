// The app's web build as a test client: `harness app`'s server on the stand's hub, the bundle's
// browser driven by Playwright. Verdicts read what a user's assistive technology reads — roles and
// accessible names (ARIA) — and the screen state the page publishes; screenshots are for looking.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import type { Transport } from "#protocol/hub.ts";
import { startAppWindow, type AppWindow } from "#hub/app-window.ts";
import { appWebDir } from "#hub/endpoints/static.ts";
import { bundledBrowser } from "../capture/rasterize.ts";
import { until } from "../wait.ts";
import { watched, watchdog } from "../watchdog.ts";

/**
 * `withhold`: an operation of the hub whose answers never reach the page (its WebSocket routed through
 * Playwright): what waits for them stays waiting, as behind a link that holds them.
 */
export type WebDriverOptions = { width?: number; height?: number; withhold?: string };

/** A record of the protocol (one JSON object a message), or undefined for anything else. */
function record(message: string | Buffer): { k?: unknown; id?: unknown; op?: unknown } | undefined {
  try {
    const parsed: unknown = JSON.parse(String(message));
    return typeof parsed === "object" && parsed !== null ? (parsed as { k?: unknown; id?: unknown; op?: unknown }) : undefined;
  } catch {
    return undefined; // not a record: passed on as it is
  }
}

/**
 * The page's microphone, made in the page (an init script): `getUserMedia` gives a track of its own
 * generator, fed a 440 Hz tone, 10 ms on each tick of the device's own clock (it decides nothing of a
 * test), until the track ends. Not Chrome's fake capture: on macOS that still opens a CoreAudio stream,
 * which hangs when the host's audio server does not answer. No permission prompt: voice input runs
 * unattended, the app's recording code as it is.
 */
function fakeMicrophone(): void {
  type Writer = { write(frame: unknown): Promise<void> };
  type Generator = MediaStreamTrack & { writable: { getWriter(): Writer } };
  const scope = globalThis as unknown as {
    MediaStreamTrackGenerator: new (init: { kind: "audio" }) => Generator;
    AudioData: new (init: { format: "f32-planar"; sampleRate: number; numberOfFrames: number; numberOfChannels: number; timestamp: number; data: Float32Array }) => unknown;
  };
  navigator.mediaDevices.getUserMedia = async () => {
    const generator = new scope.MediaStreamTrackGenerator({ kind: "audio" });
    const writer = generator.writable.getWriter();
    const rate = 48_000;
    const frames = 480;
    let written = 0;
    const clock = setInterval(() => {
      const data = new Float32Array(frames).map((_, index) => 0.1 * Math.sin((2 * Math.PI * 440 * (written + index)) / rate));
      void writer.write(new scope.AudioData({ format: "f32-planar", sampleRate: rate, numberOfFrames: frames, numberOfChannels: 1, timestamp: (written / rate) * 1_000_000, data }));
      written += frames;
    }, 10);
    generator.addEventListener("ended", () => clearInterval(clock));
    const stop = generator.stop.bind(generator);
    generator.stop = () => {
      clearInterval(clock); // a track stopped by the page ends no event: its clock stops here
      stop();
    };
    return new MediaStream([generator]);
  };
}

/** The page's connections to its hub joined through here, the answers to `op` withheld. */
async function withhold(page: Page, op: string): Promise<void> {
  await page.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    const held = new Set<string>();
    socket.onMessage((message) => {
      const frame = record(message);
      if (frame?.k === "req" && frame.op === op) {
        held.add(String(frame.id));
      } else {
        // another request, or another record
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const frame = record(message);
      if (frame?.k === "res" && held.has(String(frame.id))) {
        // withheld: the page waits for it
      } else {
        socket.send(message);
      }
    });
  });
}

/** What the page publishes of its workbench (App.tsx, `window.__harnessScreen`). */
export type WebScreen = {
  tabs: { title: string; glyph: string; node: string }[];
  /** The strip's rows of the hub's sessions (Screen.sessions): a tab by its title, a separator (its name, if any), `+ new`. */
  sessions: ({ kind: "tab"; title: string } | { kind: "separator"; name?: string } | { kind: "new" })[];
  /** The separator whose name is being typed (Screen.naming), by its id. */
  naming: string | undefined;
  active: number;
  items: { label: string; glyph: string; kind: string }[];
  editor: string;
  /** Who has the keyboard (Screen.input): the field, a dialog, a list, the choice of a new session's folder. */
  input: string;
  overlays: string[];
  status: string[];
  /** Whether the chat's completion has every answer it asked for (Workbench.completionsAnswered). */
  completionsAnswered: boolean;
  /** Whether the shown session's transcript has all its entries. */
  transcriptComplete: boolean;
  /** The message the model writes now (its content as JSON); undefined when none streams. */
  streaming: string | undefined;
  /** Whether the shown session's agent runs. */
  working: boolean;
};

export class WebDriver {
  readonly page: Page;
  private readonly browser: Browser;
  /** The web server this driver started (a stand's); undefined when a hub serves the app (the product). */
  private readonly app: AppWindow | undefined;
  /** Its part in the watchdog: the page's traffic and messages; a hang closes it, so the page's own waits fail. */
  private readonly letGo: () => void;
  /** What the page showed last, for a hang's report. */
  private lastSeen = "";

  private constructor(browser: Browser, page: Page, app: AppWindow | undefined) {
    this.browser = browser;
    this.page = page;
    this.app = app;
    // its text for the report; its progress is its hub's logs (its traffic is none: the page reads
    // ahead and sends its log on a clock); a hang closes it, so its own waits fail
    this.letGo = watchdog.watch({
      name: "a web page",
      progress: () => 0,
      describe: () => `${page.url()}\n${this.lastSeen}`,
      onHang: () => void page.close(),
    });
  }

  /** Whether this machine can run it: the app's web build and the bundle's browser. */
  static available(): string | undefined {
    return appWebDir() === undefined ? "no web build of the app (HARNESS_APP_WEB: nix/check.sh builds it for tests/scenarios, tests/smoke and the gallery)" : bundledBrowser() === undefined ? "no bundle browser (HARNESS_MANIFEST)" : undefined;
  }

  /** The app on a web server of its own over a stand's hub. */
  static async start(open: () => Promise<Transport>, options: WebDriverOptions = {}): Promise<WebDriver> {
    const staticDir = appWebDir();
    if (staticDir === undefined) {
      throw new Error(`the web driver needs ${WebDriver.available()}`);
    } else {
      const app = await startAppWindow({ staticDir, open });
      try {
        return await WebDriver.launch(app.url, app, options);
      } catch (error) {
        app.close(); // the page did not come: its server goes, or it keeps the test process alive
        throw error;
      }
    }
  }

  /** The app a hub serves, at `url` (a pairing link: the page pairs, gets its cookie and connects). */
  static open(url: string, options: WebDriverOptions = {}): Promise<WebDriver> {
    return WebDriver.launch(url, undefined, options);
  }

  private static async launch(url: string, app: AppWindow | undefined, options: WebDriverOptions): Promise<WebDriver> {
    const executablePath = bundledBrowser();
    if (executablePath === undefined) {
      throw new Error(`the web driver needs ${WebDriver.available()}`);
    } else {
      const { chromium } = await import("playwright-core");
      const browser = await chromium.launch({
        executablePath,
        args: ["--no-sandbox", "--font-render-hinting=none", "--force-color-profile=srgb", "--disable-lcd-text"],
        // the page's own fonts, drawn the same on every machine: no system fonts, one way of rasterizing
        env: { ...process.env, FONTCONFIG_FILE: plainFontconfig() },
      });
      let driver: WebDriver | undefined;
      try {
        const page = await browser.newPage({ viewport: { width: options.width ?? 1400, height: options.height ?? 900 }, deviceScaleFactor: 1 });
        // no deadline of the page's own: a hang is the watchdog's (it closes the page)
        page.setDefaultTimeout(0);
        await page.addInitScript(fakeMicrophone);
        if (options.withhold !== undefined) {
          await withhold(page, options.withhold);
        } else {
          // the page's connections as they are
        }
        driver = new WebDriver(browser, page, app);
        await watched(page.goto(url), `the app at ${url}`);
        await driver.see(page.getByRole("tablist", { name: "sessions" }));
        return driver;
      } catch (error) {
        driver?.stop();
        await browser.close(); // the page did not come: the browser goes, or it keeps the test process alive
        throw error;
      }
    }
  }

  screen(): Promise<WebScreen> {
    return this.page.evaluate(() => (window as unknown as { __harnessScreen: () => WebScreen }).__harnessScreen());
  }

  /** Resolves when the page's published screen matches. */
  async waitForScreen(predicate: (screen: WebScreen) => boolean): Promise<WebScreen> {
    let screen: WebScreen | undefined;
    await until(async () => {
      screen = await this.screen();
      this.lastSeen = JSON.stringify(screen, null, 2);
      return predicate(screen);
    }, "the web screen to match");
    return screen as WebScreen;
  }

  /** Resolves when `locator` is visible (or, `state`, attached, hidden, detached): a registered wait. */
  async see(locator: Locator, state: "visible" | "attached" | "hidden" | "detached" = "visible"): Promise<void> {
    await watched(locator.waitFor({ state }), `the page: ${String(locator)} ${state}`);
  }

  async type(text: string): Promise<void> {
    await this.page.getByRole("textbox", { name: "Message" }).fill(text);
  }

  async submit(): Promise<void> {
    await this.page.getByRole("textbox", { name: "Message" }).press("Control+Enter");
  }

  /**
   * A key by pi-tui's name (`ctrl+n`, `alt+/`, `escape`, `pageDown`), as a browser reports a US
   * keyboard's: the key's place (`KeyN`, `Slash`) and the character it types there.
   */
  async key(id: string): Promise<void> {
    const parts = id.endsWith("++") ? [...id.slice(0, -2).split("+"), "+"] : id.split("+");
    const name = parts.at(-1) ?? "";
    const named: Record<string, string> = {
      escape: "Escape",
      enter: "Enter",
      tab: "Tab",
      backspace: "Backspace",
      delete: "Delete",
      up: "ArrowUp",
      down: "ArrowDown",
      left: "ArrowLeft",
      right: "ArrowRight",
      home: "Home",
      end: "End",
      pageUp: "PageUp",
      pageDown: "PageDown",
      space: "Space",
      "/": "Slash",
      "\\": "Backslash",
    };
    const key = named[name] ?? (/^[a-z]$/.test(name) ? `Key${name.toUpperCase()}` : /^[0-9]$/.test(name) ? `Digit${name}` : name);
    const modifiers = [parts.includes("ctrl") ? "Control" : undefined, parts.includes("alt") ? "Alt" : undefined, parts.includes("shift") ? "Shift" : undefined].filter((part) => part !== undefined);
    await this.page.keyboard.press([...modifiers, key].join("+"));
  }

  /** Text typed where the keyboard is (the message, a dialog's field, the folder list). */
  async keys(text: string): Promise<void> {
    await this.page.keyboard.type(text);
  }

  /** The page's visible text. */
  text(): Promise<string> {
    return this.page.locator("body").innerText();
  }

  /** Resolves when the page's text matches. */
  async waitForText(predicate: (text: string) => boolean): Promise<string> {
    let text = "";
    await until(async () => {
      text = await this.text();
      this.lastSeen = text;
      return predicate(text);
    }, "the web page's text to match");
    return text;
  }

  aria(): Promise<string> {
    return this.page.locator("body").ariaSnapshot();
  }

  /** screen.png and aria.yml into `dir`. */
  async capture(dir: string, name = "screen"): Promise<string[]> {
    const png = join(dir, `${name}.png`);
    const aria = join(dir, `${name}.aria.yml`);
    await this.page.screenshot({ path: png });
    writeFileSync(aria, await this.aria());
    return [png, aria];
  }

  stop(): void {
    this.letGo();
    void this.browser.close();
    this.app?.close();
  }
}

let fontconfig: string | undefined;

/** A fontconfig without the machine's fonts and with one way of rasterizing (grayscale, unhinted). */
function plainFontconfig(): string {
  if (fontconfig === undefined) {
    const dir = mkdtempSync(join(tmpdir(), "fc-"));
    fontconfig = join(dir, "fonts.conf");
    writeFileSync(
      fontconfig,
      `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <cachedir>${dir}/cache</cachedir>
  <match target="font">
    <edit name="antialias" mode="assign"><bool>true</bool></edit>
    <edit name="hinting" mode="assign"><bool>false</bool></edit>
    <edit name="rgba" mode="assign"><const>none</const></edit>
    <edit name="lcdfilter" mode="assign"><const>lcdnone</const></edit>
  </match>
</fontconfig>
`,
    );
  } else {
    // written once per process
  }
  return fontconfig;
}
