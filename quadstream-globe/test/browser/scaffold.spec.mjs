import { test, expect } from "@playwright/test";

test("production build boots under a non-root base path", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (
      response.status() >= 400 &&
      response.url().startsWith("http://127.0.0.1:4174/")
    ) {
      errors.push(response.url() + ": " + response.status());
    }
  });
  await page.goto(process.env.GLOBE_BASE_PATH ?? "/migration/");
  await expect(page).toHaveTitle("Quadstream Globe");
  await expect(
    page.getByRole("main", { name: "Quadstream Globe" }),
  ).toBeVisible();
  await expect(page.locator("#globe")).toBeVisible();
  await expect(page.locator("#status")).toHaveAttribute("data-phase", "ready", {
    timeout: 60000,
  });
  await expect
    .poll(() => page.locator("#globe").getAttribute("data-source-vertices"))
    .not.toBe("0");
  await page.waitForLoadState("load");
  expect(errors).toEqual([]);
});

test("GitHub source link stays accessible on desktop and mobile", async ({
  page,
  context,
}) => {
  const repository = "https://github.com/vizhub-studio/quadstream";
  await context.route(repository, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>GitHub</title>" }),
  );
  await page.goto(process.env.GLOBE_BASE_PATH ?? "/migration/");
  const link = page.getByRole("link", { name: "View source on GitHub" });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", repository);
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await link.focus();
  await expect(link).toBeFocused();
  const popupPromise = page.waitForEvent("popup");
  await link.press("Enter");
  const popup = await popupPromise;
  await expect(popup).toHaveURL(repository);
  await popup.close();

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(link).toBeInViewport();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(link).toBeInViewport();
});

test("all settings reset on reload and ignore old storage", async ({ page }) => {
  const entry = process.env.GLOBE_BASE_PATH ?? "/migration/";
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(entry + "?fixture=1");
  const quadtree = page.locator("#show-quadtree");
  const blendMode = page.locator("#quadtree-blend-mode");
  const focus = page.locator("#focused-subdivisions");
  const smooth = page.locator("#smooth");
  const sliders = [
    ["adm1-threshold", "3", "4"],
    ["adm2-threshold", "6", "8"],
    ["nav-response", "300", "500"],
    ["nav-damping", "1", "1.5"],
    ["nav-zoom", "1", "2"],
    ["nav-fly-pan", "600", "800"],
    ["nav-fly-zoom", "1", "2"],
    ["nav-drag", "5", "7"],
  ];
  const openSettings = async () => {
    await page.locator("#settings-toggle").click();
    await page.locator("#navigation summary").click();
  };
  const assertDefaults = async () => {
    await expect(quadtree).toBeChecked();
    await expect(blendMode).toHaveValue("overlay");
    await expect(focus).toBeChecked();
    await expect(smooth).toBeChecked();
    for (const [id, value] of sliders)
      await expect(page.locator("#" + id)).toHaveValue(value);
  };
  await openSettings();
  await assertDefaults();
  await quadtree.uncheck();
  await blendMode.selectOption("source-over");
  await focus.uncheck();
  await smooth.uncheck();
  for (const [id, , value] of sliders) {
    const control = page.locator("#" + id);
    await control.fill(value);
    await expect(control).toHaveValue(value);
  }
  await expect(quadtree).not.toBeChecked();
  await expect(blendMode).toHaveValue("source-over");
  await expect(focus).not.toBeChecked();
  await expect(smooth).not.toBeChecked();
  expect(await page.evaluate(() => localStorage.length)).toBe(0);

  // Preferences left behind by older versions must not affect a fresh load.
  const stale = {
    "quadstream-globe-nav": '{"smooth":false,"response":500,"flyZoom":2}',
    "quadstream-globe-subdivision-thresholds": '{"adm1":4,"adm2":8}',
    "quadstream-globe-focused-subdivisions": "false",
  };
  await page.evaluate((entries) => {
    for (const [key, value] of Object.entries(entries))
      localStorage.setItem(key, value);
  }, stale);
  await page.reload();
  await openSettings();
  await assertDefaults();
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual(stale);
});

test("explicit URL overrides still apply to a fresh page", async ({ page }) => {
  const entry = process.env.GLOBE_BASE_PATH ?? "/migration/";
  await page.goto(entry + "?fixture=1&smooth=0&focused=0");
  await page.locator("#settings-toggle").click();
  await page.locator("#navigation summary").click();
  await expect(page.locator("#smooth")).not.toBeChecked();
  await expect(page.locator("#focused-subdivisions")).not.toBeChecked();
  await page.goto(entry + "?fixture=1&smooth=1&focused=1");
  await page.locator("#settings-toggle").click();
  await page.locator("#navigation summary").click();
  await expect(page.locator("#smooth")).toBeChecked();
  await expect(page.locator("#focused-subdivisions")).toBeChecked();
});

test("focused navigation admits only the selected US state county mesh", async ({
  page,
}) => {
  const entry = process.env.GLOBE_BASE_PATH ?? "/migration/";
  await page.goto(entry + "?international=0");
  const globe = page.locator("#globe");
  await expect(page.locator("#status")).toHaveAttribute("data-phase", "ready", {
    timeout: 60000,
  });
  const move = (lon, lat, zoom) =>
    page.evaluate(
      ({ lon, lat, zoom }) => {
        const scale =
          Number(document.querySelector("#globe").dataset.initialScale) * zoom;
        globalThis.globeDebug.setView({ rotation: [-lon, -lat, 0], scale });
      },
      { lon, lat, zoom },
    );
  const focus = () =>
    globe.evaluate((el) => JSON.parse(el.dataset.subdivisionFocus));
  const active = () =>
    globe.evaluate((el) =>
      JSON.parse(el.dataset.regionalLayers)
        .filter((layer) => layer.active)
        .map((layer) => layer.id),
    );
  const downloads = () =>
    page.evaluate(() => globalThis.globeDebug.cacheStats().downloads.byUrl);
  await move(-100, 55, 8);
  await expect.poll(focus).toEqual({ country: "CAN" });
  expect(await active()).toEqual([]);
  expect(
    Object.keys(await downloads()).filter((url) =>
      /states-10m|counties-10m/.test(url),
    ),
  ).toEqual([]);
  await move(-99, 31, 8);
  await expect
    .poll(focus, { timeout: 60000 })
    .toEqual({ country: "USA", state: "48" });
  await expect.poll(active).toEqual(["us-states", "us-counties-48"]);
  await move(-120, 37, 8);
  await expect.poll(active).toEqual(["us-states", "us-counties-06"]);
  const countyDownloads = Object.entries(await downloads()).filter(([url]) =>
    url.includes("counties-10m"),
  );
  expect(countyDownloads).toHaveLength(1);
  expect(countyDownloads[0][1]).toBe(1);
  await move(-100, 55, 8);
  await expect.poll(active).toEqual([]);
});
