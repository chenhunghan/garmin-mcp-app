import { serveStdio } from "@modelcontextprotocol/server/stdio";
import pkg from "../package.json" with { type: "json" };
import { createServer } from "./server.js";
import { localDeps } from "./local-deps.js";

// serveStdio owns the protocol-era decision: a 2026-07-28 opening
// (server/discover) gets the modern era — required for the Skills
// extension — while a 2025-era initialize is served exactly as before.
serveStdio(() => createServer(pkg.version, localDeps()));

console.error(`garmin-mcp-app v${pkg.version} running on stdio`);
