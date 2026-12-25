/**
 * Signing in to Garmin where the app's form can't be shown: a small page of
 * this process on 127.0.0.1, behind a one-time address that the tools answer
 * with, like the self-hosted server's /signin. The password goes from the
 * browser to this process and on to Garmin. Nothing is logged. The page is
 * only there while someone may sign in: until they did, or for 10 minutes
 * after a tool last gave the address.
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { GarminClient, MfaState } from "garmin-connect";
import {
  NEW_LINK,
  SIGN_IN_LIMITS,
  codeStep,
  formTo,
  garminError,
  garminStep,
  linkUsedPage,
  loggedInPage,
  stepPage,
  stopPage,
  tooManyLoginsPage,
  type Shown,
} from "./signin-forms.js";

const PATH = "/signin";
/** Nothing locks it away here, as a server does: the files are only this user's */
const KEPT = "is saved on this computer, where other programs you run could read it";
const OPEN_AGAIN = "Open the link in your chat again.";
/** An email, a password and a code are far smaller */
const MAX_BODY = 16 * 1024;

interface Link {
  token: string;
  expiresAt: number;
  /** Garmin logins made with it */
  logins: number;
  /** Garmin asked for a code; `id` ties the form to this login */
  mfa?: { id: string; state: MfaState };
  done?: boolean;
}

export class SignInPage {
  private server: Promise<{ http: Server; origin: string }> | undefined;
  private current: Link | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** When Garmin logins were made, whichever link they came from */
  private logins: number[] = [];
  /** One form at a time: a double click is one login, and each counts before the next */
  private queue: Promise<unknown> = Promise.resolve();
  private newClient: () => GarminClient | Promise<GarminClient>;
  private validMs: number;

  /** `newClient`: a client that saves the sign-in where the tools read it. */
  constructor(
    newClient: () => GarminClient | Promise<GarminClient>,
    validMs: number = SIGN_IN_LIMITS.signInMs,
  ) {
    this.newClient = newClient;
    this.validMs = validMs;
  }

  /** The address to sign in at, valid from now; opens the page if it isn't there. */
  async link(): Promise<string> {
    const server = (this.server ??= this.listen());
    const { origin } = await server.catch((err: unknown) => {
      this.server = undefined;
      throw err;
    });
    // Someone just signed in and the page closed
    if (this.server !== server) return this.link();
    const link = this.current;
    if (
      !link ||
      link.done ||
      link.expiresAt <= Date.now() ||
      link.logins >= SIGN_IN_LIMITS.maxAttempts
    ) {
      this.current = { token: randomBytes(16).toString("base64url"), expiresAt: 0, logins: 0 };
    }
    this.current!.expiresAt = Date.now() + this.validMs;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close(), this.validMs).unref();
    return `${origin}${PATH}?t=${this.current!.token}`;
  }

  /** Stops listening; a request being answered still gets its answer. */
  close(): void {
    clearTimeout(this.timer);
    this.server?.then(({ http }) => http.close()).catch(() => undefined);
    this.server = undefined;
  }

  private async listen(): Promise<{ http: Server; origin: string }> {
    const http = createServer();
    // Neither the page nor a browser's connection keeps the process running
    // once the assistant that started it is gone
    http.unref().on("connection", (socket) => socket.unref());
    await new Promise<void>((resolve, reject) => {
      http.on("error", reject).listen(0, "127.0.0.1", resolve);
    });
    const host = `127.0.0.1:${(http.address() as AddressInfo).port}`;
    http.on("request", async (req, res) => {
      const answer = await this.answer(req, host).catch(() =>
        stopPage("Something went wrong", OPEN_AGAIN, 500),
      );
      const headers = Object.fromEntries(answer.headers);
      // Browsers hide the Origin of a form from a page that sends no referrer at all
      headers["referrer-policy"] = "same-origin";
      headers["connection"] = "close";
      res.writeHead(answer.status, headers).end(await answer.text());
    });
    return { http, origin: `http://${host}` };
  }

  private async answer(req: IncomingMessage, host: string): Promise<Response> {
    const { method, headers } = req;
    const posted = method === "POST";
    // Everything is compared with this server's own address, as text, and
    // nothing is resolved: "//evil.example/signin" would become another site's.
    // Another Host is a website that points its own name here; browsers send
    // the Origin with every form
    if (
      headers.host !== host ||
      (headers.origin ?? (posted ? "" : `http://${host}`)) !== `http://${host}`
    ) {
      return stopPage("This isn't the page's own address", OPEN_AGAIN, 403);
    }
    const [path, query] = (req.url ?? "").split("?", 2);
    if (path !== PATH) return noSuchPage(404);
    if (posted) {
      const form = await readForm(req);
      if (!form) return stopPage("That was too long", OPEN_AGAIN, 413);
      const turn = this.queue.then(() => this.submit(form));
      this.queue = turn.catch(() => undefined);
      return turn;
    }
    if (method !== "GET") return noSuchPage(405);
    // Opening the link doesn't use it up (previews, reloads): signing in does
    const link = this.find(new URLSearchParams(query).get("t"));
    return link && !link.done ? this.form(link) : linkUsedPage();
  }

  private find(token: string | null): Link | null {
    const link = this.current;
    const [given, expected] = [Buffer.from(token ?? ""), Buffer.from(link?.token ?? "")];
    if (!link || given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return link.expiresAt > Date.now() ? link : null;
  }

  private form(link: Link, shown: Shown = {}, mfa?: Link["mfa"]): Response {
    const form = formTo(PATH, { t: link.token, ...(mfa && { mfa: mfa.id }) });
    return stepPage(mfa ? codeStep(form, shown) : garminStep(form, shown, { kept: KEPT }), shown);
  }

  private async submit(form: URLSearchParams): Promise<Response> {
    const link = this.find(form.get("t"));
    if (!link) return linkUsedPage();
    // The same form sent twice: it did sign in
    if (link.done) return loggedInPage();
    const field = (name: string) => form.get(name)?.trim() ?? "";
    const mfa = form.has("mfa") ? link.mfa : undefined;
    // A code for a login that another tab replaced
    if (form.has("mfa") && mfa?.id !== form.get("mfa")) return this.form(link);
    const needed = mfa ? ["code"] : ["email", "password"];
    const typed = mfa ? undefined : field("email");
    if (needed.some((name) => !field(name))) return this.form(link, { typed }, mfa);

    const refused = this.reserveLogin(link);
    if (refused) return tooManyLoginsPage(refused, NEW_LINK);
    try {
      const client = await this.newClient();
      if (mfa) {
        await client.submitMfa(field("code"), mfa.state);
      } else {
        const result = await client.login(field("email"), form.get("password")!);
        if (result.status === "needs_mfa") {
          link.mfa = { id: randomUUID(), state: result.mfaState };
          return this.form(link, {}, link.mfa);
        }
      }
    } catch (err) {
      return this.form(link, { ...garminError(err, mfa !== undefined), typed }, mfa);
    }
    link.done = true;
    this.close();
    return loggedInPage();
  }

  /** Counts a Garmin login before it's made, so that no guess is free. */
  private reserveLogin(link: Link): Parameters<typeof tooManyLoginsPage>[0] | null {
    const { maxAttempts, maxLoginsPerWindow, loginWindowMs } = SIGN_IN_LIMITS;
    const now = Date.now();
    if (link.logins >= maxAttempts) {
      return { scope: "signin", retryAfterMs: link.expiresAt - now };
    }
    this.logins = this.logins.filter((at) => at > now - loginWindowMs);
    if (this.logins.length >= maxLoginsPerWindow) {
      return { scope: "server", retryAfterMs: this.logins[0]! + loginWindowMs - now };
    }
    link.logins++;
    this.logins.push(now);
    return null;
  }
}

const noSuchPage = (status: number) => stopPage("There's no such page", OPEN_AGAIN, status);

/** Null when it's too large. */
async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf-8"));
}
