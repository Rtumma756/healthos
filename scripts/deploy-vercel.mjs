// Deploy the HealthOS app (Next.js) to Vercel via the connector CLI.
// The Vercel project IS Git-linked to main (prj_gnz5OrzM41prXNtKpfTOWSza0Hcw),
// but Preview deployments for local branches are made by uploading the
// source tree with create_deployment (same pattern as the Dec 10 redesign
// Previews). Pushing to main still deploys production automatically —
// never deploy to production from this script without explicit go-ahead.
//
// Env vars (DATABASE_URL, MFA_ENCRYPTION_KEY, AUTH_PROVIDER, Supabase keys)
// come from the project settings, already scoped to production+preview
// (BUG-H1 fix, Dec 10). Nothing secret is in this repo or this script.
//
// Usage: TARGET=preview node scripts/deploy-vercel.mjs   (default: preview)
//        TARGET=production node scripts/deploy-vercel.mjs (production — go-ahead required)
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const TEAM_ID = "team_RioNrdga3Q1JDQxnbYBPW1HM";
const PROJECT_ID = "prj_gnz5OrzM41prXNtKpfTOWSza0Hcw";
const VERCEL_CLI = "/opt/hatch/bin/vercel";

// The connector CLI takes arguments on the command line and a single argv
// is capped at 128 KB, so a file whose base64 exceeds that cannot be
// passed to upload_file (spawn E2BIG). 80,000 bytes of file keeps the
// base64 (~107 KB) plus JSON overhead under the cap. Nothing the Vercel
// build needs is that big: the >80 KB files in this repo are QA
// screenshots, evidence images, the design reference, the seed script
// (never run at build time), QUALITY-BAR.md, and package-lock.json.
const MAX_UPLOAD_BYTES = 80000;

// Source only — never node_modules, build output, git, env files, tests,
// docs/evidence (markdown + screenshots, not needed at runtime), or
// generated artifacts (tsconfig.tsbuildinfo, next-env.d.ts).
const EXCLUDE_DIRS = new Set([
  "node_modules", ".next", ".git", ".vercel", "tests",
  "docs", "qa-evidence-fixround-prod",
]);
const EXCLUDE_FILES = new Set([
  ".env", ".env.local", "tsconfig.tsbuildinfo", "next-env.d.ts", "package-lock.json",
  "reference-hero.jpg", "prisma/seed.ts", "QUALITY-BAR.md",
]);

function listFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full);
    if (entry.isDirectory()) {
      if (!EXCLUDE_DIRS.has(entry.name)) listFiles(full, out);
    } else if (!EXCLUDE_FILES.has(rel) && !EXCLUDE_FILES.has(entry.name)) {
      const size = fs.statSync(full).size;
      if (size > MAX_UPLOAD_BYTES) {
        console.log(`  SKIP ${rel} (${size} bytes — over argv cap, not needed for build)`);
      } else {
        out.push(rel);
      }
    }
  }
  return out;
}

function callTool(name, args) {
  return new Promise((resolve, reject) => {
    execFile(
      VERCEL_CLI,
      ["call-tool", "--name", name, "--arguments-json", JSON.stringify(args)],
      { maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`${name} failed: ${stderr || err.message}`));
        try {
          const outer = JSON.parse(stdout);
          const text = outer?.content?.[0]?.text;
          resolve(text ? JSON.parse(text) : outer);
        } catch (e) {
          reject(new Error(`${name} unparsable output: ${stdout.slice(0, 500)}`));
        }
      },
    );
  });
}

// upload_file is idempotent (same file + sha), but the connector grant
// fails intermittently ("query ... connector grant") — retry grant errors
// so one flaky call does not kill a multi-hundred-file deploy.
// create_deployment is NOT retried: a failed write may have completed,
// and a duplicate deployment would be confusing.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function callToolWithRetry(name, args, attempts = 5) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await callTool(name, args);
    } catch (e) {
      lastErr = e;
      if (!/grant/i.test(e.message) || i === attempts) throw e;
      const waitMs = 5000 * i;
      console.log(`  ${name} grant error (attempt ${i}/${attempts}), retrying in ${waitMs / 1000}s...`);
      await sleep(waitMs);
    }
  }
  throw lastErr;
}

async function main() {
  const files = listFiles(ROOT).sort();
  console.log(`Uploading ${files.length} files...`);
  const deploymentFiles = [];
  for (const rel of files) {
    const buf = fs.readFileSync(path.join(ROOT, rel));
    const sha = createHash("sha1").update(buf).digest("hex");
    const res = await callToolWithRetry("upload_file", {
      teamId: TEAM_ID,
      xVercelDigest: sha,
      contentLength: buf.length,
      requestBody: buf.toString("base64"),
    });
    if (res?.error) throw new Error(`upload_file failed for ${rel}: ${JSON.stringify(res).slice(0, 300)}`);
    deploymentFiles.push({ file: rel, sha, size: buf.length });
  }
  console.log(`Uploaded ${deploymentFiles.length} files.`);

  const TARGET = process.env.TARGET === "production" ? "production" : "preview";
  console.log(`Creating ${TARGET} deployment...`);
  // NOTE: the Vercel API rejects target:"preview" (400: target should be
  // 'production', 'staging', or a custom environment identifier). A Preview
  // deployment is what you get when `target` is OMITTED from the body.
  const body = {
    name: "healthos",
    ...(TARGET === "production" ? { target: "production" } : {}),
    files: deploymentFiles,
    projectSettings: { framework: "nextjs" },
    project: PROJECT_ID,
  };
  const dep = await callTool("create_deployment", { teamId: TEAM_ID, requestBody: body });
  console.log(JSON.stringify(dep, null, 2).slice(0, 3000));
  const inner = dep?.result?.deployment || dep?.deployment || dep;
  console.log("deployment:", inner?.id);
  console.log("url:", inner?.url ? `https://${inner.url}` : "(see above)");
}

main().catch((e) => {
  console.error("DEPLOY FAILED:", e.message.slice(0, 1000));
  process.exit(1);
});
