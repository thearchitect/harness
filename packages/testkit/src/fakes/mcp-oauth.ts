// An HTTP MCP server that asks for OAuth, for tests of the sign-in's way to the operator's browser:
// its endpoint answers 401 with its resource metadata, and it is its own authorization server
// (metadata, dynamic client registration). Nothing signs in: the sign-in's link is what a test
// follows (`/mcp login <name>` opens it in the operator's browser), then cancels.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type OAuthMcpServer = {
  /** The MCP endpoint (`http://127.0.0.1:<port>/mcp`), for an mcp.json's `url`. */
  url: string;
  close(): Promise<void>;
};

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
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    void (async () => {
      if (path === "/mcp") {
        // every request of the MCP endpoint needs a token nobody has
        await bodyOf(request);
        response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` });
        response.end();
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
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error !== undefined ? reject(error) : resolve()));
      }),
  };
}
