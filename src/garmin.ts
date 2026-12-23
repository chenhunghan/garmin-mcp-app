import { GarminClient } from "garmin-connect";

let client: GarminClient | null = null;

export function newClient(): GarminClient {
  return new GarminClient({
    storagePath: process.env.GARMIN_TOKEN_PATH ?? "~/.garminconnect",
  });
}

/** The one the tools share. */
export function getClient(): GarminClient {
  return (client ??= newClient());
}
