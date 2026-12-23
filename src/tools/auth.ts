import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { GarminStorageError } from "garmin-connect";
import type { ServerDeps } from "../deps.js";
import { tryLater } from "./data.js";

export function registerAuthTools(server: McpServer, resourceUri: string, deps: ServerDeps) {
  const getClient = () => deps.getClient();

  registerAppTool(
    server,
    "garmin-check-auth",
    {
      title: "Check Garmin Auth",
      description: "Check if the user is authenticated with Garmin Connect",
      _meta: { ui: { resourceUri } },
    },
    async () => {
      const answer = (state: { authenticated: boolean; error?: string }) => ({
        content: [{ type: "text" as const, text: JSON.stringify(state) }],
      });
      try {
        await getClient().resume();
        return answer({ authenticated: true });
      } catch (err) {
        const later = tryLater(err);
        if (later) return answer({ authenticated: true, error: later.message });
        // The app shows its form for both; signing in there replaces a damaged file
        const error = err instanceof GarminStorageError ? { error: err.message } : {};
        return answer({ authenticated: false, ...error });
      }
    },
  );

  registerAppTool(
    server,
    "garmin-get-login-key",
    {
      title: "Get Garmin Login Key",
      description: "Issue a single-use public key for encrypting the Garmin password",
      _meta: { ui: { resourceUri, visibility: ["app"] } },
    },
    async () => ({
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ publicKey: await deps.auth.issueLoginKey() }),
        },
      ],
    }),
  );

  registerAppTool(
    server,
    "garmin-login",
    {
      title: "Garmin Login",
      description: "Log in to Garmin Connect with email and an encrypted password",
      inputSchema: z.object({
        email: z.string(),
        encryptedPassword: z
          .string()
          .describe("Password encrypted with the key from garmin-get-login-key"),
      }),
      _meta: { ui: { resourceUri, visibility: ["app"] } },
    },
    async ({ email, encryptedPassword }) => {
      const result = await deps.auth.login(email, encryptedPassword);
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ status: result.status }) }],
      };
    },
  );

  registerAppTool(
    server,
    "garmin-submit-mfa",
    {
      title: "Submit Garmin MFA",
      description: "Submit MFA verification code for Garmin Connect login",
      inputSchema: z.object({ code: z.string() }),
      _meta: { ui: { resourceUri, visibility: ["app"] } },
    },
    async ({ code }) => {
      await deps.auth.submitMfa(code);
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ status: "success" }) }],
      };
    },
  );

  registerAppTool(
    server,
    "garmin-logout",
    {
      title: "Garmin Logout",
      description: "Log out of Garmin Connect and clear saved tokens",
      _meta: { ui: { resourceUri } },
    },
    async () => {
      const client = getClient();
      await client.logout();
      return {
        content: [{ type: "text" as const, text: JSON.stringify({ status: "logged_out" }) }],
      };
    },
  );
}
