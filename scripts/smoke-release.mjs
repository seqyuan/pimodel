import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const repoRoot = path.resolve(new URL("..", import.meta.url).pathname);
const { packageName, tarballPath } = await buildAndPackRelease(repoRoot);
const tempDir = await mkdtemp(path.join(os.tmpdir(), "pimpo-release-smoke-"));
const configPath = path.join(tempDir, "models.json");
const server = createServer((request, response) => {
  if (request.url === "/v1/models") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      data: [
        {
          id: "smoke-model",
          owned_by: "smoke",
          context_window: 32000,
          max_output_tokens: 4096
        }
      ]
    }));
    return;
  }

  response.statusCode = 404;
  response.end("not found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") {
  throw new Error("failed to start smoke server");
}

try {
  await run("npm", ["install", "--no-package-lock", "--prefix", tempDir, tarballPath], tempDir);
  const packageRoot = resolveInstalledPackageRoot(tempDir, packageName);
  await run(process.execPath, [path.join(packageRoot, "pimpo.mjs"), "--version"], tempDir);
  await run(process.execPath, [path.join(packageRoot, "pimpo.mjs"), "--help"], tempDir);
  await run(process.execPath, [
    path.join(packageRoot, "pimpo.mjs"),
    "--base-url",
    `http://127.0.0.1:${address.port}`,
    "--api-key",
    "smoke-key",
    "--provider",
    "smoke",
    "--models",
    "all",
    "--config",
    configPath
  ], tempDir);

  const config = JSON.parse(await readFile(configPath, "utf8"));
  if (config.providers.smoke.models[0].contextWindow !== 32000) {
    throw new Error("smoke config did not preserve contextWindow");
  }
  if (config.providers.smoke.models[0].maxTokens !== 4096) {
    throw new Error("smoke config did not preserve maxTokens");
  }
} finally {
  server.close();
}

console.log(`release smoke passed using ${tarballPath}`);

async function buildAndPackRelease(cwd) {
  await run("corepack", ["pnpm", "release:build"], cwd);
  const releaseManifest = JSON.parse(await readFile(path.join(cwd, ".release", "npm", "package.json"), "utf8"));
  const tarballDir = path.join(cwd, ".release", "tarballs");
  await mkdir(tarballDir, { recursive: true });
  const tarballName = (await runWithStdout("npm", ["pack", "--pack-destination", tarballDir], path.join(cwd, ".release", "npm")))
    .trim()
    .split(/\r?\n/)
    .at(-1)
    ?.trim();
  if (!tarballName) {
    throw new Error("npm pack did not return a tarball name");
  }
  return {
    packageName: releaseManifest.name,
    tarballPath: path.join(tarballDir, tarballName)
  };
}

function resolveInstalledPackageRoot(tempDir, packageName) {
  const require = createRequire(path.join(tempDir, "release-smoke.mjs"));
  return path.dirname(require.resolve(`${packageName}/package.json`));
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

async function runWithStdout(bin, args, cwd) {
  let stdout = "";
  const exitCode = await new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      stdio: ["ignore", "pipe", "inherit"],
      env: process.env
    });
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      stdout += text;
      process.stdout.write(text);
    });
    child.once("exit", (code, signal) => {
      resolve(signal ? 1 : code ?? 0);
    });
  });

  if (exitCode !== 0) {
    throw new Error(`${bin} ${args.join(" ")} failed with exit code ${exitCode}`);
  }

  return stdout;
}
