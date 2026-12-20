import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SKILL_CONTENTS } from "./skills-content.js";

/**
 * Skills over MCP (io.modelcontextprotocol/skills, SEP-2640): workflow
 * playbooks shipped beside the tools, discovered via `skills/list` /
 * `skills/get` and read as resources under `skill://<name>/SKILL.md`.
 * Clients that don't support the extension simply never ask; the resources
 * also appear in `resources/list`. Spec:
 * https://modelcontextprotocol.io/extensions/skills/overview
 */

export const SKILLS_EXTENSION_ID = "io.modelcontextprotocol/skills";

/** Capability declaration for the McpServer constructor options. */
export const SKILLS_CAPABILITIES = {
  resources: {},
  extensions: { [SKILLS_EXTENSION_ID]: {} },
};

const CACHE = { resultType: "complete", ttlMs: 86_400_000, cacheScope: "public" } as const;

interface SkillEntry {
  uri: string;
  frontmatter: { name: string; description: string };
  resources: { uri: string; digest: string; size: number }[];
}

function parseFrontmatter(name: string, text: string): { name: string; description: string } {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  const fields = new Map<string, string>();
  for (const line of match?.[1].split("\n") ?? []) {
    const colon = line.indexOf(":");
    if (colon > 0) fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  const frontmatterName = fields.get("name");
  const description = fields.get("description");
  if (frontmatterName !== name || !description) {
    throw new Error(
      `skills/${name}/SKILL.md frontmatter must declare name: ${name} and a description`,
    );
  }
  return { name: frontmatterName, description };
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

let entriesPromise: Promise<SkillEntry[]> | undefined;

function skillEntries(): Promise<SkillEntry[]> {
  entriesPromise ??= Promise.all(
    Object.entries(SKILL_CONTENTS).map(async ([name, text]) => {
      const uri = `skill://${name}/SKILL.md`;
      const bytes = new TextEncoder().encode(text);
      return {
        uri,
        frontmatter: parseFrontmatter(name, text),
        resources: [{ uri, digest: `sha256:${await sha256Hex(bytes)}`, size: bytes.length }],
      };
    }),
  );
  return entriesPromise;
}

const SkillEntrySchema = z.object({
  uri: z.string(),
  frontmatter: z.object({ name: z.string(), description: z.string() }).passthrough(),
  resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
});

const CacheFields = {
  resultType: z.literal("complete"),
  ttlMs: z.number(),
  cacheScope: z.string(),
};

export function registerSkills(server: McpServer): void {
  for (const [name, text] of Object.entries(SKILL_CONTENTS)) {
    const uri = `skill://${name}/SKILL.md`;
    server.registerResource(
      name,
      uri,
      {
        title: name,
        description: parseFrontmatter(name, text).description,
        mimeType: "text/markdown",
      },
      async () => ({ contents: [{ uri, mimeType: "text/markdown", text }] }),
    );
  }

  server.server.setRequestHandler(
    "skills/list",
    {
      params: z.object({ cursor: z.string().optional() }).passthrough(),
      result: z.object({ skills: z.array(SkillEntrySchema), ...CacheFields }),
    },
    async () => ({ skills: await skillEntries(), ...CACHE }),
  );

  server.server.setRequestHandler(
    "skills/get",
    {
      params: z.object({ uri: z.string() }).passthrough(),
      result: z.object({ skill: SkillEntrySchema, ...CacheFields }),
    },
    async ({ uri }) => {
      const skill = (await skillEntries()).find((entry) => entry.uri === uri);
      if (!skill) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown skill: ${uri}`);
      }
      return { skill, ...CACHE };
    },
  );
}
