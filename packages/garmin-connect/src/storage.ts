import type { OAuth1Token, OAuth2Token } from "./types.ts";

export interface SavedTokens {
  oauth1: OAuth1Token;
  /** Null when only this one is missing: the OAuth1 token gets a new one */
  oauth2: OAuth2Token | null;
}

/** Interface for token storage — implement for custom backends (DB, Redis, etc.) */
export interface TokenStorage {
  save(oauth1: OAuth1Token, oauth2: OAuth2Token): Promise<void>;
  /** Null when signed out; GarminStorageError when that can't be told. */
  load(): Promise<SavedTokens | null>;
  clear(): Promise<void>;
  /**
   * For a storage that other processes change too. Keeps `oauth2`, which
   * replaces `replaced`, unless someone signed out, signed in again or saved a
   * newer token meanwhile, and returns what's saved now. A client also reads
   * such a storage again before it refreshes. Without it, save() is used.
   */
  saveRefreshed?(
    oauth1: OAuth1Token,
    oauth2: OAuth2Token,
    replaced: OAuth2Token | null,
  ): Promise<SavedTokens | null>;
}

/** When Garmin issued the token, in Unix seconds: tells which of two is newer. */
export function issuedAt(token: OAuth2Token): number {
  return token.expires_at - token.expires_in;
}

/**
 * File storage, loaded on first use: the client's import graph stays free of
 * Node built-ins, so it also runs where a custom `storage` is always passed
 * (Cloudflare Workers).
 */
export function lazyFileTokenStorage(dirPath: string): Required<TokenStorage> {
  let storage: Promise<Required<TokenStorage>> | undefined;
  const get = () =>
    (storage ??= import("./file-storage.ts").then((m) => new m.FileTokenStorage(dirPath)));
  return {
    save: async (oauth1, oauth2) => (await get()).save(oauth1, oauth2),
    load: async () => (await get()).load(),
    clear: async () => (await get()).clear(),
    saveRefreshed: async (...tokens) => (await get()).saveRefreshed(...tokens),
  };
}
