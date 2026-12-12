// The process of a Claude Code subagent's tools (app-root.ts `claude-bridge`): `<entry> mcp`.

import { claudeBridge } from "./claude-bridge.ts";

void claudeBridge(process.argv[2]);
