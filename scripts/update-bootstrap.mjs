// One-time auto-update bootstrap notice, printed during the build.
//
// Cloudflare's Deploy button copies this repository into the user's GitHub
// account but leaves out the whole `.github/` folder, so a deployed copy has
// no update workflow and never auto-updates. The template therefore also
// lives at docs/update-garmin-mcp-app.yml (kept identical to the real
// workflow by tests/update-bootstrap.test.ts), and when the workflow is
// missing we print a link to GitHub's editor prefilled with it: one click,
// one commit, and weekly updates work from then on.
//
// This must never fail the build and never print secrets: the git remote is
// only parsed for owner/repo, never echoed.

import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const WORKFLOW_PATH = ".github/workflows/update-garmin-mcp-app.yml";
export const TEMPLATE_PATH = "docs/update-garmin-mcp-app.yml";
const UPSTREAM = "chenhunghan/garmin-mcp-app";
// Prefilled-editor URLs much beyond this get truncated by browsers/GitHub.
const MAX_URL_LENGTH = 7500;

const OWNER_REPO = /^[\w.-]+\/[\w.-]+$/;

/** "owner/repo" from a git remote URL, or null. Never returns credentials. */
export function repoFromRemote(remote) {
  const match = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(
    String(remote ?? "").trim(),
  );
  return match && OWNER_REPO.test(match[1]) ? match[1] : null;
}

/**
 * The workflow as it goes into the prefilled editor: comments and blank
 * lines stripped, because the full file URL-encodes past GitHub's practical
 * URL length limit. A header points back at the commented template.
 */
export function compactWorkflow(template) {
  const lines = template
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("#"));
  return [
    "# Weekly auto-update for your garmin-mcp-app copy.",
    `# Commented original: ${TEMPLATE_PATH} in this repository.`,
    ...lines,
    "",
  ].join("\n");
}

/** Prefilled GitHub new-file URL, or null if it would be too long. */
export function prefilledUrl(repo, branch, template) {
  if (!OWNER_REPO.test(repo ?? "")) return null;
  const safeBranch = /^[\w./-]+$/.test(branch ?? "") ? branch : "main";
  const url =
    `https://github.com/${repo}/new/${safeBranch}` +
    `?filename=${encodeURIComponent(WORKFLOW_PATH)}` +
    `&value=${encodeURIComponent(compactWorkflow(template))}`;
  return url.length <= MAX_URL_LENGTH ? url : null;
}

function git(command, cwd) {
  try {
    return execSync(command, { cwd, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

/**
 * Where this build's repository lives, best effort. Workers Builds does not
 * document a repo owner/name variable, so fall back to the checkout's git
 * remote; GitHub Actions provides GITHUB_REPOSITORY.
 */
export function detectRepo(env, cwd) {
  if (OWNER_REPO.test(env.GITHUB_REPOSITORY ?? "")) {
    return { repo: env.GITHUB_REPOSITORY, branch: env.GITHUB_REF_NAME };
  }
  const repo = repoFromRemote(git("git remote get-url origin", cwd));
  const branch =
    env.WORKERS_CI_BRANCH || git("git rev-parse --abbrev-ref HEAD", cwd);
  return { repo, branch: branch === "HEAD" ? null : branch };
}

/**
 * The notice to print, or null when the update workflow is already present
 * (upstream, and copies that did the one-time step).
 */
export function bootstrapNotice({ root, env = process.env }) {
  if (existsSync(resolve(root, WORKFLOW_PATH))) return null;
  let template;
  try {
    template = readFileSync(resolve(root, TEMPLATE_PATH), "utf8");
  } catch {
    return null;
  }
  const { repo, branch } = detectRepo(env, root);
  const url = repo && repo !== UPSTREAM ? prefilledUrl(repo, branch, template) : null;
  const lines = [
    "",
    "==================================================================",
    "One-time step to turn on weekly auto-updates",
    "",
    "Cloudflare's copy of garmin-mcp-app does not include the update",
    "workflow, so this copy will not update itself yet. Add it once:",
    "",
  ];
  if (url) {
    lines.push(
      "  1. Open this link (GitHub editor, file already filled in):",
      "",
      `     ${url}`,
      "",
      "  2. Click \"Commit changes\" — that's it.",
    );
  } else {
    lines.push(
      `  1. In your GitHub copy, create the file ${WORKFLOW_PATH}`,
      `     with the contents of ${TEMPLATE_PATH} from this repository`,
      `     (also at https://github.com/${UPSTREAM}/blob/main/${TEMPLATE_PATH}).`,
      "  2. Commit it — that's it.",
    );
  }
  lines.push(
    "",
    "From then on your copy checks for a new release every Monday and",
    "Cloudflare redeploys it. To update right away afterwards:",
    "GitHub → your copy → Actions → Update garmin-mcp-app → Run workflow.",
    "==================================================================",
    "",
  );
  return lines.join("\n");
}

/** Print the notice if needed. Never throws. */
export function printBootstrapNotice(root = process.cwd()) {
  try {
    const notice = bootstrapNotice({ root });
    if (notice) console.log(notice);
  } catch {
    // A missing notice must never break a deploy.
  }
}
