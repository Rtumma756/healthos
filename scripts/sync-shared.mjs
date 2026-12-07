// HealthOS shared-package sync.
// Source of truth: ~/workspace/shared/packages/{voice,genie}.
// Consumption rule (ARCHITECTURE-AND-REUSE-REPORT §1.3): consume the
// vendored packages — NEVER copy files by hand into app code. This script
// is the one sanctioned path: it vendors the packages into
// src/lib/@shared with a VERSION stamp, exactly as the estate's other
// apps do (see interview-prep lib/@shared). Phase 1 has no voice
// surfaces; the packages are vendored now so Phase 2 / Voice wire the
// canonical code, not a fork.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, "..");
const sharedRoot = join(appRoot, "..", "shared", "packages");

for (const pkg of ["voice", "genie"]) {
  const src = join(sharedRoot, pkg);
  if (!existsSync(src)) throw new Error(`Shared package missing: ${src}`);
  const dest = join(appRoot, "src", "lib", "@shared", pkg);
  mkdirSync(join(appRoot, "src", "lib", "@shared"), { recursive: true });
  cpSync(src, dest, { recursive: true });
  const pkgJson = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
  writeFileSync(join(dest, "VERSION.json"), JSON.stringify({
    package: pkgJson.name ?? `@shared/${pkg}`,
    version: pkgJson.version ?? "unknown",
    source: `~/workspace/shared/packages/${pkg}`,
    syncedAt: new Date().toISOString(),
    note: "Vendored by scripts/sync-shared.mjs — do not edit in place.",
  }, null, 2) + "\n");
  console.log(`@shared/${pkg} vendored (${pkgJson.version ?? "unversioned"}).`);
}
const versionPath = join(appRoot, "VERSION.json");
const version = JSON.parse(readFileSync(versionPath, "utf8"));
version.sharedPackages.voice = "vendored-" + new Date().toISOString().slice(0, 10);
version.sharedPackages.genie = "vendored-" + new Date().toISOString().slice(0, 10);
writeFileSync(versionPath, JSON.stringify(version, null, 2) + "\n");
