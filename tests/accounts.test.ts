/**
 * One process can serve several Garmin accounts: the Worker a household, the
 * stdio build whoever signs in next. What one account's call left in memory
 * must never answer another's.
 */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { GarminClient } from "garmin-connect";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeTokenStorage } from "../packages/garmin-connect/tests/helpers/msw.ts";
import type { ServerDeps } from "../src/deps.ts";
import { createServer } from "../src/server.ts";

/** Garmin's answers name the account whose access token asked. */
const garmin = setupServer(
  http.all("https://connectapi.garmin.com/*", ({ request }) => {
    const id = request.headers.get("Authorization") === "Bearer access-1" ? 1 : 2;
    const { pathname } = new URL(request.url);
    if (pathname.endsWith("/activities/search/activities")) {
      return HttpResponse.json([
        {
          activityId: id,
          activityName: `Run of account ${id}`,
          activityType: { typeKey: "running" },
          startTimeLocal: "2026-10-01 08:00:00",
          distance: 5000,
          duration: 1800,
        },
      ]);
    }
    if (pathname === `/activity-service/activity/${id}`) {
      return HttpResponse.json({ activityId: id, activityName: `Run of account ${id}` });
    }
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => garmin.listen({ onUnhandledRequest: "error" }));
afterAll(() => garmin.close());

/** An MCP client whose server is signed in to Garmin account `id`. */
async function account(id: number): Promise<Client> {
  const saved = (await fakeTokenStorage().load())!;
  const client = new GarminClient({
    storage: {
      ...fakeTokenStorage(),
      load: async () => ({
        oauth1: { ...saved.oauth1, oauth_token: `token-${id}` },
        oauth2: { ...saved.oauth2, access_token: `access-${id}` },
      }),
    },
  });
  const deps = { getClient: () => client } as Partial<ServerDeps> as ServerDeps;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", deps).connect(serverTransport);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientTransport);
  return mcp;
}

describe("two accounts in one process", () => {
  it.each([
    ["get-daily-briefing", { date: "2026-10-01" }],
    ["show-run-replay", {}],
  ])("%s answers each with its own data", async (name, args) => {
    for (const id of [1, 2]) {
      const mcp = await account(id);
      const result = (await mcp.callTool({ name, arguments: args })) as {
        content: { text: string }[];
      };
      expect(result.content[0]!.text).toContain(`Run of account ${id}`);
    }
  });
});
