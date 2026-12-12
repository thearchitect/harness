// The process of an MCP server another machine lends (app-root.ts `mcp-bridge`): `<entry> <machine> <server>`.

import { mcpBridge } from "./mcp-bridge.ts";

mcpBridge(process.argv[2], process.argv[3]);
