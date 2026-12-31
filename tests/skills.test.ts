import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
  it("bundled content matches skills/<name>/** on disk", () => {
    // Every entry under skills/, not just directories and .md files: an
    // added hidden, non-Markdown, or symlinked file must fail here even
    // though the generator would refuse to embed it.
    const onDiskNames = readdirSync("skills", { withFileTypes: true })
      .map((entry) => entry.name)
      .sort();
    expect(Object.keys(SKILL_FILES).sort(), `run: node scripts/generate-skills.mjs`).toEqual(
      onDiskNames,
    );
    const walk = (dir: string, prefix = ""): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        expect(entry.isSymbolicLink(), `skills/${path} is a symbolic link`).toBe(false);
        return entry.isDirectory() ? walk(join(dir, entry.name), path) : [path];
      });
    for (const [name, files] of Object.entries(SKILL_FILES)) {
      expect(
        walk(resolve("skills", name)).sort(),
        `run: node scripts/generate-skills.mjs`,
      ).toEqual(files.map((file) => file.path).sort());
      for (const file of files) {
        const onDisk = readFileSync(resolve("skills", name, file.path), "utf8");
        expect(file.text, `run: node scripts/generate-skills.mjs`).toBe(onDisk);
      }
    }
  });

  it("the generator rejects symlinks, hidden files, and non-Markdown files", () => {
    const cases: [string, (root: string) => void][] = [
      [
        "symlinked file",
        (root) => symlinkSync("SKILL.md", join(root, "skills/demo/linked.md")),
      ],
      [
        "symlinked skill directory",
        (root) => symlinkSync(join(root, "skills/demo"), join(root, "skills/linked")),
      ],
      [
        "hidden file",
        (root) => writeFileSync(join(root, "skills/demo/.hidden.md"), "hidden\n"),
      ],
      ["non-Markdown file", (root) => writeFileSync(join(root, "skills/demo/notes.txt"), "x\n")],
    ];
    for (const [label, spoil] of cases) {
      const root = mkdtempSync(join(tmpdir(), "generate-skills-"));
      try {
        mkdirSync(join(root, "skills/demo"), { recursive: true });
        mkdirSync(join(root, "src"));
        writeFileSync(
          join(root, "skills/demo/SKILL.md"),
          "---\nname: demo\ndescription: Demo.\n---\n\n# Demo\n",
        );
        spoil(root);
        const result = spawnSync(process.execPath, [resolve("scripts/generate-skills.mjs")], {
          cwd: root,
          encoding: "utf8",
        });
        expect(result.status, `${label}: ${result.stderr}`).not.toBe(0);
        expect(result.stderr, label).toContain("skills/");
      } finally {
        rmSync(root, { recursive: true, force: true });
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
      "course-routes",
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

  it("skills/get returns one entry by URI, with every file of a multi-file skill", async () => {
    const client = await connect();
    const result = await client.request(
      { method: "skills/get", params: { uri: "skill://recovery-check/SKILL.md" } },
      GetResult,
    );
    expect(result.skill.frontmatter.name).toBe("recovery-check");
    const multi = await client.request(
      { method: "skills/get", params: { uri: "skill://zone-2/SKILL.md" } },
      GetResult,
    );
    expect(multi.skill.resources.map((resource) => resource.uri)).toEqual([
      "skill://zone-2/SKILL.md",
      "skill://zone-2/references/claims.md",
    ]);
    for (const [index, file] of SKILL_FILES["zone-2"]!.entries()) {
      const bytes = Buffer.from(file.text, "utf8");
      expect(multi.skill.resources[index]!.size).toBe(bytes.length);
      expect(multi.skill.resources[index]!.digest).toBe(
        `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
      );
    }
  });

  it("skills/list and resources/directory/read reject cursors", async () => {
    const client = await connect();
    await expect(
      client.request({ method: "skills/list", params: { cursor: "next" } }, ListResult),
    ).rejects.toMatchObject({ code: -32602 });
    const DirectoryResult = z.object({
      resources: z.array(z.object({ uri: z.string(), name: z.string(), mimeType: z.string() })),
    });
    await expect(
      client.request(
        { method: "resources/directory/read", params: { uri: "skill://zone-2", cursor: "next" } },
        DirectoryResult,
      ),
    ).rejects.toMatchObject({ code: -32602 });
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
    const claims = await client.readResource({ uri: "skill://zone-2/references/claims.md" });
    expect(claims.contents).toHaveLength(1);
    expect(claims.contents[0]).toMatchObject({
      uri: "skill://zone-2/references/claims.md",
      mimeType: "text/markdown",
      text: SKILL_FILES["zone-2"]!.find((file) => file.path === "references/claims.md")!.text,
    });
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
    for (const uri of ["skill://nope", "skill://nope/references"]) {
      await expect(
        client.request({ method: "resources/directory/read", params: { uri } }, DirectoryResult),
      ).rejects.toMatchObject({ code: -32602 });
    }
  });
});
