import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { OAuth1Token, OAuth2Token } from "./types.ts";
import { issuedAt, type SavedTokens, type TokenStorage } from "./storage.ts";
import { GarminStorageError } from "./errors.ts";

const OAUTH1 = "oauth1_token.json";
const OAUTH2 = "oauth2_token.json";
const LOCK = "garmin-mcp-app.lock";
const LEFTOVER = /^oauth[12]_token\.json\..+\.tmp$/;
/** There while a sign-in is at Garmin. Every logout deletes it with the leftovers, also one by an older version. */
const SIGNING_IN = `${OAUTH1}.signing-in.tmp`;

/** Long enough for any program that writes the files in place to finish */
const READ_TRIES = 10;
const RETRY_MS = 50;
/** Changing the files takes milliseconds: a lock this old was left by a process that ended */
const LOCK_MS = 5000;

/**
 * File-system storage compatible with Garth/python-garminconnect format.
 *
 * Two files can't be replaced in one step, so one rule covers a reader, or a
 * crash, in between: an OAuth2 file only ever lies next to the OAuth1 file it
 * came from. Without the OAuth1 file you're signed out; without the OAuth2
 * file the client gets a new one.
 *
 * Every assistant starts its own process with these files, so changes take
 * turns (a lock file), and a refreshed token is kept only if nothing changed.
 */
export class FileTokenStorage implements TokenStorage {
  private dirPath: string;
  /** The folder as configured, for messages: without the user's name in it */
  private shownPath: string;
  /**
   * Versions up to 0.15 took "~" from HOME, which Windows normally doesn't
   * set: the sign-in then landed at the root of the drive. That folder is only
   * changed during a turn in the new one.
   */
  private driveRoot: FileTokenStorage | null = null;

  constructor(dirPath: string) {
    this.shownPath = dirPath;
    this.dirPath = dirPath.replace(/^~(?=$|[\\/])/, () => homedir());
    if (!process.env.HOME && /^~[\\/]/.test(dirPath)) {
      this.driveRoot = new FileTokenStorage(dirPath.slice(1));
    }
  }

  async save(oauth1: OAuth1Token, oauth2: OAuth2Token): Promise<void> {
    await this.changing(() => this.write(oauth1, oauth2));
  }

  /** Before a sign-in at Garmin, whose tokens then go to saveSignIn(). */
  async startSignIn(): Promise<void> {
    await this.changing(() => writeFile(join(this.dirPath, SIGNING_IN), "", { mode: 0o600 }));
  }

  /** Like save(), but false when someone logged out since startSignIn(), also in another process. */
  async saveSignIn(oauth1: OAuth1Token, oauth2: OAuth2Token): Promise<boolean> {
    return this.changing(async () => {
      // Another sign-in that was saved meanwhile took the mark away too
      const files = [SIGNING_IN, OAUTH1].map((name) => join(this.dirPath, name));
      if (!files.some((file) => existsSync(file))) return false;
      await this.write(oauth1, oauth2);
      await rm(files[0]!, { force: true });
      return true;
    });
  }

  async saveRefreshed(
    oauth1: OAuth1Token,
    oauth2: OAuth2Token,
    replaced: OAuth2Token | null,
  ): Promise<SavedTokens | null> {
    return this.changing(async () => {
      const saved = await this.read();
      if (saved?.oauth1.oauth_token !== oauth1.oauth_token) return saved;
      const changed = saved.oauth2?.access_token !== replaced?.access_token;
      if (saved.oauth2 && changed && issuedAt(saved.oauth2) >= issuedAt(oauth2)) return saved;
      await (
        await this.prepare(OAUTH2, oauth2)
      )();
      return { oauth1, oauth2 };
    });
  }

  async load(): Promise<SavedTokens | null> {
    const tokens = await this.read();
    const { driveRoot } = this;
    if (tokens || !driveRoot || !(await driveRoot.read())?.oauth2) return tokens;
    return this.changing(async () => {
      // Another process may have moved it just now, signed in or signed out
      const now = await this.read();
      const old = now ? null : await driveRoot.read();
      if (!old?.oauth2) return now;
      await this.write(old.oauth1, old.oauth2);
      await driveRoot.remove();
      return old;
    });
  }

  async clear(): Promise<void> {
    const old = this.driveRoot && existsSync(this.driveRoot.dirPath) ? this.driveRoot : null;
    if (!old && !existsSync(this.dirPath)) return;
    await this.changing(async () => {
      await this.remove();
      await old?.remove();
    });
  }

  private async write(oauth1: OAuth1Token, oauth2: OAuth2Token): Promise<void> {
    const first = await this.prepare(OAUTH1, oauth1);
    const second = await this.prepare(OAUTH2, oauth2);
    await rm(join(this.dirPath, OAUTH2), { force: true });
    await first();
    await second();
  }

  private async remove(): Promise<void> {
    await rm(join(this.dirPath, OAUTH1), { force: true });
    await rm(join(this.dirPath, OAUTH2), { force: true });
    for (const f of await readdir(this.dirPath)) {
      if (LEFTOVER.test(f)) await rm(join(this.dirPath, f), { force: true });
    }
  }

  /**
   * Other programs write the files in place and one after the other: what
   * looks broken, changes or is missing its OAuth2 half is read again for half
   * a second before it counts.
   */
  private async read(): Promise<SavedTokens | null> {
    let problem = "";
    for (let tries = 1; ; tries++) {
      const last = tries === READ_TRIES;
      try {
        const raw1 = await this.readRaw(OAUTH1);
        if (raw1 === null) return null;
        const raw2 = await this.readRaw(OAUTH2);
        // Replaced while reading: the second file may belong to another sign-in
        if ((await this.readRaw(OAUTH1)) === raw1) {
          const oauth1 = parse<OAuth1Token>(raw1, "oauth_token");
          const oauth2 = parse<OAuth2Token>(raw2, "access_token");
          if (oauth1 && (oauth2 || last)) return { oauth1, oauth2 };
          if (!oauth1) problem = `${OAUTH1} is damaged`;
        }
      } catch (err) {
        problem = err instanceof Error ? ((err as NodeJS.ErrnoException).code ?? err.name) : "";
      }
      if (last) break;
      await sleep(RETRY_MS);
    }
    throw new GarminStorageError(
      `Couldn't read the saved Garmin sign-in in ${this.shownPath} (${problem}). Make its files readable, or delete ${OAUTH1} there to sign in again.`,
    );
  }

  /** Null when there's no such file: anything else that goes wrong is an error. */
  private async readRaw(name: string): Promise<string | null> {
    try {
      return await readFile(join(this.dirPath, name), "utf-8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  /** Writes the value next to the file; the returned step puts it in place at once. */
  private async prepare(name: string, value: unknown): Promise<() => Promise<void>> {
    const file = join(this.dirPath, name);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const json = JSON.stringify(value, null, 2) + "\n";
      await writeFile(temporary, json, { mode: 0o600, flush: true });
    } catch (err) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw err;
    }
    return () => replace(temporary, file);
  }

  /** Runs `task` alone among the processes that use these files. */
  private async changing<T>(task: () => Promise<T>): Promise<T> {
    try {
      await mkdir(this.dirPath, { recursive: true, mode: 0o700 });
      const release = await this.lock();
      try {
        return await task();
      } finally {
        await release();
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!code) throw err;
      throw new GarminStorageError(
        `Couldn't change the saved Garmin sign-in in ${this.shownPath} (${code}).`,
      );
    }
  }

  private async lock(name = LOCK): Promise<() => Promise<void>> {
    const file = join(this.dirPath, name);
    const mine = randomUUID();
    /** Tells one lock from the next. The time too: a new lock is empty for a moment. */
    const read = async () => {
      try {
        const { mtimeMs } = await stat(file);
        return `${await readFile(file, "utf-8")} ${mtimeMs}`;
      } catch {
        return null;
      }
    };
    let holder: string | null = null;
    let since = performance.now();
    for (;;) {
      try {
        await writeFile(file, mine, { flag: "wx", mode: 0o600 });
        break;
      } catch (err) {
        // On Windows a lock that's just being deleted answers EPERM
        const { code } = err as NodeJS.ErrnoException;
        if (code !== "EEXIST" && process.platform !== "win32") throw err;
        const now = await read();
        if (now !== holder) {
          holder = now;
          since = performance.now();
        } else if (performance.now() - since > LOCK_MS) {
          if (now === null) throw err;
          // Others waiting do the same now: only during a turn for it is this
          // sure to remove the old lock, not the one the next of them just got
          const release = await this.lock(`${name}.old`);
          try {
            if ((await read()) === holder) await rm(file, { force: true });
          } finally {
            await release();
          }
        }
      }
      await sleep(10 + Math.random() * 20);
    }
    return async () => {
      if ((await read())?.startsWith(mine)) await rm(file, { force: true });
    };
  }
}

async function replace(from: string, to: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      return await rename(from, to);
    } catch (err) {
      // On Windows a virus scanner may hold a file for a moment
      if (process.platform !== "win32" || tries === READ_TRIES) {
        await rm(from, { force: true }).catch(() => undefined);
        throw err;
      }
    }
    await sleep(RETRY_MS);
  }
}

/** Null for a missing, half-written or foreign file. Its content never gets into a message. */
function parse<T>(raw: string | null, key: keyof T): T | null {
  try {
    const value = JSON.parse(raw ?? "") as T;
    return typeof value?.[key] === "string" ? value : null;
  } catch {
    return null;
  }
}
