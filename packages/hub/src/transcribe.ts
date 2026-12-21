// Speech to text for the app's voice input: OpenAI's transcription (gpt-4o-transcribe) with the
// hub user's OpenAI login from ~/.harness/auth.json (an OpenAI Codex subscription or an OpenAI
// API key). HARNESS_TRANSCRIBE_URL and HARNESS_TRANSCRIBE_MODEL point it elsewhere (tests). It is
// traffic to a model provider: it goes through the hub's gateway, as the agents' does
// (provider-proxy.ts) — the providers' proxy, else the system's, else straight.

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { FormData, fetch as gatedFetch, ProxyAgent } from "undici";
import { isLoopback } from "#protocol/system-proxy.ts";
import { HarnessError } from "#protocol/errors.ts";
import { layoutOf } from "#protocol/layout.ts";

const EXTENSIONS: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-m4a": "m4a" };

async function openaiToken(dataDir: string): Promise<string> {
  const runtime = await ModelRuntime.create({ authPath: join(layoutOf(dataDir).agent, "auth.json"), refreshOnCreate: false });
  for (const provider of ["openai-codex", "openai"]) {
    const auth = await runtime.getAuth(provider).catch(() => undefined);
    if (auth?.auth.apiKey !== undefined) {
      return auth.auth.apiKey;
    } else {
      // not this one
    }
  }
  throw new HarnessError("not_found", "voice input needs an OpenAI login on this node: /login → OpenAI");
}

/** `gate`: the hub's gateway (provider-proxy.ts `address`); loopback goes straight, as for the agents. */
export async function transcribe(dataDir: string, audio: Buffer, mime: string, gate: string): Promise<string> {
  const token = await openaiToken(dataDir);
  const type = mime.split(";")[0] ?? mime;
  const url = process.env.HARNESS_TRANSCRIBE_URL ?? "https://api.openai.com/v1/audio/transcriptions";
  const form = new FormData();
  form.set("model", process.env.HARNESS_TRANSCRIBE_MODEL ?? "gpt-4o-transcribe");
  form.set("file", new Blob([new Uint8Array(audio)], { type }), `voice.${EXTENSIONS[type] ?? "webm"}`);
  const through = isLoopback(new URL(url).hostname) ? undefined : new ProxyAgent({ uri: gate, proxyTunnel: true });
  try {
    const response = await gatedFetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
      ...(through !== undefined ? { dispatcher: through } : {}),
    });
    if (!response.ok) {
      throw new HarnessError("agent_failed", `transcription failed: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    } else {
      const { text } = (await response.json()) as { text?: string };
      return (text ?? "").trim();
    }
  } finally {
    await through?.close();
  }
}
