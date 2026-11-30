// Baut das Erweiterungs-Bundle und die drei Webview-Bundles.
import * as esbuild from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

const watch = process.argv.includes("--watch");

const base = {
  bundle: true,
  sourcemap: true,
  logLevel: "info",
  target: "es2022",
};

const builds = [
  {
    ...base,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    platform: "node",
    format: "cjs",
    external: ["vscode"],
  },
  ...["board", "ticket", "newticket"].map((name) => ({
    ...base,
    entryPoints: [`src/webview/${name}.ts`],
    outfile: `dist/webview/${name}.js`,
    platform: "browser",
    format: "iife",
  })),
];

mkdirSync("dist/webview", { recursive: true });
copyFileSync("src/webview/style.css", "dist/webview/style.css");

if (watch) {
  const contexts = await Promise.all(builds.map((options) => esbuild.context(options)));
  await Promise.all(contexts.map((context) => context.watch()));
  console.log("esbuild: beobachte Änderungen");
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)));
}
