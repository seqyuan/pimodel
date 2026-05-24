import { chmodSync } from "node:fs";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

const repoRoot = path.resolve(new URL("..", import.meta.url).pathname);
const releaseDir = path.join(repoRoot, ".release", "npm");
const rootManifest = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
const publishedName = process.env.PIMPO_NPM_PACKAGE?.trim() || rootManifest.name;

await rm(releaseDir, { recursive: true, force: true });
await mkdir(releaseDir, { recursive: true });

await run("corepack", ["pnpm", "exec", "tsup", "--config", "tsup.release.config.ts"], repoRoot);

const releaseManifest = {
  name: publishedName,
  version: rootManifest.version,
  description: rootManifest.description,
  private: false,
  type: "module",
  license: rootManifest.license,
  files: ["dist/", "extensions/", "pimpo.mjs", "README.md", "LICENSE", "CHANGELOG.md"],
  bin: {
    pimpo: "./pimpo.mjs"
  },
  exports: {
    ".": {
      import: "./dist/core.js"
    },
    "./extension": {
      import: "./dist/extension.js"
    },
    "./package.json": {
      default: "./package.json"
    }
  },
  pi: {
    extensions: ["./extensions/pimpo.js"]
  },
  engines: rootManifest.engines,
  keywords: rootManifest.keywords
};

await writeFile(path.join(releaseDir, "package.json"), `${JSON.stringify(releaseManifest, null, 2)}\n`, "utf8");
await writeFile(
  path.join(releaseDir, "pimpo.mjs"),
  `#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const packageRoot = dirname(fileURLToPath(import.meta.url));
const result = spawnSync(process.execPath, [join(packageRoot, "dist", "cli.js"), ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: "inherit",
  env: process.env
});
process.exit(result.status ?? 0);
`,
  "utf8"
);
chmodSync(path.join(releaseDir, "pimpo.mjs"), 0o755);

await mkdir(path.join(releaseDir, "extensions"), { recursive: true });
await writeFile(
  path.join(releaseDir, "extensions", "pimpo.js"),
  `export { default } from "../dist/extension.js";
`,
  "utf8"
);

await cp(path.join(repoRoot, "README.md"), path.join(releaseDir, "README.md"));
await cp(path.join(repoRoot, "LICENSE"), path.join(releaseDir, "LICENSE"));
await cp(path.join(repoRoot, "CHANGELOG.md"), path.join(releaseDir, "CHANGELOG.md"));

await verifyReleaseArtifact();
console.log(`release artifact ready at ${releaseDir}`);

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

async function verifyReleaseArtifact() {
  const files = await listFiles(releaseDir);
  const disallowedFiles = files.filter((file) => {
    return (
      /\.(?:map|tsx?)$/i.test(file) ||
      /(^|\/)(?:src|test|tests|__tests__)\//i.test(file) ||
      /(?:^|\/).+\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file)
    );
  });

  if (disallowedFiles.length > 0) {
    throw new Error(`release artifact includes source-like files: ${disallowedFiles.join(", ")}`);
  }
}

async function listFiles(dir, baseDir = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(absolutePath, baseDir)));
      continue;
    }
    if (entry.isFile()) {
      files.push(path.relative(baseDir, absolutePath).split(path.sep).join("/"));
    }
  }

  return files;
}
