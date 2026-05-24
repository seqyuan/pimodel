import path from "node:path";
import { spawn } from "node:child_process";

const repoRoot = path.resolve(new URL("..", import.meta.url).pathname);
const withSmoke = process.argv.includes("--with-smoke") || process.env.PIMPO_PREFLIGHT_SMOKE === "1";

const steps = [
  {
    name: "Typecheck",
    bin: "corepack",
    args: ["pnpm", "typecheck"]
  },
  {
    name: "Tests",
    bin: "corepack",
    args: ["pnpm", "test"]
  },
  {
    name: "Release artifact build",
    bin: "corepack",
    args: ["pnpm", "release:build"]
  }
];

if (withSmoke) {
  steps.push({
    name: "Release smoke",
    bin: "corepack",
    args: ["pnpm", "release:smoke"]
  });
}

const results = [];

for (const step of steps) {
  const startedAt = Date.now();
  console.log(`\n==> ${step.name}`);
  console.log(`$ ${step.bin} ${step.args.join(" ")}`);

  try {
    await run(step.bin, step.args, repoRoot);
    results.push({ name: step.name, status: "passed", durationMs: Date.now() - startedAt });
  } catch (error) {
    results.push({
      name: step.name,
      status: "failed",
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error)
    });
    printSummary(results, withSmoke);
    process.exitCode = 1;
    process.exit();
  }
}

printSummary(results, withSmoke);
console.log("\nrelease preflight passed");

function printSummary(results, smokeEnabled) {
  console.log("\nPreflight summary:");
  for (const result of results) {
    const duration = (result.durationMs / 1000).toFixed(1);
    if (result.status === "passed") {
      console.log(`- PASS  ${result.name} (${duration}s)`);
    } else {
      console.log(`- FAIL  ${result.name} (${duration}s)`);
      if (result.error) {
        console.log(`  reason: ${result.error}`);
      }
    }
  }
  if (!smokeEnabled) {
    console.log("- SKIP  Release smoke (run with --with-smoke or PIMPO_PREFLIGHT_SMOKE=1)");
  }
}

async function run(bin, args, cwd) {
  const exitCode = await new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      stdio: "inherit",
      env: process.env
    });
    child.once("exit", (code, signal) => {
      resolve(signal ? 1 : code ?? 0);
    });
  });

  if (exitCode !== 0) {
    throw new Error(`${bin} ${args.join(" ")} failed with exit code ${exitCode}`);
  }
}
