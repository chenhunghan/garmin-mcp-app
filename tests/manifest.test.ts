/** The .mcpb bundle's manifest.json, which Claude Desktop shows before the server ever runs. */
import { readFileSync } from "node:fs";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { expect, it } from "vitest";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";

it("lists the tools a chat can use (npx vitest run tests/manifest.test.ts -u updates it)", async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", localDeps()).connect(serverTransport);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);

  const tools = (await client.listTools()).tools
    .filter(({ _meta }) => {
      const { visibility } = (_meta?.ui ?? {}) as { visibility?: string[] };
      return !visibility || visibility.includes("model");
    })
    // The first sentence: the rest is for the model
    .map(({ name, description }) => ({
      name,
      description: description!.split(/(?<!e\.g)\.\s|\n/)[0],
    }));

  const manifest = JSON.parse(readFileSync("manifest.json", "utf-8"));
  const updated = JSON.stringify({ ...manifest, tools }, null, 2) + "\n";
  await expect(updated).toMatchFileSnapshot("../manifest.json");
});
