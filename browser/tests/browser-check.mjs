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
  // Plays to the end and again from the start, then seeks with the timeline and to the last frame. lastFrame
  // returns the source frame ID the capture ends on.
  const checkTransport = async (lastFrame) => {
    const state = () =>
      page.evaluate(() => {
        const t = document.querySelector("#timeline");
        return {
          at: Number(t.value) / Number(t.max),
          button: document.querySelector("#play").textContent,
        };
      });
    await page.click("#play");
    await page.waitForFunction(
      () => {
        const t = document.querySelector("#timeline");
        return (
          t.value === t.max &&
          document.querySelector("#play").textContent === "Play"
        );
      },
      null,
      { timeout: 60000 }
    );
    await page.click("#play");
    await page.waitForFunction(() => {
      const t = document.querySelector("#timeline");
      return (
        Number(t.value) < Number(t.max) / 2 &&
        document.querySelector("#play").textContent === "Pause"
      );
    });
    // Click the middle of the timeline while playing, holding the button across rendered frames as a person
    // does: the frames drawn meanwhile must not undo the click.
    const box = await page.locator("#timeline").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(500);
    const clicked = await state();
    assert.equal(clicked.button, "Play");
    assert.ok(Math.abs(clicked.at - 0.5) < 0.05, `timeline at ${clicked.at}`);
    await page.evaluate(() =>
      research.seek(Number(document.querySelector("#timeline").max))
    );
    assert.equal(await page.locator("#frame").textContent(), await lastFrame());
    assert.equal((await state()).at, 1);
  };
  await page.evaluate(() => research.seek(0.2));
  assert.equal(await page.locator("#frame").textContent(), "6");
  await checkTransport(async () => "11");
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
  // ECZ_FILE=/path/to/capture.ecz also checks local ECZ loading, from the file input and by drop.
  if (process.env.ECZ_FILE) {
    const eczLoaded = async () => {
      await page.waitForFunction(
        () =>
          // The mesh is added to the scene once the opened capture is ready.
          research.sdk?.mesh?.parent && research.sdk.player.duration > 0,
        null,
        { timeout: 60000 }
      );
      const end = await page.evaluate(() => research.sdk.player.duration);
      await page.evaluate((t) => research.seek(t), end * 0.75);
      assert.equal(await page.locator("#error").textContent(), "");
    };
    await page.setInputFiles("#eczFile", process.env.ECZ_FILE);
    await eczLoaded();
    await checkTransport(() =>
      page.evaluate(() => {
        const p = research.sdk.player;
        return String(
          p.originalFrameRange.start +
            Math.round(p.duration * p.originalFrameRate) -
            1
        );
      })
    );
    // Drop the file on the canvas: a File can't be put in a DataTransfer from outside the page, so stage it
    // in a detached file input.
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "dropSource";
      input.hidden = true;
      document.body.append(input);
    });
    const drop = async (path) => {
      await page.setInputFiles("#dropSource", path);
      await page.evaluate(() => {
        const data = new DataTransfer();
        data.items.add(document.querySelector("#dropSource").files[0]);
        const canvas = document.querySelector("#canvas");
        for (const type of ["dragenter", "dragover"])
          canvas.dispatchEvent(
            new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })
          );
        if (document.querySelector("#dropHint").hidden)
          throw Error("Drop hint not shown");
        const dropped = new DragEvent("drop", {
          dataTransfer: data,
          bubbles: true,
          cancelable: true,
        });
        canvas.dispatchEvent(dropped);
        if (!dropped.defaultPrevented) throw Error("Drop not handled");
        if (!document.querySelector("#dropHint").hidden)
          throw Error("Drop hint not hidden");
      });
    };
    await drop("../examples/points/frame_0000.ply");
    assert.match(await page.locator("#error").textContent(), /single \.ecz/);
    await drop(process.env.ECZ_FILE);
    await eczLoaded();
    await page.evaluate(() => document.querySelector("#dropSource").remove());
  }
  assert.deepEqual(errors, []);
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
    `Browser checks passed with ${backend}: three PLY kinds, seek/restart, camera calibration, two sample pages, transport` +
      (process.env.ECZ_FILE ? ", local ECZ file input and drop." : ".")
  );
} finally {
  await browser.close();
}
