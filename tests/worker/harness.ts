/**
 * What the Worker tests share: a fake Garmin that answers the Worker's outbound
 * requests, and the owner and the people they invite. Each test file gets its
 * own Worker: call `startWorker` in `beforeAll`. The Worker itself, and the
 * browser and chat app that connect to it: ../support/worker.ts.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import {
  Browser,
  PASSPHRASE,
  exchangeTokens,
  goesTo,
  mcpClient,
  registerClient,
  startAuthorize,
  startWorker as start,
} from "../support/worker.ts";

export * from "../support/worker.ts";

export const APP_HTML = "<!doctype html><title>stub app</title>";

// ── Fake Garmin ─────────────────────────────────────

/**
 * Garmin account per email: other@ is a second account, member@ a household
 * member, stranger@ someone without an invite; nameless@ an account without a name; mfa@ (account 1) needs a code;
 * guest1@ to guest9@ are more people to invite.
 */
const profileId = (email: string) =>
  email.startsWith("other")
    ? 2
    : email.startsWith("member")
      ? 3
      : email.startsWith("stranger")
        ? 4
        : email.startsWith("nameless")
          ? 5
          : email.startsWith("guest")
            ? 10 + Number(email[5])
            : 1;
const NAMES: Record<number, string> = {
  1: "Owner Runner",
  3: "Member Runner",
  11: "Guest One",
  12: "Guest Two",
  13: "Guest Three",
};
/** Each account's steps, so tests can tell whose data a token reads */
const STEPS: Record<number, number> = { 1: 9000, 3: 5000 };
export const garminCalls: string[] = [];
export const fake = {
  /** A profile name too large to send to the Durable Object: keeping the account then throws */
  oversizedProfileName: false,
  /** The password Garmin got last */
  ssoPassword: "",
  /** The latest release, as GitHub has it */
  latestVersion: undefined as string | undefined,
  /** GitHub answers only after this */
  github: undefined as Promise<void> | undefined,
};

/**
 * Sign-ins held at the profile request, the last Garmin call before the Worker
 * decides whose account it is: lets a test run another request in between.
 * `wrong:<email>` holds Garmin's answer to a wrong password instead.
 */
const profileHolds = new Map<
  string,
  { waiting: number; arrive: () => void; released: Promise<void> }
>();

export function holdProfile(email: string) {
  let release!: () => void;
  const hold = {
    waiting: 0,
    arrive: () => {},
    released: new Promise<void>((r) => (release = r)),
  };
  profileHolds.set(email, hold);
  return {
    /** Resolves once `count` sign-ins wait at the hold */
    waiting: (count: number) =>
      new Promise<void>((resolve) => {
        hold.arrive = () => {
          if (hold.waiting >= count) resolve();
        };
        hold.arrive();
      }),
    release: () => {
      profileHolds.delete(email);
      release();
    },
  };
}
async function heldAt(key: string): Promise<void> {
  const hold = profileHolds.get(key);
  if (!hold) return;
  hold.waiting++;
  hold.arrive();
  await hold.released;
}

const html = (body: string, status = 200) =>
  new Response(`<html><head>${body}</head></html>`, {
    status,
    headers: { "Content-Type": "text/html" },
  });
const csrf = `<input name="_csrf" value="csrf-1"/>`;
const success = (email: string) =>
  html(
    `<title>Success</title><a href="https://sso.garmin.com/sso/embed?ticket=ST-${encodeURIComponent(email)}">x</a>`,
  );

async function garmin(request: Request): Promise<Response> {
  const url = new URL(request.url);
  garminCalls.push(`${request.method} ${url.host}${url.pathname}`);
  if (url.host === "thegarth.s3.amazonaws.com") return new Response("", { status: 404 });
  if (url.host === "raw.githubusercontent.com") await fake.github;
  if (url.host === "raw.githubusercontent.com" && fake.latestVersion) {
    return Response.json({ version: fake.latestVersion });
  }
  if (url.host === "sso.garmin.com") {
    if (url.pathname === "/sso/embed") {
      const page = html("<title>GAuth Embedded</title>");
      page.headers.append("Set-Cookie", "SESSION=1; Path=/sso");
      page.headers.append("Set-Cookie", "LOCALE=en; Path=/sso");
      return page;
    }
    if (url.pathname === "/sso/signin" && request.method === "GET") {
      return html(`<title>Sign In</title>${csrf}`);
    }
    if (url.pathname === "/sso/signin") {
      if (request.headers.get("Cookie") !== "SESSION=1; LOCALE=en") {
        return html("<title>Cookies are needed</title>");
      }
      const form = new URLSearchParams(await request.text());
      const email = form.get("username")!;
      fake.ssoPassword = form.get("password")!;
      if (form.get("password") === "wrong") {
        await heldAt(`wrong:${email}`);
        return html(`<title>Sign In</title>${csrf}`);
      }
      // Garmin has had enough of us; a page that isn't Garmin's
      if (email.startsWith("busy")) return new Response("", { status: 429 });
      if (email.startsWith("broken")) return html("<title>Service Unavailable</title>");
      if (email.startsWith("mfa")) return html(`<title>Enter MFA code</title>${csrf}`);
      return success(email);
    }
    if (url.pathname === "/sso/verifyMFA/loginEnterMfaCode") {
      const form = new URLSearchParams(await request.text());
      return form.get("mfa-code") === "123456"
        ? success("mfa@example.com")
        : html(`<title>Enter MFA code</title>${csrf}`);
    }
  }
  if (url.host === "connectapi.garmin.com") {
    if (url.pathname === "/oauth-service/oauth/preauthorized") {
      const email = url.searchParams.get("ticket")!.replace(/^ST-/, "");
      return new Response(`oauth_token=tok-${email}&oauth_token_secret=secret`);
    }
    if (url.pathname === "/oauth-service/oauth/exchange/user/2.0") {
      const token = /oauth_token="([^"]+)"/.exec(request.headers.get("Authorization") ?? "")?.[1];
      const email = decodeURIComponent(token ?? "").replace(/^tok-/, "");
      return Response.json({
        access_token: `acc-${email}`,
        token_type: "Bearer",
        refresh_token: "refresh",
        expires_in: 3600,
        refresh_token_expires_in: 7200,
      });
    }
    const email = (request.headers.get("Authorization") ?? "").replace(/^Bearer acc-/, "");
    if (url.pathname === "/userprofile-service/socialProfile") {
      await heldAt(email);
      const id = profileId(email);
      const fullName = fake.oversizedProfileName ? "x".repeat(40_000_000) : (NAMES[id] ?? null);
      const displayName = id === 5 ? null : "runner";
      return Response.json({ profileId: id, displayName, fullName });
    }
    if (url.pathname.startsWith("/usersummary-service/stats/steps/daily/")) {
      const totalSteps = STEPS[profileId(email)] ?? 1;
      return Response.json([{ calendarDate: "2026-10-01", totalSteps, stepGoal: 8000 }]);
    }
    if (url.pathname === "/activitylist-service/activities/search/activities") {
      const activityName = `Run of account ${profileId(email)}`;
      return Response.json([
        { activityId: 1, activityName, startTimeLocal: "2026-10-01 08:00:00", distance: 5000 },
      ]);
    }
  }
  return new Response("not found", { status: 404 });
}

// ── The Worker and the people who use it ────────────

/** Bundles the Worker and starts it: `beforeAll(startWorker, 120_000)`. */
export async function startWorker(): Promise<void> {
  const assets = mkdtempSync(join(tmpdir(), "garmin-mcp-app-assets-"));
  writeFileSync(join(assets, "app.html"), APP_HTML);
  await start(garmin, assets);
}

export type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: { view?: string };
};

export async function stepsOf(token: string): Promise<number> {
  const client = await mcpClient(token);
  const steps = (await client.callTool({
    name: "get-steps",
    arguments: { date: "2026-10-01" },
  })) as ToolResult;
  await client.close();
  expect(steps.isError, steps.content[0]?.text).toBeFalsy();
  return JSON.parse(steps.content[0]!.text)[0].totalSteps as number;
}

export type Owner = Browser & { csrf(): string };

/** Signed in to the settings. */
export async function ownerPage(): Promise<Owner> {
  const browser = new Browser("203.0.113.50");
  const res = await browser.send("/owner", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ action: "login", passphrase: PASSPHRASE }),
  });
  expect(res.status).toBe(303);
  await browser.send("/owner");
  return Object.assign(browser, {
    csrf: () => /name="csrf" value="([^"]+)"/.exec(browser.html)![1]!,
  });
}

export async function ownerAction(browser: Owner, fields: Record<string, string>) {
  const res = await browser.send("/owner", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: browser.csrf(), ...fields }),
  });
  return res;
}

/** A household member connects a new client: member path, optional invite, Garmin. */
export async function memberConnect(email: string, invite = "", ip = "203.0.113.77") {
  const id = await registerClient();
  const { browser, verifier } = await startAuthorize(id, { ip, as: "member" });
  expect(browser.html).toContain('name="invite"');
  const step = await browser.post("/authorize", { invite });
  if (step.status !== 200) return { res: step, browser };
  const res = await browser.post("/authorize", { email, password: "pw-m" });
  if (res.status !== 200) return { res, browser };
  return { res, browser, ...(await exchangeTokens(id, goesTo(browser.html), verifier)) };
}
