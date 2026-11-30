import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "liquid-globe-package-"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (cmd, args, cwd = root) =>
  execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32" && cmd === npm,
  });
try {
  // Build through prepack rather than relying on a previous test's dist.
  rmSync(join(root, "dist"), { recursive: true, force: true });
  const packResult = JSON.parse(
    run(npm, ["pack", "--json", "--pack-destination", temp]),
  );
  const pack = Array.isArray(packResult)
    ? packResult[0]
    : Object.values(packResult)[0];
  const paths = pack.files.map((file) => file.path);
  for (const required of [
    "package.json",
    "README.md",
    "LICENSE",
    "CHANGELOG.md",
    "dist/index.js",
    "dist/index.d.ts",
    "dist/liquid-globe.umd.js",
    "dist/liquid-globe.umd.min.js",
    "bin/liquid-globe.mjs",
  ]) {
    assert(paths.includes(required), "missing packed file: " + required);
  }
  for (const path of paths) {
    assert(
      /^(package\.json|README\.md|LICENSE|CHANGELOG\.md|bin\/liquid-globe\.mjs|dist\/[\w.-]+\.(js|d\.ts)|dist\/liquid-globe\.umd(\.min)?\.js\.map)$/.test(
        path,
      ),
      "unexpected packed file: " + path,
    );
  }
  writeFileSync(
    join(temp, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  run(
    npm,
    [
      "install",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--package-lock=false",
      join(temp, pack.filename),
    ],
    temp,
  );
  const installed = JSON.parse(
    readFileSync(join(temp, "node_modules/liquid-globe/package.json"), "utf8"),
  );
  assert.equal(installed.license, "MIT");
  const sourcePackage = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  assert.equal(installed.name, "liquid-globe");
  assert.equal(installed.version, sourcePackage.version);
  const lock = JSON.parse(
    readFileSync(join(root, "package-lock.json"), "utf8"),
  );
  assert.equal(lock.name, installed.name);
  assert.equal(lock.version, installed.version);
  assert.equal(lock.packages[""].name, installed.name);
  assert.equal(lock.packages[""].version, installed.version);
  const readme = readFileSync(
    join(temp, "node_modules/liquid-globe/README.md"),
    "utf8",
  );
  assert.match(readme, /^# Liquid Globe\r?\n/);
  assert.match(readme, /npm install liquid-globe/);
  assert.doesNotMatch(readme, /This package is no longer maintained/);
  assert.equal(Object.keys(installed.dependencies ?? {}).length, 0);

  // UMD bundles: evaluate as classic scripts in a bare context (no module
  // system, no Node APIs) and check the `LiquidGlobe` global works.
  for (const file of ["liquid-globe.umd.js", "liquid-globe.umd.min.js"]) {
    const code = readFileSync(
      join(temp, "node_modules/liquid-globe/dist", file),
      "utf8",
    );
    assert.match(code, new RegExp(`liquid-globe v${installed.version} `));
    const context = createContext({
      console,
      performance,
      setTimeout,
      clearTimeout,
    });
    runInContext(code, context, { filename: file });
    const { LiquidGlobe } = context;
    assert.equal(typeof LiquidGlobe?.buildLiquidGlobe, "function", file);
    assert.equal(
      typeof LiquidGlobe?.buildSphericalLiquidGlobe,
      "function",
      file,
    );
    const square = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "square",
          properties: {},
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [-2, -2],
                [-2, 2],
                [2, 2],
                [2, -2],
                [-2, -2],
              ],
            ],
          },
        },
      ],
    };
    const dataset = await LiquidGlobe.buildSphericalLiquidGlobe(square, {
      maxLevel: 8,
    });
    const result = await dataset.query({ level: 7 });
    assert.equal(result.geojson.features.length, 1, file);
  }

  writeFileSync(
    join(temp, "consumer.ts"),
    `
import assert from 'node:assert/strict';
`.replace("import assert from 'node:assert/strict';", "") +
      `
import { buildLiquidGlobe, buildSphericalLiquidGlobe, exportPartitions,
  LiquidGlobeSession, LiquidGlobeLoader, fetchFromBundle, clipWindow, clipToWindow, filterSphericalFeatures } from 'liquid-globe';
import type { FeatureCollection, QueryResult } from 'liquid-globe';
const source: FeatureCollection = {type:'FeatureCollection', features:[
  {type:'Feature', id:'line', properties:{}, geometry:{type:'LineString',
    coordinates:[[0,0],[1,1],[2,2]]}}
]};
const planar: QueryResult = await (await buildLiquidGlobe(source, {maxLevel:8})).query({level:7});
if (planar.geojson.features.length !== 1) throw new Error('planar query failed');
const bundle = exportPartitions(await buildLiquidGlobe(source, {maxLevel:8}), {fileDepth:2});
const session = new LiquidGlobeSession(bundle.manifest);
const result = await new LiquidGlobeLoader(session, fetchFromBundle(bundle)).loadLatest({level:7});
if (!result.complete || result.geojson.features.length !== 1) throw new Error('partition query failed');
const spherical: QueryResult = await (await buildSphericalLiquidGlobe(source, {maxLevel:8})).query({level:7});
if (spherical.geojson.features.length !== 1) throw new Error('spherical query failed');
const polygon: FeatureCollection = {type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:{type:'Polygon',coordinates:[[[-2,-2],[-2,2],[2,2],[2,-2],[-2,-2]]]}}]};
const window = clipWindow(1,0,0,0.2);
if (filterSphericalFeatures(polygon, window).features.length !== 1 ||
    clipToWindow(polygon, window).geojson.features.length !== 1)
  throw new Error('spherical clip or cull failed');
`,
  );
  writeFileSync(
    join(temp, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        types: [],
      },
      files: ["consumer.ts"],
    }),
  );
  run(
    process.execPath,
    [resolve(root, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"],
    temp,
  );
  run(process.execPath, ["consumer.js"], temp);
  const cli = join(
    temp,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "liquid-globe.cmd" : "liquid-globe",
  );
  assert.match(
    execFileSync(cli, ["--help"], {
      cwd: temp,
      encoding: "utf8",
      shell: process.platform === "win32",
    }),
    /liquid-globe build/,
  );
  console.log(
    "Packed package: contents, MIT metadata, ESM, UMD, TypeScript, planar/progressive/spherical queries and installed CLI verified.",
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
