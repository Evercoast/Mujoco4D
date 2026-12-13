import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const base = process.env.SAMPLE_URL || "http://127.0.0.1:4187/browser/";
// RENDERER=webgl checks the WebGL fallback; RENDERER=webgpu requires WebGPU. Headless Chrome usually has no
// hardware WebGPU adapter and falls back; to check WebGPU run headed, e.g.
// RENDERER=webgpu HEADED=1 CHROME_ARGS="--enable-unsafe-webgpu --enable-features=Vulkan".
const query = process.env.RENDERER ? `?renderer=${process.env.RENDERER}` : "";
const browser = await chromium.launch({
  headless: !process.env.HEADED,
  args: (process.env.CHROME_ARGS ?? "").split(" ").filter(Boolean),
  ...(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : {}),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base + query);
  await page.waitForFunction(() => window.research?.ready);
  const backend = await page.evaluate(() => research.backend);
  if (process.env.RENDERER)
    assert.equal(backend, process.env.RENDERER === "webgl" ? "webgl2" : "webgpu");
  await page
    .getByRole("button", { name: "Load sample sequence", exact: true })
    .click();
  await page.waitForFunction(
    () =>
      research.sequence && document.querySelector("#frame").textContent === "0"
  );
  await page.evaluate(() => research.seek(0.2));
  assert.equal(await page.locator("#frame").textContent(), "6");
  await page.evaluate(() => research.seek(0));
  assert.equal(await page.locator("#frame").textContent(), "0");
  await page.selectOption("#camera", "0");
  const metadata = await page.evaluate(() => research.metadata());
  assert.equal(metadata.source_frame_id, 0);
  assert.equal(metadata.renderer_backend, backend);
  assert.ok(metadata.camera.fx > 0);
  await mkdir("../output", { recursive: true });
  await page.screenshot({
    path: "../output/browser-workbench.png",
    fullPage: true,
  });
  for (const kind of ["points", "meshes"]) {
    await page.fill("#manifestUrl", `../examples/${kind}/sequence.json`);
    await page.click("#loadManifest");
    await page.waitForFunction(
      (k) =>
        research.sequence?.sourceUrl?.includes("/" + k + "/") &&
        document.querySelector("#frame").textContent === "0",
      kind
    );
    await page.evaluate(() => research.seek(0.1));
    assert.equal(await page.locator("#frame").textContent(), "3");
  }
  assert.deepEqual(errors, []);
  assert.equal(await page.locator("#error").textContent(), "");
  // Load an actual file set through the WASM filesystem, not only the embedded XML.
  const xml =
    '<mujoco><worldbody><camera name="test" pos="0 -3 1" xyaxes="1 0 0 0 0 1"/><geom type="box" size=".1 .1 .1"/></worldbody></mujoco>';
  await page.evaluate((xml) => {
    research.physics.loadFiles(
      [["model/scene.xml", new TextEncoder().encode(xml)]],
      "model/scene.xml"
    );
  }, xml);
  assert.equal(await page.evaluate(() => research.physics.model.ngeom), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    ),
    true
  );
  await page.goto(base + "camera.html" + query);
  await page.waitForFunction(() => window.research?.ready);
  assert.equal(await page.inputValue("#camera"), "0");
  console.log(
    `Browser checks passed with ${backend}: three PLY kinds, seek/restart, camera calibration, two sample pages.`
  );
} finally {
  await browser.close();
}
