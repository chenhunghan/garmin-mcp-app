import { afterEach, describe, expect, it, vi } from "vitest";
import { GarminApiError, GarminClient, GarminNetworkError } from "../src/index.ts";
import { fakeTokenStorage } from "./helpers/msw.ts";

async function client() {
  const c = new GarminClient({
    storage: fakeTokenStorage(),
    // Avoid the consumer-key fetch in the 401 refresh flow.
    oauthConsumer: { consumer_key: "test-key", consumer_secret: "test-secret" },
  });
  await c.resume();
  return c;
}

afterEach(() => vi.unstubAllGlobals());

describe("course endpoints", () => {
  it("importCourseGpx posts multipart form data with the GPX as `file`", async () => {
    const fetchMock = vi.fn(async () => Response.json({ courseId: null, geoPoints: [{}, {}] }));
    vi.stubGlobal("fetch", fetchMock);
    const gpx = "<gpx><trkpt lat='1' lon='2'/><trkpt lat='3' lon='4'/></gpx>";
    const result = await (await client()).importCourseGpx(gpx);
    expect(result.courseId).toBeNull();

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://connectapi.garmin.com/course-service/course/import");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    // No JSON content type: fetch sets the multipart boundary itself
    expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    const file = (init.body as FormData).get("file") as File;
    expect(file.name).toBe("course.gpx");
    expect(await file.text()).toBe(gpx);
  });

  it("createCourse, getCourses and deleteCourse hit the course endpoints as JSON", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({ ok: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    await c.createCourse({ courseName: "Loop" });
    await c.getCourses();
    await expect(c.deleteCourse(42)).resolves.toBeUndefined();

    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      "POST https://connectapi.garmin.com/course-service/course",
      "GET https://connectapi.garmin.com/web-gateway/course/owner/",
      "DELETE https://connectapi.garmin.com/course-service/course/42",
    ]);
    expect((calls[0]![1].headers as Record<string, string>)["Content-Type"]).toBe(
      "application/json",
    );
    expect(JSON.parse(calls[0]![1].body as string)).toEqual({ courseName: "Loop" });
  });

  it("retries the multipart import after a 401 token refresh", async () => {
    let importAttempts = 0;
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes("/oauth-service/oauth/exchange/")) {
        return Response.json({
          access_token: "fresh-token",
          token_type: "Bearer",
          refresh_token: "fresh-refresh",
          expires_in: 3600,
          refresh_token_expires_in: 7200,
        });
      }
      importAttempts++;
      if (importAttempts === 1) {
        return new Response("token expired", { status: 401, statusText: "Unauthorized" });
      }
      return Response.json({ courseId: null, geoPoints: [{}, {}] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const gpx = "<gpx><trkpt lat='1' lon='2'/><trkpt lat='3' lon='4'/></gpx>";
    const result = await (await client()).importCourseGpx(gpx);
    expect(result.courseId).toBeNull();
    expect(importAttempts).toBe(2);

    const importCalls = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).filter(
      ([url]) => url.endsWith("/course-service/course/import"),
    );
    expect(importCalls).toHaveLength(2);
    for (const [, init] of importCalls) {
      expect(init.body).toBeInstanceOf(FormData);
      const file = (init.body as FormData).get("file") as File;
      expect(await file.text()).toBe(gpx);
    }
    const retryHeaders = importCalls[1]![1].headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe("Bearer fresh-token");
  });
});

describe("connectapi error surfacing", () => {
  it("includes Garmin's JSON message in the API error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { message: "Course name already exists" },
          { status: 400, statusText: "Bad Request" },
        ),
      ),
    );
    const failure = await (
      await client()
    )
      .createCourse({ courseName: "Loop" })
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GarminApiError);
    expect((failure as GarminApiError).status).toBe(400);
    expect((failure as GarminApiError).detail).toBe("Course name already exists");
    expect((failure as Error).message).toContain("400 Bad Request: Course name already exists");
  });

  it("includes a JSON error field, and bounds plain-text bodies", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "nope" }, { status: 403, statusText: "Forbidden" })),
    );
    await expect((await client()).getCourses()).rejects.toThrow(/403 Forbidden: nope/);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("x".repeat(2000), { status: 500, statusText: "Internal Server Error" }),
      ),
    );
    const failure = await (await client()).getCourses().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GarminApiError);
    expect((failure as GarminApiError).detail).toHaveLength(500);
  });

  it("tells a non-JSON 200 read as before (SyntaxError, can be asked again)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>ok</html>", { status: 200 })),
    );
    const failure = await (await client()).getCourses().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(SyntaxError);
  });

  it("caches activity types until logout", async () => {
    const fetchMock = vi.fn(async () => Response.json([{ typeId: 1, typeKey: "running" }]));
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    await c.getActivityTypes();
    await c.getActivityTypes();
    expect(fetchMock).toHaveBeenCalledOnce();

    await c.logout();
    await c.resume();
    await c.getActivityTypes();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("connectapi empty bodies", () => {
  it("treats an empty chunked 200 (no content-length) as no content", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 200 })),
    );
    await expect((await client()).deleteCourse(42)).resolves.toBeUndefined();
  });

  it("treats a whitespace-only 200 as no content", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("  \n\t ", { status: 200 })),
    );
    await expect((await client()).getCourses()).resolves.toBeUndefined();
  });

  it("surfaces a response stream error as a network error, not non-JSON", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("socket reset"));
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 200 })),
    );
    const failure = await (await client()).getCourses().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GarminNetworkError);
    expect((failure as Error).message).toMatch(/socket reset/);
    expect((failure as Error).message).not.toMatch(/non-JSON/);
  });

  it("retries after a 401 with a body, once the token is refreshed", async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/oauth-service/oauth/exchange/")) {
        return Response.json({
          access_token: "new-token",
          token_type: "Bearer",
          refresh_token: "new-refresh",
          expires_in: 3600,
          refresh_token_expires_in: 7200,
        });
      }
      attempts++;
      if (attempts === 1) {
        return new Response("token expired", { status: 401, statusText: "Unauthorized" });
      }
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect((await client()).getCourses()).resolves.toEqual({ ok: true });
    expect(attempts).toBe(2);
  });

  it("bounds a huge error body in the detail it surfaces", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("x".repeat(100_000), {
            status: 500,
            statusText: "Internal Server Error",
          }),
      ),
    );
    const failure = await (await client()).getCourses().catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GarminApiError);
    expect((failure as GarminApiError).detail).toHaveLength(500);
  });
});

describe("deleteCourse guard", () => {
  it.each([0, -1, 1.5, 2 ** 53, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects %j without any request",
    async (courseId) => {
      const fetchMock = vi.fn(async () => Response.json({ ok: true }));
      vi.stubGlobal("fetch", fetchMock);
      await expect((await client()).deleteCourse(courseId)).rejects.toThrow(/Invalid courseId/);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe("activity-type cache", () => {
  const catalogue = [{ typeId: 1, typeKey: "running" }];

  it("does not cache a malformed or empty catalogue", async () => {
    const responses: unknown[] = [{}, [], catalogue];
    const fetchMock = vi.fn(async () => Response.json(responses.shift() as object));
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    await expect(c.getActivityTypes()).resolves.toEqual({});
    await expect(c.getActivityTypes()).resolves.toEqual([]);
    await expect(c.getActivityTypes()).resolves.toEqual(catalogue);
    await expect(c.getActivityTypes()).resolves.toEqual(catalogue);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns a copy, so caller mutation cannot poison the cache", async () => {
    const fetchMock = vi.fn(async () => Response.json(catalogue));
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    const first = (await c.getActivityTypes()) as unknown[];
    first.push({ typeId: 2, typeKey: "hiking" });
    first.length = 0;
    await expect(c.getActivityTypes()).resolves.toEqual(catalogue);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("dedupes concurrent callers into one fetch", async () => {
    let release!: (resp: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)));
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    const a = c.getActivityTypes();
    const b = c.getActivityTypes();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    release(Response.json(catalogue));
    await expect(a).resolves.toEqual(catalogue);
    await expect(b).resolves.toEqual(catalogue);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("clears a failed fetch so the next call retries", async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async () => {
      attempts++;
      return attempts === 1
        ? new Response("boom", { status: 500, statusText: "Internal Server Error" })
        : Response.json(catalogue);
    });
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    await expect(c.getActivityTypes()).rejects.toThrow(/500/);
    await expect(c.getActivityTypes()).resolves.toEqual(catalogue);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not repopulate the cache from a fetch in flight across logout", async () => {
    let release!: (resp: Response) => void;
    let attempts = 0;
    const fetchMock = vi.fn(() => {
      attempts++;
      return attempts === 1
        ? new Promise<Response>((resolve) => (release = resolve))
        : Promise.resolve(Response.json(catalogue));
    });
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    const inFlight = c.getActivityTypes();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await c.logout();
    release(Response.json(catalogue));
    await expect(inFlight).resolves.toEqual(catalogue);
    await c.resume();
    await expect(c.getActivityTypes()).resolves.toEqual(catalogue);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refetches after resume", async () => {
    const fetchMock = vi.fn(async () => Response.json(catalogue));
    vi.stubGlobal("fetch", fetchMock);
    const c = await client();
    await c.getActivityTypes();
    await c.resume();
    await c.getActivityTypes();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
