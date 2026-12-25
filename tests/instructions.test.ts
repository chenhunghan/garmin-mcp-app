import { readFileSync } from "node:fs";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { describe, expect, it } from "vitest";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";

/** Words that would keep an assistant from looking by itself. */
const BAN =
  /just asked|only (?:when|if|after) (?:the|your) (?:user|person)[^.]*\bask|(?:not|never|don't)\b[^.]*\b(?:routine|scheduled task|summary|in the background)/i;

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

async function connect(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  serveStdio(() => createServer("test", localDeps()), { transport: serverTransport });
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
  return client;
}

describe("assistants are told to be proactive", () => {
  it("in the server's instructions, in few words", async () => {
    const instructions = (await connect()).getInstructions() ?? "";
    expect(instructions).toMatch(/be proactive/i);
    expect(instructions).toMatch(/only read\b.*without asking first/);
    expect(instructions).toMatch(/routine/);
    expect(instructions).not.toMatch(BAN);
    // Sent in every conversation
    expect(words(instructions)).toBeLessThanOrEqual(70);
  });

  it("in the guide for Muse, with tools that exist", async () => {
    const guide = readFileSync("docs/muse.md", "utf8");
    expect(guide).not.toMatch(BAN);
    const section = guide.split(/^## /m).find((part) => part.startsWith("Be proactive")) ?? "";
    expect(section).toMatch(/offer a\s+routine/i);
    expect(section).toMatch(/only read\b[^.]*without asking first/);
    const verify = guide.split(/^## /m).find((part) => part.startsWith("Verify")) ?? "";
    expect(verify).toMatch(/routine/);

    const { tools } = await (await connect()).listTools();
    const named = [...section.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)].map(([, name]) => name);
    expect(named).not.toEqual([]);
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(named));
  });
});
