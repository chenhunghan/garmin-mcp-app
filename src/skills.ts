import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { SKILL_FILES, type SkillFile } from "./skills-content.js";

/**
 * Skills over MCP (io.modelcontextprotocol/skills, SEP-2640): workflow
 * playbooks shipped beside the tools, discovered via `skills/list` /
 * `skills/get` and read as resources under `skill://<name>/<file>`, with
 * `resources/directory/read` for browsing a skill's files. Clients that
 * don't support the extension simply never ask; the resources also appear
 * in `resources/list`. Spec:
 * https://modelcontextprotocol.io/extensions/skills/overview
 */

export const SKILLS_EXTENSION_ID = "io.modelcontextprotocol/skills";

/** Capability declaration for the McpServer constructor options. */
export const SKILLS_CAPABILITIES = {
  resources: {},
  extensions: { [SKILLS_EXTENSION_ID]: { directoryRead: true } },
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

function skillMd(name: string, files: SkillFile[]): SkillFile {
  const file = files.find((entry) => entry.path === "SKILL.md");
  if (!file) throw new Error(`skills/${name}/SKILL.md is missing`);
  return file;
}

let entries: SkillEntry[] | undefined;

async function skillEntries(): Promise<SkillEntry[]> {
  entries ??= await Promise.all(
    Object.entries(SKILL_FILES).map(async ([name, files]) => ({
      uri: `skill://${name}/SKILL.md`,
      frontmatter: parseFrontmatter(name, skillMd(name, files).text),
      resources: await Promise.all(
        files.map(async (file) => {
          const bytes = new TextEncoder().encode(file.text);
          return {
            uri: `skill://${name}/${file.path}`,
            digest: `sha256:${await sha256Hex(bytes)}`,
            size: bytes.length,
          };
        }),
      ),
    })),
  );
  return entries;
}

/** Direct children of every skill directory, keyed by directory URI. */
function buildDirectories(): Map<string, { uri: string; name: string; mimeType: string }[]> {
  const directories = new Map<
    string,
    Map<string, { uri: string; name: string; mimeType: string }>
  >();
  const ensure = (uri: string) => {
    let children = directories.get(uri);
    if (!children) {
      children = new Map();
      directories.set(uri, children);
    }
    return children;
  };
  for (const [name, files] of Object.entries(SKILL_FILES)) {
    ensure(`skill://${name}`);
    for (const file of files) {
      const parts = file.path.split("/");
      let dirUri = `skill://${name}`;
      for (const [index, part] of parts.entries()) {
        const uri = `${dirUri}/${part}`;
        const isDirectory = index < parts.length - 1;
        ensure(dirUri).set(uri, {
          uri,
          name: part,
          mimeType: isDirectory ? "inode/directory" : "text/markdown",
        });
        if (isDirectory) {
          ensure(uri);
          dirUri = uri;
        }
      }
    }
  }
  return new Map(
    [...directories].map(([uri, children]) => [
      uri,
      [...children.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    ]),
  );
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
  for (const [name, files] of Object.entries(SKILL_FILES)) {
    const description = parseFrontmatter(name, skillMd(name, files).text).description;
    for (const file of files) {
      const uri = `skill://${name}/${file.path}`;
      server.registerResource(
        file.path === "SKILL.md" ? name : `${name}/${file.path}`,
        uri,
        {
          title: file.path === "SKILL.md" ? name : `${name}/${file.path}`,
          description,
          mimeType: "text/markdown",
        },
        async () => ({ contents: [{ uri, mimeType: "text/markdown", text: file.text }] }),
      );
    }
  }

  server.server.setRequestHandler(
    "skills/list",
    {
      params: z.object({ cursor: z.string().optional() }).passthrough(),
      result: z.object({ skills: z.array(SkillEntrySchema), ...CacheFields }),
    },
    async ({ cursor }) => {
      if (cursor !== undefined) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "skills/list returns the complete catalog; cursors are not supported",
        );
      }
      return { skills: await skillEntries(), ...CACHE };
    },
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

  const directories = buildDirectories();
  server.server.setRequestHandler(
    "resources/directory/read",
    {
      params: z.object({ uri: z.string(), cursor: z.string().optional() }).passthrough(),
      result: z.object({
        resources: z.array(z.object({ uri: z.string(), name: z.string(), mimeType: z.string() })),
        ...CacheFields,
      }),
    },
    async ({ uri, cursor }) => {
      if (cursor !== undefined) {
        throw new ProtocolError(
          ProtocolErrorCode.InvalidParams,
          "resources/directory/read returns the complete listing; cursors are not supported",
        );
      }
      const resources = directories.get(uri);
      if (!resources) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Not a directory: ${uri}`);
      }
      return { resources, ...CACHE };
    },
  );
}
