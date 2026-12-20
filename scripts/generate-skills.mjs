// Regenerates src/skills-content.ts from skills/<name>/SKILL.md so the skill
// text is bundled into both the stdio build and the Worker (neither can read
// the repo's files at runtime). Run after editing a SKILL.md:
//   node scripts/generate-skills.mjs
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const names = readdirSync(resolve("skills"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort((a, b) => {
    const order = ["training-review", "recovery-check", "race-readiness"];
    return order.indexOf(a) - order.indexOf(b);
  });

const lines = [
  "// Generated from skills/<name>/SKILL.md — edit those files, then regenerate",
  "// with: node scripts/generate-skills.mjs (tests/skills.test.ts checks they match).",
  "export const SKILL_CONTENTS: Record<string, string> = {",
];
for (const name of names) {
  const text = readFileSync(resolve("skills", name, "SKILL.md"), "utf8");
  lines.push(`  ${JSON.stringify(name)}: ${JSON.stringify(text)},`);
}
lines.push("};");
writeFileSync(resolve("src/skills-content.ts"), lines.join("\n") + "\n");
console.log(`Wrote src/skills-content.ts (${names.join(", ")})`);
