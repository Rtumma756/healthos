import { defineConfig } from "vitest/config";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// Load the repo .env (TEST_DATABASE_URL etc.) into process.env for tests.
// Vitest does not load .env into process.env by itself.
const envFile = join(__dirname, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)="?([^"\n]*)"?\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 60000,
    hookTimeout: 120000,
    // DB tests share one test database with throwaway orgs; run files
    // sequentially to avoid interleaved migrations/seeds.
    poolOptions: { forks: { singleFork: true } },
  },
});
