// @themakers/proxy's client compiled for harness (nix/package.nix: from its git tag, TypeScript
// only): what the hub's gateway uses of it. Its own TypeScript is not type-checked as part of harness.
declare module "@themakers/proxy/harness.js" {
  import type { Duplex } from "node:stream";

  /** A failure of the proxy itself (its PROTOCOL.md's codes, tunnel_unavailable, protocol_error). */
  export class ProxyError extends Error {
    readonly code: string;
  }

  export class ProxyClient {
    static open(options: { url: string | URL; token?: string }): Promise<ProxyClient>;
    /** A TCP connection to host:port through the tunnel. */
    connect(host: string, port: number): Promise<Duplex>;
    close(): Promise<void>;
  }
}
