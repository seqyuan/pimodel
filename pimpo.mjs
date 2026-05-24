#!/usr/bin/env node
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const repoRoot = dirname(fileURLToPath(import.meta.url));
const result = spawnSync(process.execPath, [join(repoRoot, "dist", "cli.js"), ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: "inherit",
  env: process.env
});

process.exit(result.status ?? 0);
