import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";
import { SKILL_FILES } from "../src/skills-content.ts";

const SkillEntry = z.object({
  uri: z.string(),
  frontmatter: z.object({ name: z.string(), description: z.string() }).passthrough(),
  resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
});
const ListResult = z.object({
  skills: z.array(SkillEntry),
  ttlMs: z.number().optional(),
  cacheScope: z.string().optional(),
});
const GetResult = z.object({
  skill: SkillEntry,
  ttlMs: z.number().optional(),
  cacheScope: z.string().optional(),
});

async function connect(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  serveStdio(() => createServer("test", localDeps()), { transport: serverTransport });
  // Skills is a 2026-07-28-era extension; pin the modern revision so
  // server/discover negotiates it (legacy clients never see the extension).
  const client = new Client(
    { name: "test", version: "0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(clientTransport);
  return client;
}

describe("Skills over MCP", () => {
  it("bundled content matches skills/<name>/**/*.md", () => {
    const onDiskNames = readdirSync("skills", { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(Object.keys(SKILL_FILES).sort(), `run: node scripts/generate-skills.mjs`).toEqual(
      onDiskNames,
    );
    for (const [name, files] of Object.entries(SKILL_FILES)) {
      for (const file of files) {
        const onDisk = readFileSync(resolve("skills", name, file.path), "utf8");
        expect(file.text, `run: node scripts/generate-skills.mjs`).toBe(onDisk);
      }
    }
  });

  it("skills/list returns complete entries with verifiable manifests", async () => {
    const client = await connect();
    expect(client.getServerCapabilities()).toMatchObject({
      resources: {},
      extensions: { "io.modelcontextprotocol/skills": { directoryRead: true } },
    });
    const result = await client.request({ method: "skills/list", params: {} }, ListResult);
    expect(result.ttlMs).toBe(86_400_000);
    expect(result.cacheScope).toBe("public");
    expect(result.skills.map((skill) => skill.frontmatter.name).sort()).toEqual([
      "cardiac-drift",
      "heart-rate-zones",
      "hrv-recovery",
      "lactate-threshold",
      "marathon-plan",
      "race-readiness",
      "recovery-check",
      "training-frequency",
      "training-review",
      "vo2-max",
      "zone-2",
    ]);
    for (const skill of result.skills) {
      expect(skill.uri).toBe(`skill://${skill.frontmatter.name}/SKILL.md`);
      expect(skill.frontmatter.description.length).toBeGreaterThan(0);
      const files = SKILL_FILES[skill.frontmatter.name]!;
      expect(skill.resources).toHaveLength(files.length);
      for (const [index, file] of skill.resources.entries()) {
        const bytes = Buffer.from(files[index]!.text, "utf8");
        expect(file.uri).toBe(`skill://${skill.frontmatter.name}/${files[index]!.path}`);
        expect(file.size).toBe(bytes.length);
        expect(file.digest).toBe(`sha256:${createHash("sha256").update(bytes).digest("hex")}`);
      }
    }
  });

  it("skills/get returns one entry by URI", async () => {
    const client = await connect();
    const result = await client.request(
      { method: "skills/get", params: { uri: "skill://recovery-check/SKILL.md" } },
      GetResult,
    );
    expect(result.skill.frontmatter.name).toBe("recovery-check");
  });

  it("skills/get with an unknown URI is Invalid params (-32602)", async () => {
    const client = await connect();
    await expect(
      client.request({ method: "skills/get", params: { uri: "skill://nope/SKILL.md" } }, GetResult),
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("skill files read back through resources/read and appear in resources/list", async () => {
    const client = await connect();
    const { resources } = await client.listResources();
    const uris = resources.map((resource) => resource.uri);
    for (const [name, files] of Object.entries(SKILL_FILES)) {
      for (const file of files) {
        expect(uris).toContain(`skill://${name}/${file.path}`);
      }
    }
    const read = await client.readResource({ uri: "skill://training-review/SKILL.md" });
    expect(read.contents).toHaveLength(1);
    expect(read.contents[0]).toMatchObject({
      uri: "skill://training-review/SKILL.md",
      mimeType: "text/markdown",
      text: SKILL_FILES["training-review"]!.find((file) => file.path === "SKILL.md")!.text,
    });
  });

  it("resources/directory/read lists a skill's direct children", async () => {
    const client = await connect();
    const DirectoryResult = z.object({
      resources: z.array(z.object({ uri: z.string(), name: z.string(), mimeType: z.string() })),
    });
    const root = await client.request(
      { method: "resources/directory/read", params: { uri: "skill://zone-2" } },
      DirectoryResult,
    );
    expect(root.resources).toEqual([
      { uri: "skill://zone-2/SKILL.md", name: "SKILL.md", mimeType: "text/markdown" },
      { uri: "skill://zone-2/references", name: "references", mimeType: "inode/directory" },
    ]);
    const refs = await client.request(
      { method: "resources/directory/read", params: { uri: "skill://zone-2/references" } },
      DirectoryResult,
    );
    expect(refs.resources).toEqual([
      {
        uri: "skill://zone-2/references/claims.md",
        name: "claims.md",
        mimeType: "text/markdown",
      },
    ]);
    await expect(
      client.request(
        { method: "resources/directory/read", params: { uri: "skill://zone-2/SKILL.md" } },
        DirectoryResult,
      ),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      client.request(
        { method: "resources/directory/read", params: { uri: "skill://zone-2/" } },
        DirectoryResult,
      ),
    ).rejects.toMatchObject({ code: -32602 });
  });
});
