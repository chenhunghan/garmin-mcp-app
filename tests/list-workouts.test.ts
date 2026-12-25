import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { writeDemoTokens } from "../src/demo/server.ts";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";

let names: string[] = [];
/** The most Garmin sends at once, whatever it's asked for */
let most = 100;
const asked: string[] = [];
const garmin = setupServer(
  http.get("https://connectapi.garmin.com/workout-service/workouts", ({ request }) => {
    const { search, searchParams: q } = new URL(request.url);
    asked.push(search);
    const start = Number(q.get("start"));
    return HttpResponse.json(
      names
        .map((workoutName, workoutId) => ({ workoutId, workoutName }))
        .slice(start, start + Math.min(most, Number(q.get("limit")))),
    );
  }),
);
let client: Client;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "garmin-workouts-test-"));
  writeDemoTokens(dir);
  process.env.GARMIN_TOKEN_PATH = dir;
  garmin.listen({ onUnhandledRequest: "error" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", localDeps()).connect(serverTransport);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
});
beforeEach(() => {
  most = 100;
  asked.length = 0;
});
afterAll(() => {
  garmin.close();
  rmSync(dir, { recursive: true, force: true });
});

async function list(args: Record<string, unknown>) {
  const result = await client.callTool({ name: "list-workouts", arguments: args });
  return JSON.parse((result.content as { text: string }[])[0]!.text);
}
/** `count` saved workouts, "Tempo 5K" being the `nth` */
const saved = (count: number, nth: number) =>
  Array.from({ length: count }, (_, i) => (i === nth - 1 ? "Tempo 5K" : `Easy ${i}`));

describe("list-workouts by name", () => {
  it.each([
    ["the 5th of 30", 30, 5, 100],
    ["the 25th of 30", 30, 25, 100],
    ["the last of 260", 260, 260, 100],
    ["the last of 90, when Garmin sends 25 at most", 90, 90, 25],
  ])("finds %s", async (_, count, nth, atOnce) => {
    names = saved(count, nth);
    most = atOnce;
    const tempo = { workoutId: nth - 1, workoutName: "Tempo 5K" };
    expect(await list({ name: "tempo" })).toEqual([tempo]);
    // A limit is how many to give, not how many to look at
    expect(await list({ name: "tempo", limit: 1 })).toEqual([tempo]);
  });

  it("asks once when there are few", async () => {
    names = saved(12, 3);
    expect(await list({ name: "marathon" })).toEqual([]);
    expect(asked).toEqual(["?start=0&limit=100"]);
  });

  it("pages through what it found", async () => {
    names = saved(30, 1);
    expect((await list({ name: "easy" })).length).toBe(20);
    expect((await list({ name: "easy", start: 20 })).length).toBe(9);
  });

  it("says so when it stopped before the end", async () => {
    names = saved(700, 650);
    const { workouts, note } = await list({ name: "tempo" });
    expect(workouts).toEqual([]);
    expect(note).toBe("Only 500 of the saved workouts were searched.");
    expect(asked).toHaveLength(5);
  });

  it("without a name it's one page, as asked", async () => {
    names = saved(30, 25);
    expect(await list({})).toHaveLength(20);
    expect(await list({ start: 20, limit: 5 })).toHaveLength(5);
    expect(asked).toEqual(["?start=0&limit=20", "?start=20&limit=5"]);
  });
});
