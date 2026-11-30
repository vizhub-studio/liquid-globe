// Browser (UMD) bundles of the compiled ESM in dist/, exposing a
// `LiquidGlobe` global for <script> tags and CDN-based environments
// such as VizHub. Runs after `tsc` as part of `npm run build`.
import { readFileSync } from "node:fs";
import terser from "@rollup/plugin-terser";

const { version, homepage, license } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
);
const banner = `// liquid-globe v${version} ${homepage} ${license}`;

const output = (file, plugins = []) => ({
  input: "dist/index.js",
  output: {
    file,
    format: "umd",
    name: "LiquidGlobe",
    banner,
    sourcemap: true,
  },
  plugins,
});

export default [
  output("dist/liquid-globe.umd.js"),
  output("dist/liquid-globe.umd.min.js", [
    terser({ format: { preamble: banner } }),
  ]),
];
