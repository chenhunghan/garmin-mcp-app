import { GarminClient, GarminStorageError } from "garmin-connect";
import { FileTokenStorage } from "garmin-connect/node";
import { SIGNED_OUT_MEANWHILE } from "./signin-forms.js";

let client: GarminClient | null = null;

const storagePath = () => process.env.GARMIN_TOKEN_PATH ?? "~/.garminconnect";

/** The one the tools share. */
export function getClient(): GarminClient {
  return (client ??= new GarminClient({ storagePath: storagePath() }));
}

export type SignIn = <T>(atGarmin: (client: GarminClient) => Promise<T>) => Promise<T>;

/**
 * Makes one login, or enters one code, with a client of its own: the tools'
 * client reads what it saved on the next call. Nothing is saved when someone
 * logged out meanwhile.
 */
export const signIn: SignIn = async (atGarmin) => {
  const files = new FileTokenStorage(storagePath());
  const started = await files.startSignIn();
  const storage = {
    load: () => files.load(),
    clear: () => files.clear(),
    save: async (...tokens: Parameters<typeof started.save>) => {
      if (!(await started.save(...tokens))) throw new GarminStorageError(SIGNED_OUT_MEANWHILE);
    },
  };
  try {
    return await atGarmin(new GarminClient({ storage }));
  } finally {
    await started.end().catch(() => undefined);
  }
};
