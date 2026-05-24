import { defineConfig, type Options } from "tsup";

const releaseBuildOptions = {
  format: ["esm"],
  platform: "node",
  target: "es2022",
  outDir: ".release/npm/dist",
  splitting: false,
  sourcemap: false,
  dts: false,
  clean: true,
  minify: true,
  minifyWhitespace: true,
  minifyIdentifiers: true,
  minifySyntax: true,
  keepNames: false,
  esbuildOptions(options) {
    options.legalComments = "none";
    options.keepNames = false;
    options.drop = ["debugger"];
  }
} satisfies Options;

export default defineConfig({
  ...releaseBuildOptions,
  entry: {
    cli: "src/cli.ts",
    core: "src/core.ts",
    extension: "src/extension.ts"
  }
});
