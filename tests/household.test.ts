/**
 * Several people on one server, doing things at the same moment: the Worker's
 * real pages and vaults in Node, against an imitation of Garmin. What one
 * person does can run before any call to a vault that another's request makes,
 * which is where Cloudflare lets other requests in.
 */
import { constants, createPublicKey, publicEncrypt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkGrant,
  handleAuthorize,
  personOf,
  type GrantProps,
} from "../src/worker/authorize.ts";
import { remoteDeps } from "../src/worker/deps.ts";
import type { Env } from "../src/worker/env.ts";
import { handleOwner } from "../src/worker/owner.ts";
import { Vault, type VaultStorage } from "../src/worker/vault.ts";
import { FakeGarmin } from "./support/garmin.ts";

// It loads only in workerd; the pages need no more of it here
vi.mock("@cloudflare/workers-oauth-provider", () => ({
  AuthorizationError: Error,
  OAuthError: class extends Error {
    constructor(readonly code: string) {
      super(code);
    }
  },
}));

const PASSWORD = "correct horse battery staple";
const OWNER = "owner@example.com";
const PARTNER = "partner@example.com";
const ACCOUNTS: Record<string, { profileId: number; fullName: string }> = {
  [OWNER]: { profileId: 1, fullName: "Owner Runner" },
  [PARTNER]: { profileId: 2, fullName: "Partner Runner" },
  "mfa@example.com": { profileId: 2, fullName: "Partner Runner" },
};
const MOVE = "Use this Garmin account instead?";

/** Runs when Garmin is asked who just logged in */
let atGarmin: () => Promise<unknown>;

beforeEach(() => {
  atGarmin = async () => undefined;
  const garmin = new FakeGarmin();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const request = new Request(input, init);
    if (!request.url.endsWith("/socialProfile")) return garmin.answer(request);
    await atGarmin();
    return Response.json(ACCOUNTS[request.headers.get("Authorization")!.slice("Bearer acc-".length)]);
  });
});
afterEach(() => vi.unstubAllGlobals());

function mapStorage(): VaultStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(k: string) => map.get(k) as T | undefined,
    put: async (k, v) => void map.set(k, structuredClone(v)),
    delete: async (k) => map.delete(k),
    list: async <T>({ prefix }: { prefix: string }) =>
      new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
}

type Grant = { id: string; userId: string; props: GrantProps };

class Server {
  private vaults = new Map<string, { vault: Vault; stored: Map<string, unknown> }>();
  /** The assistants connected, in order */
  grants: Grant[] = [];
  /** Runs before each call to a vault */
  beforeCall: () => Promise<unknown> = async () => undefined;

  readonly env = {
    TOKEN_ENCRYPTION_KEY: "a".repeat(64),
    VAULT: {
      idFromName: (name: string) => name,
      get: (name: string) =>
        new Proxy({} as Record<string, (...args: unknown[]) => unknown>, {
          get:
            (_, method: string) =>
            async (...args: unknown[]) => {
              await this.beforeCall();
              const vault = this.vault(name) as unknown as Record<string, typeof Function.prototype>;
              return vault[method]!.apply(vault, args);
            },
        }),
    },
    OAUTH_PROVIDER: {
      parseAuthRequest: async () => ({ redirectUri: "https://claude.ai/api/mcp/auth_callback" }),
      describeConsent: async () => ({ redirectHost: "claude.ai", redirectIsLoopback: false }),
      completeAuthorization: async ({ userId, props }: Grant) => {
        this.grants.push({ id: `grant-${this.grants.length}`, userId, props });
        return { redirectTo: "https://claude.ai/api/mcp/auth_callback?code=x" };
      },
      listUserGrants: async (userId: string) => ({
        items: this.grants.filter((g) => g.userId === userId),
      }),
      revokeGrant: async (id: string) => {
        this.grants = this.grants.filter((g) => g.id !== id);
      },
    },
  } as unknown as Env;

  private kept(name: string) {
    let kept = this.vaults.get(name);
    if (!kept) {
      const storage = mapStorage();
      const secrets = { passphrase: PASSWORD, encryptionKey: this.env.TOKEN_ENCRYPTION_KEY };
      kept = { vault: new Vault(storage, secrets), stored: storage.map };
      this.vaults.set(name, kept);
    }
    return kept;
  }
  vault = (name = "owner"): Vault => this.kept(name).vault;
  /** The names of what's stored in a vault */
  stored = (name: string): string[] => [...this.kept(name).stored.keys()];

  /** An owner's (or member's) steps to connect an assistant, up to what `email` is told. */
  async connect(as: "owner" | "member", email?: string, invite = ""): Promise<Tab> {
    const tab = new Tab(this.env);
    await tab.send("GET");
    if (tab.html.includes('name="as"')) await tab.post({ as });
    await tab.post(as === "owner" ? { passphrase: PASSWORD } : { invite });
    if (email) await tab.post({ email, password: "x" });
    return tab;
  }
  async invite(): Promise<string> {
    return (await this.vault().createInvite())!.code;
  }
  /** A button in the owner's settings */
  async press(fields: Record<string, string>): Promise<Response> {
    const Cookie = `__Host-rc-owner=${await this.vault().createSession()}`;
    const settings = (init?: RequestInit) =>
      handleOwner(
        new Request("https://garmin.example/owner", { headers: { Cookie }, ...init }),
        this.env,
        "1.0.0",
        () => undefined,
      );
    const csrf = /name="csrf" value="([^"]+)"/.exec(await (await settings()).text())![1]!;
    return settings({ method: "POST", body: new URLSearchParams({ csrf, ...fields }) });
  }
  /** Whose Garmin the server says it has, and whose data it reads */
  async linked() {
    const tokens = await this.vault().loadTokens();
    return {
      account: await this.vault().getOwner(),
      reads: tokens && String(ACCOUNTS[tokens.oauth1.oauth_token.slice("tok-".length)]!.profileId),
    };
  }
}

/** A browser on the page that connects an assistant */
class Tab {
  private cookies = "";
  private tx = "";
  html = "";
  constructor(private env: Env) {}

  async send(method: string, fields?: Record<string, string>): Promise<Response> {
    const res = await handleAuthorize(
      new Request("https://garmin.example/authorize", {
        method,
        headers: { Cookie: this.cookies },
        body: fields && new URLSearchParams({ tx: this.tx, ...fields }),
      }),
      this.env,
    );
    this.cookies ||= res.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    this.html = await res.clone().text();
    this.tx = /name="tx" value="([^"]+)"/.exec(this.html)?.[1] ?? this.tx;
    return res;
  }
  post = (fields: Record<string, string>) => this.send("POST", fields);
  /** "Use this one", on the page that asks about another Garmin account */
  useThisOne = () =>
    this.post({ switch: "yes", account: /name="account" value="([^"]+)"/.exec(this.html)![1]! });
}

/**
 * Two things at once, on a new server for each moment: `during` runs before the
 * first call to a vault that `first` makes, then before the second, and so on.
 */
async function atEveryMoment(
  prepare: (server: Server) => Promise<{
    first: () => Promise<unknown>;
    during: () => Promise<unknown>;
    check: () => Promise<unknown>;
  }>,
): Promise<void> {
  for (let moment = 1; ; moment++) {
    const server = new Server();
    const { first, during, check } = await prepare(server);
    let calls = 0;
    server.beforeCall = async () => {
      if (++calls !== moment) return;
      server.beforeCall = async () => undefined;
      await during();
    };
    await first();
    server.beforeCall = async () => undefined;
    if (calls < moment) {
      expect(moment).toBeGreaterThan(3);
      return;
    }
    await check();
  }
}

describe("the owner moves the server to another Garmin account", () => {
  /** The owner is asked whether to use this account instead of the one the server has. */
  async function asked(server: Server, has: string, instead: string): Promise<Tab> {
    await server.connect("owner", has);
    // As an assistant's logout does: only then is Garmin asked for again
    await server.vault().clearTokens();
    const page = await server.connect("owner", instead);
    expect(page.html).toContain(MOVE);
    return page;
  }

  it("while its person joins: it never belongs to both", async () => {
    const both = async (server: Server) => {
      const page = await asked(server, OWNER, PARTNER);
      const invite = await server.invite();
      return {
        move: () => page.useThisOne(),
        join: () => server.connect("member", PARTNER, invite),
        check: async () => {
          const members = await server.vault().listMembers();
          expect(members.map((m) => m.garminId)).not.toContain(await server.vault().getOwner());
        },
      };
    };
    await atEveryMoment(async (server) => {
      const { move, join, check } = await both(server);
      return { first: move, during: join, check };
    });
    await atEveryMoment(async (server) => {
      const { move, join, check } = await both(server);
      return { first: join, during: move, check };
    });
  });

  it("while someone signs in with the old one: it reads the account it says", () =>
    atEveryMoment(async (server) => {
      const page = await asked(server, PARTNER, OWNER);
      await server.invite();
      let partner: Tab;
      return {
        first: async () => (partner = await server.connect("member", PARTNER)),
        during: () => page.useThisOne(),
        check: async () => {
          expect(await server.linked()).toEqual({ account: "1", reads: "1" });
          // They didn't give the password
          expect(partner.html).not.toContain(MOVE);
        },
      };
    }));

  it("says whose it is when someone joined with it before the owner answered", async () => {
    const server = new Server();
    const page = await asked(server, OWNER, PARTNER);
    await server.connect("member", PARTNER, await server.invite());
    expect((await page.useThisOne()).status).toBe(403);
    expect(page.html).toContain("That Garmin belongs to Partner Runner");
    expect(await server.vault().getOwner()).toBe("1");
  });

  it("someone whose account was given to the owner too connects as themselves", async () => {
    const server = new Server();
    await server.connect("owner", OWNER);
    await server.connect("member", PARTNER, await server.invite());
    const [partner] = await server.vault().listMembers();
    // What earlier versions could leave behind
    await server.vault()["storage"].put("owner", partner!.garminId);

    await server.connect("member", PARTNER);
    expect(server.grants.at(-1)!.props.person).toBe(partner!.id);
  });
});

describe("a logout while a login is still at Garmin", () => {
  const logOut = (server: Server, person = "owner") => async () => {
    // A login takes seconds; here it's over within one tick of the clock
    await sleep(5);
    await server.vault(person).clearTokens();
  };

  it("on the page: the login isn't kept, and the next one is", async () => {
    const server = new Server();
    await server.connect("owner", OWNER);
    await logOut(server)();
    await sleep(5);
    atGarmin = logOut(server);
    const page = await server.connect("owner", OWNER);
    expect(page.html).toContain("You logged out meanwhile");
    expect(await server.vault().loadTokens()).toBeNull();
    expect(server.grants).toHaveLength(1);

    atGarmin = async () => undefined;
    await sleep(5);
    await server.connect("owner", OWNER);
    expect(await server.linked()).toEqual({ account: "1", reads: "1" });
  });

  it("in the app, a member's login or code: it isn't kept", async () => {
    const server = new Server();
    await server.connect("owner", OWNER);
    await server.connect("member", PARTNER, await server.invite());
    const [partner] = await server.vault().listMembers();
    const vault = server.vault(`member:${partner!.id}`);
    const { auth } = await remoteDeps(server.env, "https://garmin.example", {
      person: partner!.id,
    });
    const logIn = async (email: string) => {
      const key = createPublicKey({
        key: Buffer.from(await auth.issueLoginKey(), "base64"),
        format: "der",
        type: "spki",
      });
      const padding = constants.RSA_PKCS1_OAEP_PADDING;
      const password = publicEncrypt({ key, padding, oaepHash: "sha256" }, Buffer.from("x"));
      return auth.login(email, password.toString("base64"));
    };

    atGarmin = logOut(server, `member:${partner!.id}`);
    await expect(logIn(PARTNER)).rejects.toThrow("You logged out while this login was running");
    expect(await vault.loadTokens()).toBeNull();

    expect(await logIn("mfa@example.com")).toEqual({ status: "needs_mfa" });
    await expect(auth.submitMfa("123456")).rejects.toThrow("You logged out while");
    expect(await vault.loadTokens()).toBeNull();
  });
});

describe("removing someone", () => {
  async function withPartner() {
    const server = new Server();
    await server.connect("owner", OWNER);
    await server.connect("member", PARTNER, await server.invite());
    const [partner] = await server.vault().listMembers();
    return { server, id: partner!.id };
  }

  it("deletes their login and connections, also when it stops halfway and is tried again", async () => {
    for (let moment = 1, calls = moment; calls >= moment; moment++) {
      const { server, id } = await withPartner();
      calls = 0;
      server.beforeCall = async () => {
        if (++calls === moment) throw new Error("Durable Object reset");
      };
      await server.press({ action: "remove", id }).catch(() => undefined);
      // As long as Family shows them, with the button
      if (await server.vault().getMember(id)) await server.press({ action: "remove", id });
      expect(await server.vault().listMembers()).toEqual([]);
      expect(server.stored(`member:${id}`)).toEqual(["removed"]);
      expect(server.grants.map((g) => g.userId)).toEqual(["owner"]);
    }
  });

  it("deletes a login that 0.17 left behind when their assistant asks for a new token", async () => {
    const { server, id } = await withPartner();
    const { props } = server.grants.at(-1)!;
    await checkGrant(server.env, props);
    await server.vault().removeMember(id);
    expect(server.stored(`member:${id}`)).toContain("tokens");
    await expect(checkGrant(server.env, props)).rejects.toMatchObject({ code: "invalid_grant" });
    expect(server.stored(`member:${id}`)).toEqual(["removed"]);
  });
});

describe("whose data an assistant gets", () => {
  /** What versions 0.13 to 0.17 wrote for the owner, with the password or without */
  const OLD = { person: "owner" };

  it("one connected as the owner by their Garmin alone ends when the server moves on from it", async () => {
    const server = new Server();
    await server.connect("owner", OWNER);
    await server.invite();
    await server.connect("member", OWNER);
    const [withPassword, withGarmin] = server.grants.map((g) => g.props);
    const people = async () => [
      await personOf(server.env, withPassword!),
      await personOf(server.env, withGarmin!),
      await personOf(server.env, OLD),
      // From before households
      await personOf(server.env, {}),
    ];
    expect(await people()).toEqual(["owner", "owner", "owner", "owner"]);

    const tokens = (await server.vault().loadTokens())!;
    await server.vault().moveTo({ garminId: "2", tokens });
    expect(await people()).toEqual(["owner", null, null, "owner"]);
  });

  it("nor does a request of theirs that's under way when it moves get the new account", () =>
    atEveryMoment(async (server) => {
      await server.connect("owner", PARTNER);
      await server.invite();
      await server.connect("member", PARTNER);
      const grant = server.grants[1]!.props;
      const { oauth1, oauth2 } = (await server.vault().loadTokens())!;
      const own = { oauth1: { ...oauth1, oauth_token: `tok-${OWNER}` }, oauth2 };
      let reads: string | undefined;
      return {
        // What each request does (index.ts), until it asks Garmin
        first: async () => {
          if (!(await personOf(server.env, grant))) return;
          const deps = await remoteDeps(server.env, "https://garmin.example", grant);
          const client = deps.getClient();
          await client.resume().catch(() => undefined);
          reads = client.tokens.oauth1?.oauth_token;
        },
        during: () => server.vault().moveTo({ garminId: "1", tokens: own }),
        check: async () => expect(reads).not.toBe(`tok-${OWNER}`),
      };
    }));

  it("the settings end those that don't say how they were connected", async () => {
    const server = new Server();
    await server.connect("owner", OWNER);
    expect(await personOf(server.env, OLD)).toBe("owner");
    await server.press({ action: "disconnect" });
    expect(await personOf(server.env, OLD)).toBeNull();
    expect(server.grants).toEqual([]);
  });
});
