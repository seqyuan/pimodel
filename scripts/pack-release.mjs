import { mkdir } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

const repoRoot = path.resolve(new URL("..", import.meta.url).pathname);
const releaseDir = path.join(repoRoot, ".release", "npm");
const tarballDir = path.join(repoRoot, ".release", "tarballs");

await run("corepack", ["pnpm", "release:build"], repoRoot);
await mkdir(tarballDir, { recursive: true });

const packOutput = await runWithStdout("npm", ["pack", "--pack-destination", tarballDir], releaseDir);
const tarballName = packOutput.trim().split(/\r?\n/).at(-1)?.trim();
if (!tarballName) {
  throw new Error("npm pack did not return a tarball name");
}

console.log(path.join(tarballDir, tarballName));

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
