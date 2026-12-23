/** Signing in the two ways a person can: on the page a tool links to, and in the app's form. */
import { constants, createPublicKey, publicEncrypt } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";

export interface ToolAnswer {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export const callTool = (client: Client, name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args }) as Promise<ToolAnswer>;

/** The sign-in link in a tool's answer. */
export function linkIn(answer: ToolAnswer): string {
  const link = /https?:\/\/[^\s"]+\/signin\?t=[\w.-]+/.exec(answer.content[0]!.text)?.[0];
  if (!link) throw new Error(`No sign-in link in: ${answer.content[0]!.text}`);
  return link;
}

/** Sends the form of a sign-in page, as a browser on that page does. */
export async function sendForm(link: string, html: string, fields: Record<string, string>) {
  const hidden = [...html.matchAll(/type="hidden" name="(\w+)" value="([^"]+)"/g)];
  const res = await fetch(link.split("?")[0]!, {
    method: "POST",
    headers: { Origin: new URL(link).origin },
    body: new URLSearchParams({
      ...Object.fromEntries(hidden.map((m) => [m[1]!, m[2]!])),
      ...fields,
    }),
  });
  return { status: res.status, html: await res.text() };
}

/** Opens the link and goes through its steps; returns the last page. */
export async function signInOnPage(link: string, ...steps: Record<string, string>[]) {
  let html = await (await fetch(link)).text();
  for (const fields of steps) ({ html } = await sendForm(link, html, fields));
  return html;
}

/** What the app's form does: the password is encrypted before it goes through the assistant. */
export async function signInWithForm(client: Client, email: string, password: string) {
  const issued = await callTool(client, "garmin-get-login-key");
  const { publicKey } = JSON.parse(issued.content[0]!.text) as { publicKey: string };
  const key = createPublicKey({
    key: Buffer.from(publicKey, "base64"),
    format: "der",
    type: "spki",
  });
  const encryptedPassword = publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
    Buffer.from(password),
  ).toString("base64");
  return callTool(client, "garmin-login", { email, encryptedPassword });
}
