/**
 * Garmin sign-in for the self-hosted server: signs in with tokens held in
 * memory and reads which Garmin account it is. Only then does the caller pick
 * the vault (the owner's, a member's) and `keep()` the tokens there, which
 * checks the account is that vault's. The password is used for the one login
 * request and never stored or logged.
 */
import { GarminClient, type MfaState } from "garmin-connect";
import { SIGNED_OUT_MEANWHILE } from "../signin-forms.js";
import { memoryTokenStorage, type Tokens } from "./vault.js";

export interface SignInVault {
  keepAccount(signedIn: SignedIn): Promise<"kept" | "other" | "removed" | "signed-out">;
}

/** A Garmin account that just signed in, not kept anywhere yet. */
export interface SignedIn {
  garminId: string;
  /** From the Garmin profile, for the owner page */
  name?: string;
  tokens: Tokens;
  /** When the login or the code was sent */
  startedAt: number;
}

export class WrongAccountError extends Error {
  /** The account that signed in and its tokens: the owner may switch to it (authorize page) */
  constructor(
    readonly garminId: string,
    readonly tokens: Tokens,
  ) {
    super("This garmin-mcp-app is linked to another Garmin account. Sign in with that account.");
    this.name = "WrongAccountError";
  }
}

/** The household member this sign-in is for was removed meanwhile. */
export class MemberRemovedError extends Error {
  constructor() {
    super(
      "You were removed from this garmin-mcp-app. Ask the person who runs it for a new invite.",
    );
    this.name = "MemberRemovedError";
  }
}

/** Someone logged out while this sign-in was at Garmin. */
export class SignedOutError extends Error {
  constructor() {
    super(SIGNED_OUT_MEANWHILE);
    this.name = "SignedOutError";
  }
}

export type GarminSignIn =
  | { status: "success"; account: SignedIn }
  | { status: "needs_mfa"; mfaState: MfaState };

export async function garminLogin(email: string, password: string): Promise<GarminSignIn> {
  const startedAt = Date.now();
  const storage = memoryTokenStorage();
  const client = new GarminClient({ storage });
  const result = await client.login(email, password);
  if (result.status === "needs_mfa") return { status: "needs_mfa", mfaState: result.mfaState };
  return { status: "success", account: await account(client, storage.current(), startedAt) };
}

export async function garminMfa(code: string, mfaState: MfaState): Promise<SignedIn> {
  const startedAt = Date.now();
  const storage = memoryTokenStorage();
  const client = new GarminClient({ storage });
  await client.submitMfa(code, mfaState);
  return account(client, storage.current(), startedAt);
}

/**
 * Keeps the tokens in `vault`; WrongAccountError if the vault belongs to
 * another account, MemberRemovedError if its member was removed, SignedOutError
 * if someone logged out since the sign-in started.
 */
export async function keep(vault: SignInVault, signedIn: SignedIn): Promise<void> {
  const kept = await vault.keepAccount(signedIn);
  if (kept === "other") throw new WrongAccountError(signedIn.garminId, signedIn.tokens);
  if (kept === "removed") throw new MemberRemovedError();
  if (kept === "signed-out") throw new SignedOutError();
}

async function account(
  client: GarminClient,
  tokens: Tokens | null,
  startedAt: number,
): Promise<SignedIn> {
  const profile = (await client.getUserProfile()) as {
    profileId?: unknown;
    fullName?: unknown;
    displayName?: unknown;
  } | null;
  if (!tokens || profile?.profileId == null) throw new Error("Couldn't read the Garmin account");
  const name = [profile.fullName, profile.displayName].find(
    (n): n is string => typeof n === "string" && n.trim() !== "",
  );
  return {
    garminId: String(profile.profileId),
    ...(name && { name: name.trim() }),
    tokens,
    startedAt,
  };
}
