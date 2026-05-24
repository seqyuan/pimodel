import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    cli: "src/cli.ts",
    core: "src/core.ts",
    extension: "src/extension.ts"
  },
  format: ["esm"],
  platform: "node",
  target: "es2022",
  outDir: "dist",
  splitting: false,
  sourcemap: false,
  dts: true,
  clean: true
});
