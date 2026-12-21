// An HTTP MCP server that asks for OAuth, for tests of the sign-in's way to the operator's browser:
// its endpoint answers 401 with its resource metadata until it is called with the token it issues,
// and it is its own authorization server (metadata, dynamic client registration, an authorize page
// that approves at once — its answer redirects the browser back with a code — and the token for it).
// A test follows the sign-in's link (`/mcp login <name>` opens it in the operator's browser) as a
// browser would, or cancels.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type OAuthMcpServer = {
  /** The MCP endpoint (`http://127.0.0.1:<port>/mcp`), for an mcp.json's `url`. */
  url: string;
  /** Whether a client called the MCP endpoint with the token the sign-in issued. */
  signedIn(): boolean;
  close(): Promise<void>;
};

const TOKEN = "oauth-test-token";

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function startOAuthMcpServer(): Promise<OAuthMcpServer> {
  let origin = "";
  let signedIn = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname;
    void (async () => {
      if (path === "/mcp" && request.headers.authorization === `Bearer ${TOKEN}`) {
        // the signed-in client: an MCP server with nothing to offer
        signedIn = true;
        const body = await bodyOf(request);
        if (request.method !== "POST") {
          response.writeHead(405).end(); // no stream of its own
        } else {
          const message = JSON.parse(body) as { id?: number | string; method: string; params?: { protocolVersion?: string } };
          if (message.id === undefined) {
            response.writeHead(202).end(); // a notification
          } else if (message.method === "initialize") {
            json(response, 200, { jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "oauth-test", version: "1.0.0" } } });
          } else if (message.method === "tools/list") {
            json(response, 200, { jsonrpc: "2.0", id: message.id, result: { tools: [] } });
          } else {
            json(response, 200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `no method ${message.method}` } });
          }
        }
      } else if (path === "/mcp") {
        // without the token: the client signs in first
        await bodyOf(request);
        response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` });
        response.end();
      } else if (path === "/authorize") {
        // approved at once: the browser goes back to the sign-in with a code
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("code", "oauth-test-code");
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        response.writeHead(302, { location: back.toString() });
        response.end();
      } else if (path === "/token" && request.method === "POST") {
        const form = new URLSearchParams(await bodyOf(request));
        if (form.get("code") === "oauth-test-code" || form.get("grant_type") === "refresh_token") {
          json(response, 200, { access_token: TOKEN, token_type: "Bearer", expires_in: 3600, refresh_token: "oauth-test-refresh" });
        } else {
          json(response, 400, { error: "invalid_grant" });
        }
      } else if (path === "/.well-known/oauth-protected-resource/mcp" || path === "/.well-known/oauth-protected-resource") {
        json(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
      } else if (path === "/.well-known/oauth-authorization-server") {
        json(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        });
      } else if (path === "/register" && request.method === "POST") {
        const metadata = JSON.parse(await bodyOf(request)) as { redirect_uris?: string[] };
        json(response, 201, { client_id: "test-client", redirect_uris: metadata.redirect_uris ?? [] });
      } else {
        json(response, 404, { error: "not_found" });
      }
    })().catch((error: unknown) => json(response, 500, { error: "server_error", error_description: String(error) }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}/mcp`,
    signedIn: () => signedIn,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error !== undefined ? reject(error) : resolve()));
      }),
  };
}
