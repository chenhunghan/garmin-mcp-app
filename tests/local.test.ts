/** The stdio build's own parts: saved tokens and signing in, in a temporary folder. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { garminMockServer } from "../packages/garmin-connect/tests/helpers/msw.ts";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";

const dir = mkdtempSync(join(tmpdir(), "garmin-local-"));
process.env.GARMIN_TOKEN_PATH = dir;
const garmin = garminMockServer();
let client: Client;

beforeAll(async () => {
  garmin.listen({ onUnhandledRequest: "error" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", localDeps()).connect(serverTransport);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
});
afterAll(() => garmin.close());

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const { content, isError } = result as { content: { text: string }[]; isError?: boolean };
  return { text: content[0]!.text, isError: isError === true };
}

describe("a saved sign-in that can't be read", () => {
  beforeEach(() => writeFileSync(join(dir, "oauth1_token.json"), "{"));
  afterAll(() => rmSync(join(dir, "oauth1_token.json")));

  // One tool of each kind: with a view, data only, workouts
  it.each([
    ["get-steps", { date: "2026-10-01" }],
    ["get-devices", {}],
    ["list-workouts", {}],
  ])("%s says so instead of asking for a sign-in", async (name, args) => {
    const { text, isError } = await call(name, args);
    expect(isError).toBe(true);
    expect(text).toContain("oauth1_token.json is damaged");
    expect(text).not.toMatch(/not.?(signed|authenticated)/i);
  });

  it("garmin-check-auth gives the reason, and the app still shows its form", async () => {
    const answer = JSON.parse((await call("garmin-check-auth")).text);
    expect(answer).toEqual({
      authenticated: false,
      error: expect.stringContaining("is damaged"),
    });
  });
});
