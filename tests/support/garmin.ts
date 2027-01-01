/**
 * An imitation of Garmin as one function from request to answer: the sign-in
 * pages, the token exchange and the recorded API answers. The stdio build and
 * the Worker are both pointed at it, so neither ever reaches the real one.
 *
 * Any email signs in with any password but "wrong". mfa@… needs the code
 * 123456 first.
 */
import { STATUS_CODES } from "node:http";
import { fixtureAnswer } from "../../packages/garmin-connect/tests/helpers/msw.ts";

const html = (body: string) =>
  new Response(`<html><head>${body}</head></html>`, { headers: { "Content-Type": "text/html" } });
const csrf = `<input name="_csrf" value="csrf-1"/>`;
const success = (email: string) =>
  html(
    `<title>Success</title><a href="https://sso.garmin.com/sso/embed?ticket=ST-${encodeURIComponent(email)}">x</a>`,
  );

export class FakeGarmin {
  /** Every request, as "GET host/path" */
  calls: string[] = [];
  /** Sign-ins made, with what was typed */
  logins: { email: string; password: string }[] = [];
  /** Accounts Garmin signed out: their tokens and their OAuth1 sign-ins don't work */
  revoked = new Set<string>();
  /** The status every request for data or a new token gets instead of its answer */
  outage?: number;
  /** How long a new token lasts, in seconds; one that ends within a minute is renewed first */
  tokenSeconds = 3600;

  answer = async (request: Request): Promise<Response> => {
    const { status, headers, body } = await this.respond(request);
    return new Response(body, { status, statusText: STATUS_CODES[status], headers });
  };

  private async respond(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.calls.push(`${request.method} ${url.host}${url.pathname}`);
    if (url.host === "sso.garmin.com") return this.signIn(request, url);
    if (url.host !== "connectapi.garmin.com") return new Response("", { status: 404 });
    const auth = request.headers.get("Authorization") ?? "";
    if (url.pathname === "/oauth-service/oauth/preauthorized") {
      const email = url.searchParams.get("ticket")!.replace(/^ST-/, "");
      return new Response(`oauth_token=tok-${email}&oauth_token_secret=secret`);
    }
    if (url.pathname === "/oauth-service/oauth/exchange/user/2.0") {
      const token = /oauth_token="([^"]+)"/.exec(auth)?.[1] ?? "";
      const email = decodeURIComponent(token).replace(/^tok-/, "");
      if (this.outage) return new Response("", { status: this.outage });
      if (this.revoked.has(email)) return new Response("", { status: 401 });
      return Response.json({
        access_token: `acc-${email}`,
        token_type: "Bearer",
        refresh_token: "refresh",
        expires_in: this.tokenSeconds,
        refresh_token_expires_in: 7200,
      });
    }
    const email = auth.replace(/^Bearer acc-/, "");
    if (!email || this.revoked.has(email)) return new Response("", { status: 401 });
    if (this.outage) return new Response("", { status: this.outage });
    const course = await this.course(request, url);
    if (course) return course;
    const track = this.syntheticTrack(request, url);
    if (track) return track;
    return fixtureAnswer(request.method, request.url);
  }

  /**
   * The course endpoints, which have no recordings: import parses (saves
   * nothing), create echoes the record back with an ID, list returns the
   * envelope, delete answers 204 — the shapes the course tools shape.
   */
  private async course(request: Request, url: URL): Promise<Response | null> {
    if (url.pathname === "/course-service/course/import" && request.method === "POST") {
      return Response.json({
        courseId: null,
        courseName: "Loop",
        distanceMeter: 5840,
        elevationGainMeter: 42,
        geoPoints: [
          { latitude: 60.1, longitude: 24.9, elevation: null, distance: 0, timestamp: null },
          { latitude: 60.2, longitude: 25, elevation: null, distance: 5840, timestamp: null },
        ],
        coursePoints: [],
        // Live import leaves these null; the save rejects them as null.
        sourceTypeId: null,
        startPoint: null,
      });
    }
    if (url.pathname === "/course-service/course" && request.method === "POST") {
      const body = (await request.json()) as Record<string, unknown>;
      // Mirror the live save's validation (400 on 2026-12-31): both fields
      // must be present and usable, not merely non-null.
      const start = body.startPoint as { latitude?: unknown; longitude?: unknown } | null;
      const missing = [
        ...(typeof body.sourceTypeId === "number" && body.sourceTypeId > 0 ? [] : ["sourceTypeId"]),
        ...(start &&
        typeof start.latitude === "number" &&
        typeof start.longitude === "number"
          ? []
          : ["startPoint"]),
      ];
      if (missing.length) {
        return Response.json(
          { errors: missing.map((k) => `'createCourse.arg3.${k}' must not be null`) },
          { status: 400 },
        );
      }
      return Response.json({ ...body, courseId: 12345 });
    }
    if (url.pathname === "/web-gateway/course/owner/" && request.method === "GET") {
      return Response.json({
        coursesForUser: [
          {
            courseId: 12345,
            courseName: "Loop",
            distanceMeter: 5840,
            // trail_running in the recorded activityTypes fixture
            activityTypePk: 4,
            createDate: "2026-12-30",
          },
        ],
      });
    }
    if (/^\/course-service\/course\/\d+$/.test(url.pathname) && request.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    return null;
  }

  /**
   * Synthetic GPS activity for get-activity-track parity: recorded chart
   * fixtures scrub all coordinates to (0, 0), so a dedicated synthetic ID
   * exercises a real 6-decimal track on both stdio and Worker without
   * interfering with the recorded activity ID.
   */
  private syntheticTrack(request: Request, url: URL): Response | null {
    if (request.method !== "GET") return null;
    if (url.pathname === "/activity-service/activity/9999990001") {
      return Response.json({
        activityId: 9999990001,
        activityName: "Synthetic Loop",
        summaryDTO: {
          startTimeLocal: "2026-10-03T08:00:00.0",
          distance: 1000.4,
          duration: 300.2,
        },
      });
    }
    if (url.pathname === "/activity-service/activity/9999990001/details") {
      return Response.json({
        activityId: 9999990001,
        metricDescriptors: [
          { metricsIndex: 0, key: "directLatitude", unit: { key: "dd" } },
          { metricsIndex: 1, key: "directLongitude", unit: { key: "dd" } },
          { metricsIndex: 2, key: "sumDistance", unit: { key: "meter" } },
          { metricsIndex: 3, key: "sumElapsedDuration", unit: { key: "second" } },
        ],
        activityDetailMetrics: Array.from({ length: 20 }, (_, i) => ({
          metrics: [
            60.186512 + i * 0.000123,
            24.977123 + i * 0.000234,
            (i / 19) * 1000.4,
            (i / 19) * 300.2,
          ],
        })),
        geoPolylineDTO: null,
      });
    }
    return null;
  }

  private async signIn(request: Request, url: URL): Promise<Response> {
    if (url.pathname === "/sso/embed") return html("<title>GAuth Embedded</title>");
    if (request.method === "GET") return html(`<title>Sign In</title>${csrf}`);
    const form = new URLSearchParams(await request.text());
    if (url.pathname === "/sso/verifyMFA/loginEnterMfaCode") {
      return form.get("mfa-code") === "123456"
        ? success("mfa@example.com")
        : html(`<title>Enter MFA code</title>${csrf}`);
    }
    const [email, password] = [form.get("username")!, form.get("password")!];
    this.logins.push({ email, password });
    if (password === "wrong") return html(`<title>Sign In</title>${csrf}`);
    if (email.startsWith("mfa@")) return html(`<title>Enter MFA code</title>${csrf}`);
    this.revoked.delete(email);
    return success(email);
  }
}
