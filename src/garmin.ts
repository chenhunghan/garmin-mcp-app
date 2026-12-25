import { GarminClient, GarminStorageError } from "garmin-connect";
import { FileTokenStorage } from "garmin-connect/node";
import { SIGNED_OUT_MEANWHILE } from "./signin-forms.js";

let client: GarminClient | null = null;

const storagePath = () => process.env.GARMIN_TOKEN_PATH ?? "~/.garminconnect";

/** The one the tools share. */
export function getClient(): GarminClient {
  return (client ??= new GarminClient({ storagePath: storagePath() }));
}

/**
 * For one login, or one code: the tools' client reads what it saved on the next
 * call. Nothing is saved when someone logged out meanwhile.
 */
export async function signInClient(): Promise<GarminClient> {
  const files = new FileTokenStorage(storagePath());
  await files.startSignIn();
  return new GarminClient({
    storage: {
      load: () => files.load(),
      clear: () => files.clear(),
      save: async (oauth1, oauth2) => {
        if (!(await files.saveSignIn(oauth1, oauth2)))
          throw new GarminStorageError(SIGNED_OUT_MEANWHILE);
      },
    },
  });
}
