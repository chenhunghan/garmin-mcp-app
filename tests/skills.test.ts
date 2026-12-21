import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";
import { SKILL_CONTENTS } from "../src/skills-content.ts";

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
  it("bundled content matches skills/<name>/SKILL.md", () => {
    const onDiskNames = readdirSync("skills", { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(
      Object.keys(SKILL_CONTENTS).sort(),
      `run: node scripts/generate-skills.mjs`,
    ).toEqual(onDiskNames);
    for (const [name, text] of Object.entries(SKILL_CONTENTS)) {
      const onDisk = readFileSync(resolve("skills", name, "SKILL.md"), "utf8");
      expect(text, `run: node scripts/generate-skills.mjs`).toBe(onDisk);
    }
  });

  it("skills/list returns complete entries with verifiable manifests", async () => {
    const client = await connect();
    expect(client.getServerCapabilities()).toMatchObject({
      resources: {},
      extensions: { "io.modelcontextprotocol/skills": {} },
    });
    const result = await client.request(
      { method: "skills/list", params: {} },
      ListResult,
    );
    expect(result.ttlMs).toBe(86_400_000);
    expect(result.cacheScope).toBe("public");
    expect(result.skills.map((skill) => skill.frontmatter.name).sort()).toEqual([
      "race-readiness",
      "recovery-check",
      "training-review",
    ]);
    for (const skill of result.skills) {
      expect(skill.uri).toBe(`skill://${skill.frontmatter.name}/SKILL.md`);
      expect(skill.frontmatter.description.length).toBeGreaterThan(0);
      expect(skill.resources).toHaveLength(1);
      const [file] = skill.resources;
      const bytes = Buffer.from(SKILL_CONTENTS[skill.frontmatter.name]!, "utf8");
      expect(file!.uri).toBe(skill.uri);
      expect(file!.size).toBe(bytes.length);
      expect(file!.digest).toBe(
        `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
      );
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
      client.request(
        { method: "skills/get", params: { uri: "skill://nope/SKILL.md" } },
        GetResult,
      ),
    ).rejects.toMatchObject({ code: -32602 });
  });

  it("skill files read back through resources/read and appear in resources/list", async () => {
    const client = await connect();
    const { resources } = await client.listResources();
    const uris = resources.map((resource) => resource.uri);
    for (const name of Object.keys(SKILL_CONTENTS)) {
      expect(uris).toContain(`skill://${name}/SKILL.md`);
    }
    const read = await client.readResource({ uri: "skill://training-review/SKILL.md" });
    expect(read.contents).toHaveLength(1);
    expect(read.contents[0]).toMatchObject({
      uri: "skill://training-review/SKILL.md",
      mimeType: "text/markdown",
      text: SKILL_CONTENTS["training-review"],
    });
  });
});
