// A sign-in's way back: a link that sends the browser, when it is done, to a listener on the
// loopback of the machine that runs the sign-in (`redirect_uri=http://127.0.0.1:<port>/…`). When
// that machine is another than the browser's, a window passes the browser's request on to it
// (callback_relay): the listener there gets it as it would from the browser.

/** Where a sign-in link sends the browser back to, when that is a loopback port. */
export type LoopbackCallback = { host: "127.0.0.1" | "localhost"; port: number; path: string };

/** The loopback callback a link names in its `redirect_uri`, if it names one. */
export function loopbackCallback(url: string): LoopbackCallback | undefined {
  try {
    const redirect = new URL(url).searchParams.get("redirect_uri");
    const target = redirect !== null ? new URL(redirect) : undefined;
    if (target !== undefined && target.protocol === "http:" && (target.hostname === "127.0.0.1" || target.hostname === "localhost") && target.port !== "") {
      return { host: target.hostname, port: Number(target.port), path: target.pathname };
    } else {
      return undefined;
    }
  } catch {
    return undefined; // not a URL: no way back to follow
  }
}

/** What a loopback listener answered a relayed request: its status, the headers a browser follows, the body as base64. */
export type CallbackResponse = { status: number; headers: { "content-type"?: string; location?: string }; body: string };

/** The largest body a relayed answer carries (a sign-in's page is small). */
export const CALLBACK_BODY_LIMIT = 1024 * 1024;
