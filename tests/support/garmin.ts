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
    return fixtureAnswer(request.method, request.url);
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
