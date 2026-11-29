import { test, expect } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { registerGlobeSuite } from "../../../test/browser/globe-suite.mjs";

const entry = process.env.GLOBE_BASE_PATH ?? "/migration/";

registerGlobeSuite(test, expect, { entry });

// International source data is generated locally and ignored by Git. Tests
// that exercise real subdivisions skip when the selected country is absent.
const regionalDir = fileURLToPath(
  new URL("../../../examples/globe/regional-data/", import.meta.url),
);
function localRegion(id) {
  const catalogPath = regionalDir + "catalog.json";
  if (!existsSync(catalogPath)) return null;
  const catalog = JSON.parse(readFileSync(catalogPath, "utf8"));
  const record = catalog.records.find((row) => row.id === id);
  return record && existsSync(regionalDir + record.file) ? record : null;
}
async function openGlobe(page) {
  await page.waitForFunction(
    () =>
      document.querySelector("#status").dataset.phase === "ready" &&
      document.querySelector("#globe").dataset.mode === "quadstream",
    null,
    { timeout: 60000 },
  );
}
async function centerOn(page, rotation, zoom) {
  await page.evaluate(
    ({ rotation, zoom }) => {
      const initial = Number(
        document.querySelector("#globe").dataset.initialScale,
      );
      globalThis.globeDebug.setView({ rotation, scale: initial * zoom });
    },
    { rotation, zoom },
  );
  return page.locator("#globe");
}
const layerPhase = (page, id) =>
  page.locator("#globe").evaluate((el, id) => {
    const layers = JSON.parse(el.dataset.regionalLayers || "[]");
    return layers.find((layer) => layer.id === id)?.phase ?? null;
  }, id);
const regionalStats = (page) =>
  page.locator("#globe").evaluate((el) => {
    const cache = JSON.parse(el.dataset.geometryCache || "{}");
    return { regional: cache.regional, downloads: cache.downloads };
  });

test("Vite subdivision sliders enforce ordering, publish live thresholds and reset on reload", async ({
  page,
}) => {
  const entry = process.env.GLOBE_BASE_PATH ?? "/migration/";
  const url = entry + "?fixture=1";
  const canvas = page.locator("#globe");
  const read = async () =>
    JSON.parse(await canvas.getAttribute("data-subdivision-thresholds"));
  const open = async () => {
    if (await page.locator("#panel").isHidden())
      await page.locator("#settings-toggle").click();
  };
  const change = (id, value) =>
    page.locator("#" + id).evaluate((input, v) => {
      input.value = String(v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, value);
  await page.goto(url);
  await expect(canvas).toHaveAttribute(
    "data-subdivision-thresholds",
    '{"adm1":3,"adm2":6}',
  );
  await open();
  await expect(page.locator("#adm1-threshold")).toHaveValue("3");
  await expect(page.locator("#adm2-threshold")).toHaveValue("6");
  await change("adm1-threshold", 4.5);
  await change("adm2-threshold", 9.5);
  await expect.poll(read).toEqual({ adm1: 4.5, adm2: 9.5 });
  await expect(page.locator("#adm1-threshold-value")).toHaveText("4.5×");
  await expect(page.locator("#adm2-threshold-value")).toHaveText("9.5×");
  await change("adm1-threshold", 12);
  await expect.poll(read).toEqual({ adm1: 12, adm2: 12 });
  await expect(page.locator("#adm2-threshold")).toHaveAttribute("min", "12");
  await expect(page.locator("#adm2-threshold")).toHaveValue("12");
  await change("adm1-threshold", 2);
  await change("adm2-threshold", 3.5);
  await expect.poll(read).toEqual({ adm1: 2, adm2: 3.5 });
  // Thresholds are not persisted: a reload starts from the defaults again.
  await page.reload();
  await expect.poll(read).toEqual({ adm1: 3, adm2: 6 });
  await open();
  await expect(page.locator("#adm1-threshold")).toHaveValue("3");
  await expect(page.locator("#adm2-threshold")).toHaveValue("6");
});

test("local ADM1 geometry that exceeds the default resolution still renders", async ({
  page,
}) => {
  test.skip(!localRegion("che-adm1"), "local CHE regional data not present");
  test.setTimeout(180000);
  await page.goto(entry);
  await openGlobe(page);
  const globe = await centerOn(page, [-8.2, -46.8, 0], 8);
  await expect(globe).toHaveAttribute("data-subdivision-focus", /CHE/);
  await expect
    .poll(() => layerPhase(page, "che-adm1"), { timeout: 120000 })
    .toBe("ready");
  const { regional } = await regionalStats(page);
  expect(regional.renderedLayers).toBeGreaterThan(0);
  expect(regional.failedLayers).toBe(0);
  expect(regional.builds).toBeGreaterThan(0);
});

test("oversized Canada ADM1 downloads once through the reservation handoff", async ({
  page,
}) => {
  test.skip(!localRegion("can-adm1"), "local CAN regional data not present");
  test.setTimeout(300000);
  await page.goto(entry);
  await openGlobe(page);
  const globe = await centerOn(page, [100, -60, 0], 6);
  await expect(globe).toHaveAttribute("data-subdivision-focus", /CAN/);
  await expect
    .poll(() => layerPhase(page, "can-adm1"), { timeout: 120000 + 120000 })
    .toBe("ready");
  const { regional, downloads } = await regionalStats(page);
  expect(regional.renderedLayers).toBeGreaterThan(0);
  expect(regional.failedLayers).toBe(0);
  expect(regional.builds).toBeGreaterThan(0);
  // The oversized source cannot be LRU-retained, but the reservation must
  // hand it to the regional worker without a second download.
  const canUrl = Object.keys(downloads.byUrl).find((url) =>
    /can-adm1-/.test(url),
  );
  expect(canUrl).toBeTruthy();
  expect(downloads.byUrl[canUrl]).toBe(1);
});
