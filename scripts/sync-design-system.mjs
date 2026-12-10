// HealthOS design-system sync.
// Source of truth: ~/workspace/design-system (registry + tokens).
// The registry's own index.ts states the adoption pattern: "Apps copy
// these files into their own tree (registry = source of truth, app copy
// = working copy)". A Git-linked Vercel build can only see files inside
// this repo, so the registry is VENDORED here — never edited in place.
// Re-run `npm run sync:design-system` after any registry change; the
// VERSION stamp records which registry snapshot this copy came from.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, "..");
const dsRoot = join(appRoot, "..", "design-system");

const files = [
  "tokens.css",
  "tokens-healthos.css",
  "components.css",
];
const registryDir = join(dsRoot, "registry");
const outDir = join(appRoot, "src", "components", "design-system");
mkdirSync(outDir, { recursive: true });

for (const f of files) {
  const src = join(dsRoot, f);
  if (!existsSync(src)) throw new Error(`Design-system source missing: ${src}`);
  cpSync(src, join(outDir, f));
}

// Registry components (all 19) + barrel.
for (const entry of ["cn.ts", "use-reduced-motion.ts", "number-ticker.tsx",
  "animated-circular-progress.tsx", "animated-list.tsx", "kpi-card.tsx",
  "chart-card.tsx", "data-table.tsx", "status-pill.tsx", "skeleton.tsx",
  "next-best-action.tsx", "sparkline.tsx", "bar-list.tsx", "dialog.tsx",
  "timeline.tsx", "calendar.tsx", "ai-recommendation.tsx", "toast.tsx",
  "action-menu.tsx", "index.ts"]) {
  const src = join(registryDir, entry);
  if (!existsSync(src)) throw new Error(`Registry source missing: ${src}`);
  cpSync(src, join(outDir, entry));
}

const stamp = {
  source: "~/workspace/design-system",
  syncedAt: new Date().toISOString(),
  note: "Vendored working copy — registry remains the source of truth. Re-run npm run sync:design-system to refresh.",
};
writeFileSync(join(outDir, "VERSION.json"), JSON.stringify(stamp, null, 2) + "\n");
const versionPath = join(appRoot, "VERSION.json");
const version = JSON.parse(readFileSync(versionPath, "utf8"));
version.designSystem.registryVersion = `synced-${stamp.syncedAt.slice(0, 10)}`;
writeFileSync(versionPath, JSON.stringify(version, null, 2) + "\n");
console.log(`Design system synced from ${dsRoot} (19 registry components + tokens).`);
