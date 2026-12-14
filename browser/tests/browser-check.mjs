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
  const errors = [],
    unsorted = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The WebSDK warns when captures' splats aren't sorted together because their players don't share a render
  // system.
  page.on("console", (m) => {
    if (/not sorted together/.test(m.text())) unsorted.push(m.text());
  });
  await page.goto(base + query);
  await page.waitForFunction(() => window.research?.ready);
  const backend = await page.evaluate(() => research.backend);
  if (process.env.RENDERER)
    assert.equal(backend, process.env.RENDERER === "webgl" ? "webgl2" : "webgpu");
  // Waits until the scene holds n captures, all loaded and the dialog closed.
  const sceneHas = (n) =>
    page.waitForFunction(
      (n) =>
        research.assets.length === n &&
        !research.busy &&
        !document.querySelector("#addDialog").open &&
        !document.querySelector("#addError").textContent,
      n,
      { timeout: 60000 }
    );
  const openDialog = () =>
    page.getByRole("button", { name: "Add capture…" }).click();
  const addUrl = async (url) => {
    await openDialog();
    await page.fill("#assetUrl", url);
    await page.getByRole("button", { name: "Add from URL" }).click();
  };
  const addFiles = async (paths) => {
    await openDialog();
    await page.setInputFiles("#assetFiles", paths);
  };
  const removeAll = async () => {
    for (const name of await page.evaluate(() =>
      research.assets.map((a) => a.name)
    ))
      await page
        .getByRole("button", { name: "Remove " + name, exact: true })
        .click();
    await page.waitForFunction(() => research.assets.length === 0);
  };
  await openDialog();
  await page.getByRole("button", { name: "Add sample sequence" }).click();
  await sceneHas(1);
  assert.equal(await page.locator("#frame").textContent(), "0");
  // Plays to the end and again from the start, then seeks with the timeline and to the last frame. lastFrame
  // returns the source frame ID the selected capture ends on.
  const checkTransport = async (lastFrame) => {
    const state = () =>
      page.evaluate(() => {
        const t = document.querySelector("#timeline");
        return {
          at: Number(t.value) / Number(t.max),
          button: document.querySelector("#play").getAttribute("aria-label"),
        };
      });
    await page.click("#play");
    await page.waitForFunction(
      () => {
        const t = document.querySelector("#timeline");
        // Compared as numbers: the slider normalizes how its value is written.
        return (
          Math.abs(Number(t.value) - Number(t.max)) < 1e-9 &&
          document.querySelector("#play").getAttribute("aria-label") === "Play"
        );
      },
      null,
      { timeout: 60000 }
    );
    assert.equal(await page.locator("#frame").textContent(), await lastFrame());
    // Play again from the end: it goes back to the start and plays. A short capture can play to the end again
    // between two polls, so record what happens in the page.
    await page.evaluate(() => {
      const t = document.querySelector("#timeline"),
        play = document.querySelector("#play"),
        seen = (window.restart = { start: false, played: false });
      new MutationObserver(
        () => (seen.played ||= play.getAttribute("aria-label") === "Pause")
      ).observe(play, { attributes: true });
      const tick = () => {
        seen.start ||= Number(t.value) < Number(t.max) / 2;
        if (!(seen.start && seen.played)) requestAnimationFrame(tick);
      };
      tick();
    });
    await page.click("#play");
    await page.waitForFunction(() => restart.start && restart.played);
    // Click the middle of the timeline, while playing unless a short capture has ended, holding the button
    // across rendered frames as a person does: the frames drawn meanwhile must not undo the click.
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
    assert.ok(Math.abs((await state()).at - 1) < 1e-9);
  };
  // With Loop on, playback goes from the end back to the start and keeps playing; with it off it stops at
  // the end.
  const checkLoop = async () => {
    const loop = page.getByRole("button", { name: "Loop", exact: true });
    await loop.click();
    assert.equal(await loop.getAttribute("aria-pressed"), "true");
    await page.evaluate(() => {
      const t = document.querySelector("#timeline"),
        seen = (window.looped = { end: false, wrapped: false });
      const tick = () => {
        const at = Number(t.value) / Number(t.max);
        seen.end ||= at > 0.9;
        seen.wrapped ||=
          seen.end &&
          at < 0.5 &&
          document.querySelector("#play").getAttribute("aria-label") === "Pause";
        if (!seen.wrapped) requestAnimationFrame(tick);
      };
      tick();
    });
    await page.evaluate(() => research.seek(0));
    await page.click("#play");
    await page.waitForFunction(() => looped.wrapped, null, { timeout: 60000 });
    await loop.click();
    assert.equal(await loop.getAttribute("aria-pressed"), "false");
    await page.waitForFunction(
      () => {
        const t = document.querySelector("#timeline");
        return (
          Math.abs(Number(t.value) - Number(t.max)) < 1e-9 &&
          document.querySelector("#play").getAttribute("aria-label") === "Play"
        );
      },
      null,
      { timeout: 60000 }
    );
  };
  await page.evaluate(() => research.seek(0.2));
  assert.equal(await page.locator("#frame").textContent(), "6");
  await checkTransport(async () => "11");
  await checkLoop();
  await page.evaluate(() => research.seek(0));
  assert.equal(await page.locator("#frame").textContent(), "0");
  await page.selectOption("#camera", "0");
  const metadata = await page.evaluate(() => research.metadata());
  assert.equal(metadata.source_frame_id, 0);
  assert.equal(metadata.renderer_backend, backend);
  assert.equal(metadata.captures.length, 1);
  assert.ok(metadata.camera.fx > 0);
  await mkdir("../output", { recursive: true });
  await page.screenshot({
    path: "../output/browser-workbench.png",
    fullPage: true,
  });
  await page.selectOption("#camera", "orbit");
  // Several captures in the scene graph: manifests by URL, and frame files chosen together as one sequence.
  await removeAll();
  for (const kind of ["points", "meshes"])
    await addUrl(`../examples/${kind}/sequence.json`);
  await sceneHas(2);
  const frames = Array.from(
    { length: 12 },
    (_, i) => `../examples/points/frame_${String(i).padStart(4, "0")}.ply`
  );
  await addFiles(frames);
  await sceneHas(3);
  assert.deepEqual(
    await page.evaluate(() =>
      research.assets.map((a) => [a.name, a.kind, a.duration])
    ),
    [
      ["points/sequence.json", "ply", 0.4],
      ["meshes/sequence.json", "ply", 0.4],
      ["frame_0000.ply (12 frames)", "ply", 0.4],
    ]
  );
  await page.evaluate(() => research.seek(0.1));
  for (const name of ["points/sequence.json", "meshes/sequence.json"]) {
    await page.getByRole("button", { name, exact: false }).first().click();
    assert.equal(await page.evaluate(() => research.selected.name), name);
    assert.equal(await page.locator("#frame").textContent(), "3");
    assert.equal(await page.locator("#placementTarget").textContent(), name);
  }
  // Placement belongs to the selected capture.
  await page.fill("#tx", "2");
  await page.dispatchEvent("#tx", "change");
  assert.deepEqual(
    await page.evaluate(() => research.assets.map((a) => a.node.position.x)),
    [0, 2, 0]
  );
  await page.fill("#rx", "90");
  await page.dispatchEvent("#rx", "change");
  assert.ok(
    Math.abs(
      (await page.evaluate(() => research.selected.node.rotation.x)) -
        Math.PI / 2
    ) < 1e-9
  );
  await page.fill("#rx", "0");
  await page.dispatchEvent("#rx", "change");
  // The gizmo is on the selected capture. Drag its X handle with the mouse: the capture moves or scales, the
  // fields follow, and the view doesn't orbit meanwhile.
  assert.equal(
    await page.evaluate(() => research.gizmo.object === research.selected.node),
    true
  );
  // The default view: the model camera chosen earlier left the orbit view where that camera was.
  await page.evaluate(() => {
    research.camera.position.set(3, -5, 2.5);
    research.orbit.target.set(0, 0, 1);
    research.orbit.update();
  });
  // Lets frames render, which places the camera and the gizmo's handles for its mode.
  const nextFrames = () =>
    page.evaluate(
      () =>
        new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    );
  const dragGizmo = async () => {
    await nextFrames();
    // Where the gizmo's X handle is on screen, and which way +X points there. The handles are sized from
    // their distance to the camera, as TransformControls does.
    const [from, to] = await page.evaluate(() => {
      const { camera, renderer, gizmo, selected } = research;
      const origin = selected.node.getWorldPosition(selected.node.position.clone()),
        factor =
          (origin.distanceTo(camera.position) *
            Math.min((1.9 * Math.tan((Math.PI * camera.fov) / 360)) / camera.zoom, 7) *
            gizmo.size) /
          4,
        rect = renderer.domElement.getBoundingClientRect();
      const screen = (d) => {
        const p = origin.clone().add(origin.clone().set(d * factor, 0, 0)).project(camera);
        return [rect.left + ((p.x + 1) / 2) * rect.width, rect.top + ((1 - p.y) / 2) * rect.height];
      };
      const a = screen(0.4),
        b = screen(0.6),
        length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [a, [a[0] + ((b[0] - a[0]) / length) * 60, a[1] + ((b[1] - a[1]) / length) * 60]];
    });
    const view = await page.evaluate(() => research.camera.position.toArray());
    await page.mouse.move(...from);
    const hover = await page.evaluate(
      ([x, y]) => [research.gizmo.axis, document.elementFromPoint(x, y)?.id],
      from
    );
    assert.deepEqual(hover, ["X", "canvas"], `gizmo handle at ${from}`);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    await page.mouse.up();
    // OrbitControls recomputes the position each frame, so allow rounding.
    const after = await page.evaluate(() => research.camera.position.toArray());
    assert.ok(
      after.every((v, i) => Math.abs(v - view[i]) < 1e-6),
      `view orbited during the drag: ${view} -> ${after}`
    );
  };
  await dragGizmo();
  const moved = await page.evaluate(() => research.selected.node.position.x);
  assert.ok(moved > 2.05, `gizmo moved the capture to x=${moved}`);
  assert.equal(Number(await page.inputValue("#tx")), +moved.toFixed(6));
  await page.keyboard.press("r");
  assert.equal(await page.evaluate(() => research.gizmo.mode), "scale");
  await dragGizmo();
  const scale = await page.evaluate(() => research.selected.node.scale.toArray());
  assert.ok(scale[0] > 1.01, `gizmo scaled the capture to ${scale}`);
  assert.deepEqual(scale, [scale[0], scale[0], scale[0]]);
  assert.equal(Number(await page.inputValue("#scale")), +scale[0].toFixed(6));
  await page.getByRole("button", { name: "Move", exact: true }).click();
  assert.equal(await page.evaluate(() => research.gizmo.mode), "translate");
  // Deselect, which hides the gizmo, by clicking the selected capture again and with Escape.
  const deselected = async () => {
    assert.equal(await page.evaluate(() => research.selected), null);
    assert.equal(await page.evaluate(() => research.gizmo.object ?? null), null);
    assert.equal(await page.locator("#placement").evaluate((f) => f.disabled), true);
    assert.equal(await page.locator("#frame").textContent(), "—");
  };
  const meshesNode = page.locator('.node-name[title="meshes/sequence.json"]');
  assert.equal(await meshesNode.getAttribute("aria-pressed"), "true");
  await meshesNode.click();
  await deselected();
  assert.equal(await meshesNode.getAttribute("aria-pressed"), "false");
  await meshesNode.click();
  assert.equal(
    await page.evaluate(() => research.gizmo.object === research.selected.node),
    true
  );
  await page.locator("#canvas").focus();
  await page.keyboard.press("Escape");
  await deselected();
  await meshesNode.click();
  await page
    .getByRole("checkbox", { name: "Show meshes/sequence.json", exact: true })
    .uncheck();
  assert.equal(await page.evaluate(() => research.assets[1].node.visible), false);
  await page
    .getByRole("button", { name: "Remove meshes/sequence.json", exact: true })
    .click();
  assert.equal(await page.evaluate(() => research.assets.length), 2);
  // Errors stay in the dialog until it's closed.
  await addUrl("ftp://example.com/capture.ecz");
  assert.match(await page.locator("#addError").textContent(), /HTTP\(S\)/);
  assert.equal(await page.locator("#addDialog").evaluate((d) => d.open), true);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    ),
    true
  );
  await page.getByRole("button", { name: "Close" }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await removeAll();
  await page.waitForFunction(
    () => document.querySelector("#status").textContent === "Add a capture"
  );
  errors.length = 0;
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
  // ECZ_FILE=/path/to/capture.ecz also checks ECZ captures: chosen in the dialog, dropped on the window and on
  // the open dialog, two at once, and with a longer PLY sequence.
  if (process.env.ECZ_FILE) {
    const eczLastFrame = () =>
      page.evaluate(() => {
        const p = research.sdk.player;
        return String(
          p.originalFrameRange.start +
            Math.round(p.duration * p.originalFrameRate) -
            1
        );
      });
    const eczName = process.env.ECZ_FILE.split(/[\\/]/).pop();
    await addFiles(process.env.ECZ_FILE);
    await sceneHas(1);
    await checkTransport(eczLastFrame);
    await checkLoop();
    // Drop files: a File can't be put in a DataTransfer from outside the page, so stage it in a detached input.
    // hint names a function that says whether the drop hint for the target shows.
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "dropSource";
      input.hidden = true;
      document.body.append(input);
      window.overlayShown = () => !document.querySelector("#dropHint").hidden;
      window.zoneShown = () =>
        document.querySelector("#dropZone").classList.contains("active");
    });
    const dropOn = async (path, target, hint) => {
      await page.setInputFiles("#dropSource", path);
      await page.evaluate(
        ([target, hint]) => {
          const data = new DataTransfer();
          data.items.add(document.querySelector("#dropSource").files[0]);
          const element = document.querySelector(target);
          for (const type of ["dragenter", "dragover"])
            element.dispatchEvent(
              new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true })
            );
          if (!window[hint]()) throw Error("Drop hint not shown");
          const dropped = new DragEvent("drop", {
            dataTransfer: data,
            bubbles: true,
            cancelable: true,
          });
          element.dispatchEvent(dropped);
          if (!dropped.defaultPrevented) throw Error("Drop not handled");
          if (window[hint]()) throw Error("Drop hint not hidden");
        },
        [target, hint]
      );
    };
    await dropOn("../examples/scene.xml", "#canvas", "overlayShown");
    assert.match(await page.locator("#error").textContent(), /\.ecz files/);
    await dropOn(process.env.ECZ_FILE, "#canvas", "overlayShown");
    await sceneHas(2);
    // Two ECZ players at once.
    await checkTransport(eczLastFrame);
    // The same file added twice is numbered.
    assert.deepEqual(
      await page.evaluate(() => research.assets.map((a) => a.name)),
      [eczName, eczName + " (2)"]
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      ),
      true
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page
      .getByRole("button", { name: "Remove " + eczName, exact: true })
      .click();
    await openDialog();
    await dropOn("../examples/points/frame_0000.ply", "#dropZone", "zoneShown");
    await sceneHas(2);
    await removeAll();
    // An ECZ with a longer PLY sequence: the timeline runs to the longer capture's end, holding the ECZ's last
    // frame after it ends.
    await addFiles(process.env.ECZ_FILE);
    await sceneHas(1);
    const eczEnd = await page.evaluate(() => research.sdk.player.duration);
    await page.evaluate(async (duration) => {
      const { PlySequence } = await import("./src/sequence.js");
      const base = await PlySequence.fromManifest("../examples/points/sequence.json");
      const frames = base.frames.map((f, i) => ({ ...f, time: (i * 2 * duration) / base.frames.length }));
      await research.openSequence(new PlySequence(frames, 2 * duration), "Longer sequence");
    }, eczEnd);
    await sceneHas(2);
    await page.evaluate(() => research.select(research.assets[0]));
    await checkTransport(eczLastFrame);
    assert.ok(
      Math.abs(
        (await page.evaluate(() => Number(document.querySelector("#timeline").max))) -
          2 * eczEnd
      ) < 1e-6
    );
    await page.evaluate(() => document.querySelector("#dropSource").remove());
    await removeAll();
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(unsorted, []);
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
    `Browser checks passed with ${backend}: scene graph and add dialog, gizmo and deselect, loop, three PLY kinds, seek/restart, camera calibration, two sample pages, transport` +
      (process.env.ECZ_FILE
        ? ", ECZ by file, drop and dialog drop, two ECZ at once, ECZ with a longer sequence."
        : ".")
  );
} finally {
  await browser.close();
}
