import { desktopRenderer } from "./desktop-renderer.mjs";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

// Production builds and the notice checker must see exactly the same inputs,
// including files eliminated by tree shaking. Keep paths relative to the plugin.
export function buildDesktopBundles({ write = true } = {}) {
  const options = {
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    bundle: true,
    minify: true,
    metafile: true,
    write,
  };
  return Promise.all([
    build({
      ...options,
      entryPoints: ["src/main.ts"],
      plugins: [desktopRenderer],
      external: ["obsidian", "electron"],
      platform: "browser",
      format: "cjs",
      target: "es2022",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      outfile: "dist/main.js",
      sourcemap: false,
    }),
    build({
      ...options,
      entryPoints: ["src/styles/index.css"],
      outfile: "dist/styles.css",
    }),
  ]);
}
