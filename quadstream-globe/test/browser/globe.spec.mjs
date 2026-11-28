import { test, expect } from "@playwright/test";
import { registerGlobeSuite } from "../../../test/browser/globe-suite.mjs";

registerGlobeSuite(test, expect, {
  entry: process.env.GLOBE_BASE_PATH ?? "/migration/",
});

test("Vite subdivision sliders persist, enforce ordering and publish live thresholds", async ({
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
  await page.reload();
  await expect.poll(read).toEqual({ adm1: 2, adm2: 3.5 });
  await open();
  await expect(page.locator("#adm1-threshold")).toHaveValue("2");
  await expect(page.locator("#adm2-threshold")).toHaveValue("3.5");
});
