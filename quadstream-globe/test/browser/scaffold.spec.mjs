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

test("rendering defaults and bounded neighborhood controls reset on reload", async ({ page }) => {
  const entry = process.env.GLOBE_BASE_PATH ?? "/migration/";
  await page.goto(entry + "?fixture=1");
  await page.locator("#settings-toggle").click();
  const quadtree = page.locator("#show-quadtree");
  const blendMode = page.locator("#quadtree-blend-mode");
  const toggle = page.locator("#focused-subdivisions");
  await expect(quadtree).toBeChecked();
  await expect(blendMode).toHaveValue("overlay");
  await expect(toggle).toBeChecked();
  await quadtree.uncheck();
  await expect(quadtree).not.toBeChecked();
  await blendMode.selectOption("source-over");
  await expect(blendMode).toHaveValue("source-over");
  const count = page.locator("#neighbor-count");
  await expect(count).toBeHidden();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await expect(count).toBeVisible();
  await expect(count).toHaveValue("5");
  await expect(count).toHaveAttribute("min", "1");
  await expect(count).toHaveAttribute("max", "20");
  await count.fill("20");
  await expect(page.locator("#neighbor-count-value")).toHaveText("20");
  await toggle.check();
  await expect(count).toBeHidden();
  await toggle.uncheck();
  await expect(count).toHaveValue("20");
  await page.reload();
  await page.locator("#settings-toggle").click();
  await expect(toggle).toBeChecked();
  await expect(count).toBeHidden();
  await toggle.uncheck();
  await expect(count).toHaveValue("5");
  await expect(quadtree).toBeChecked();
  await expect(blendMode).toHaveValue("overlay");
});

test("projection drop-down renders every projection and persists", async ({
  page,
}) => {
  const entry = process.env.GLOBE_BASE_PATH ?? "/migration/";
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(entry + "?fixture=1");
  const globe = page.locator("#globe");
  const select = page.locator("#projection");
  await expect(page.locator("#status")).toHaveAttribute("data-phase", "ready", {
    timeout: 60000,
  });
  await page.locator("#settings-toggle").click();
  await expect(select).toHaveValue("orthographic");
  await expect(globe).toHaveAttribute("data-projection", "orthographic");
  await expect(globe).toHaveAttribute("data-cone-mode", "analytic");
  for (const id of [
    "equal-earth",
    "natural-earth",
    "mercator",
    "equirectangular",
    "stereographic",
  ]) {
    await select.selectOption(id);
    await expect(globe).toHaveAttribute("data-projection", id);
    await expect(page.locator("#status")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    // Wheel zoom must keep working in every projection.
    const before = Number(await globe.getAttribute("data-scale"));
    await globe.hover();
    await page.mouse.wheel(0, -400);
    await expect
      .poll(async () => Number(await globe.getAttribute("data-scale")))
      .toBeGreaterThan(before);
  }
  await select.selectOption("mercator");
  await page.reload();
  await expect(globe).toHaveAttribute("data-projection", "mercator");
  await page.goto(entry + "?fixture=1&projection=equal-earth");
  await expect(globe).toHaveAttribute("data-projection", "equal-earth");
  expect(errors).toEqual([]);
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
  await page.locator("#settings-toggle").click();
  await page.locator("#focused-subdivisions").uncheck();
  await expect.poll(async () => (await focus()).states?.length).toBe(5);
  const neighborhood = (await focus()).states;
  expect(neighborhood[0]).toBe("48");
  await move(-98, 31, 8);
  await expect.poll(async () => (await focus()).states).toEqual(neighborhood);
  await page.locator("#neighbor-count").fill("1");
  await expect.poll(focus).toEqual({ country: "USA", state: "48" });
  await expect.poll(active).toEqual(["us-states", "us-counties-48"]);
  await page.locator("#focused-subdivisions").check();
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
