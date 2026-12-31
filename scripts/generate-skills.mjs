// Regenerates src/skills-content.ts from skills/<name>/**/*.md so the skill
// text is bundled into both the stdio build and the Worker (neither can read
// the repo's files at runtime). Run after editing a skill file:
//   node scripts/generate-skills.mjs
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const order = ["training-review", "recovery-check", "race-readiness"];
const skillEntries = readdirSync(resolve("skills"), { withFileTypes: true });
for (const entry of skillEntries) {
  if (entry.isSymbolicLink()) {
    throw new Error(`skills/${entry.name}: symbolic links cannot be embedded`);
  }
  if (entry.name.startsWith(".") || !entry.isDirectory()) {
    throw new Error(`skills/${entry.name}: only skill directories can be embedded`);
  }
}
const names = skillEntries
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort((a, b) => {
    const rank = (name) => (order.includes(name) ? order.indexOf(name) : order.length);
    return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
  });

function walk(dir, skill, prefix = "") {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        throw new Error(`skills/${skill}/${path}: symbolic links cannot be embedded`);
      }
      if (entry.name.startsWith(".")) {
        throw new Error(`skills/${skill}/${path}: only .md files can be embedded`);
      }
      if (entry.isDirectory()) return walk(join(dir, entry.name), skill, path);
      if (!entry.name.endsWith(".md")) {
        throw new Error(`skills/${skill}/${path}: only .md files can be embedded`);
      }
      const bytes = readFileSync(join(dir, entry.name));
      // Fatal decoding: invalid UTF-8 would otherwise become U+FFFD and the
      // served digest would describe corrupted bytes.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return [{ path, text }];
    });
}

const lines = [
  "// Generated from skills/<name>/**/*.md — edit those files, then regenerate",
  "// with: node scripts/generate-skills.mjs (tests/skills.test.ts checks they match).",
  "export interface SkillFile {",
  "  path: string;",
  "  text: string;",
  "}",
  "",
  "// One line per file, however long: oxfmt would expand every object.",
  "// oxfmt-ignore",
  "export const SKILL_FILES: Record<string, SkillFile[]> = {",
];
for (const name of names) {
  const files = walk(resolve("skills", name), name);
  if (!files.some((file) => file.path === "SKILL.md")) {
    throw new Error(`skills/${name}/SKILL.md is missing`);
  }
  lines.push(`  ${JSON.stringify(name)}: [`);
  for (const file of files) {
    lines.push(`    { path: ${JSON.stringify(file.path)}, text: ${JSON.stringify(file.text)} },`);
  }
  lines.push("  ],");
}
lines.push("};");
writeFileSync(resolve("src/skills-content.ts"), lines.join("\n") + "\n");
console.log(`Wrote src/skills-content.ts (${names.join(", ")})`);
