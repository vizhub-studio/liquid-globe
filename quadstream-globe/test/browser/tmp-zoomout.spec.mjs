import { test } from "@playwright/test";

test("tmp zoom-out flicker probe", async ({ page }) => {
  test.slow();
  page.on("console", (m) => {
    if (m.type() === "error" || m.type() === "warning")
      console.log("console", m.type(), m.text());
  });
  page.on("pageerror", (e) => console.log("pageerror", String(e)));
  await page.goto("/migration/?atlas=110m");
  await page.waitForFunction(
    () => document.querySelector("#status")?.dataset.phase === "ready",
    null,
    { timeout: 60000 },
  );
  const initial = Number(
    await page.locator("#globe").getAttribute("data-initial-scale"),
  );
  await page.evaluate(
    ({ rotation, scale }) => window.globeDebug.setView({ rotation, scale }),
    { rotation: [-78, -22, 0], scale: initial * 40 },
  );
  for (let i = 0; i < 4; i++) {
    await page.waitForTimeout(5000);
    const info = await page.locator("#globe").evaluate((el) => ({
      regional: JSON.parse(el.dataset.regionalLayers || "[]"),
      cache: JSON.parse(el.dataset.geometryCache || "{}"),
      status: document.querySelector("#status").dataset.phase,
    }));
    console.log("t", (i + 1) * 5, "s", JSON.stringify(info));
  }
});
