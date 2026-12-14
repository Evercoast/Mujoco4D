import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { OrbitControls } from "../vendor/OrbitControls.js";
import { TransformControls } from "../vendor/TransformControls.js";
import { PlySequence } from "./sequence.js";
import { Physics } from "./physics.js";
import { EczAsset, PlyAsset } from "./assets.js";
import { WebSdkCapture } from "./websdk.js";
import { exportEczFrame } from "./ecz-export.js";
const $ = (id) => document.getElementById(id);
// WebGPU by default. The WebSDK only plays content on WebGPURenderer's WebGPU backend, not its WebGL 2
// fallback, so without a WebGPU adapter use WebGLRenderer. ?renderer=webgl forces it, e.g. for voxel ECZ content.
async function createRenderer() {
  let canvas = $("canvas");
  if (new URLSearchParams(location.search).get("renderer") !== "webgl") {
    const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
    // A fallback adapter is software rendering (e.g. SwiftShader), slower than WebGL and unreliable headless.
    if (adapter && !(adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter)) {
      const webgpu = new WebGPURenderer({ canvas, antialias: true });
      try {
        await webgpu.init();
        if (webgpu.backend.isWebGPUBackend) return webgpu;
      } catch (e) {
        console.warn("WebGPU initialisation failed; using WebGL", e);
      }
      webgpu.dispose();
      // A fresh canvas, as the failed attempt may hold a context on this one.
      const fresh = canvas.cloneNode();
      canvas.replaceWith(fresh);
      canvas = fresh;
    }
  }
  return new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    preserveDrawingBuffer: true,
  });
}
const renderer = await createRenderer();
const backend = renderer.isWebGPURenderer ? "webgpu" : "webgl2";
$("renderer").textContent = backend === "webgpu" ? "WebGPU" : "WebGL 2";
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
const scene = new THREE.Scene();
scene.background = new THREE.Color("#171717");
scene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 2));
const light = new THREE.DirectionalLight(0xffffff, 2);
light.position.set(1, -3, 6);
scene.add(light);
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
camera.up.set(0, 0, 1);
camera.position.set(3, -5, 2.5);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(0, 0, 1);
orbit.update();
// Moves, rotates and scales the selected capture's node in the view.
const gizmo = new TransformControls(camera, renderer.domElement);
scene.add(gizmo.getHelper());
const webgpu = renderer.isWebGPURenderer;
const physics = new Physics();
scene.add(physics.group);
// ?workerRoot=URL loads the WebSDK decoder workers from elsewhere than vendor/workers/, e.g. the Evercoast CDN.
const workerRoot =
  new URLSearchParams(location.search).get("workerRoot") ?? undefined;
const SAMPLE = "../examples/gaussians/sequence.json";
// The scene graph: every capture added, in order, including those still loading.
const assets = [];
let selected = null,
  playing = false,
  time = 0,
  // The timeline is being dragged, or a seek is queued or running: the loop leaves the slider alone.
  scrubbing = false,
  seekQueue = null,
  seekTarget = null,
  lastNow = 0,
  lastError = null;
const live = () => assets.filter((a) => a.ready);
const duration = () => Math.max(0, ...live().map((a) => a.duration));
const lastTime = () => Math.max(0, duration() - 1e-8);
const dialog = $("addDialog");
function setPlaying(value) {
  playing = value;
  const play = $("play"),
    label = value ? "Pause" : "Play";
  play.dataset.state = value ? "playing" : "paused";
  play.setAttribute("aria-label", label);
  play.title = label;
  if (!value) for (const a of live()) if (a.kind === "ecz") a.pause();
}
function error(e) {
  lastError = e;
  $("error").textContent = $("addError").textContent = e.message ?? String(e);
  setPlaying(false);
  $("status").textContent = "Error";
  console.error(e);
}
const action = (fn) => async () => {
  try {
    $("error").textContent = $("addError").textContent = "";
    lastError = null;
    await fn();
  } catch (e) {
    error(e);
  }
};
const degrees = THREE.MathUtils.radToDeg,
  radians = THREE.MathUtils.degToRad;
// The node takes the placement; the object inside it turns the source's up axis to Z and applies a sequence
// manifest's world_from_capture first.
function applyPlacement(asset) {
  const { up, scale, position, rotation } = asset.placement;
  asset.node.position.fromArray(position);
  asset.node.rotation.set(...rotation.map(radians));
  asset.node.scale.setScalar(scale);
  const inner = new THREE.Matrix4().makeRotationX(up === "y" ? Math.PI / 2 : 0);
  if (asset.transform)
    inner.multiply(new THREE.Matrix4().set(...asset.transform.flat()));
  asset.object.matrixAutoUpdate = false;
  asset.object.matrix.copy(inner);
  asset.node.updateMatrixWorld(true);
}
// The capture's world_from_capture: placement, up axis and manifest transform together.
function worldFromCapture(asset) {
  asset.node.updateMatrixWorld(true);
  return asset.object.matrixWorld;
}
function placementFromInputs() {
  if (!selected?.ready) return;
  const scale = Number($("scale").value),
    position = ["tx", "ty", "tz"].map((id) => Number($(id).value)),
    rotation = ["rx", "ry", "rz"].map((id) => Number($(id).value));
  if (
    !(scale > 0) ||
    !Number.isFinite(scale) ||
    [...position, ...rotation].some((v) => !Number.isFinite(v))
  )
    throw Error("Invalid capture placement");
  selected.placement = { up: $("up").value, scale, position, rotation };
  applyPlacement(selected);
}
// After the gizmo moves the node: keep its scale uniform and record the placement.
function placementFromNode(asset) {
  const node = asset.node;
  // A scale handle scales its own axis, or the first of a plane's two; that scale applies to all three.
  const axis = "XYZ".indexOf(gizmo.axis?.[0] ?? "X");
  node.scale.setScalar(Math.max(node.scale.getComponent(Math.max(axis, 0)), 1e-6));
  asset.placement = {
    ...asset.placement,
    scale: node.scale.x,
    position: node.position.toArray().map((v) => +v.toFixed(6)),
    rotation: node.rotation
      .toArray()
      .slice(0, 3)
      .map((r) => +degrees(r).toFixed(4)),
  };
}
function showPlacement() {
  $("placement").disabled = !selected?.ready;
  $("placementTarget").textContent =
    selected?.name ?? "Select a capture in the scene";
  if (selected?.ready) gizmo.attach(selected.node);
  else gizmo.detach();
  if (!selected) return;
  const { up, scale, position, rotation } = selected.placement;
  $("up").value = up;
  $("scale").value = +scale.toFixed(6);
  ["tx", "ty", "tz"].forEach((id, i) => ($(id).value = position[i]));
  ["rx", "ry", "rz"].forEach((id, i) => ($(id).value = rotation[i]));
}
function visibilityToggle(label, target) {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = target.visible;
  box.title = "Show " + label;
  box.setAttribute("aria-label", box.title);
  box.onchange = () => (target.visible = box.checked);
  return box;
}
function assetItem(asset) {
  const item = document.createElement("li");
  item.className = "node" + (asset === selected ? " selected" : "");
  const name = document.createElement("button");
  name.className = "node-name";
  name.setAttribute("aria-pressed", String(asset === selected));
  const meta = document.createElement("small");
  meta.textContent = asset.ready
    ? `${asset.kind.toUpperCase()} · ${asset.duration.toFixed(2)} s`
    : "Loading…";
  const label = document.createElement("span");
  label.textContent = asset.name;
  name.title = asset.name;
  name.append(label, meta);
  // Clicking the selected capture again deselects it, hiding the gizmo.
  name.onclick = () => selectAsset(asset === selected ? null : asset);
  const remove = document.createElement("button");
  remove.className = "node-remove";
  remove.textContent = "×";
  remove.title = "Remove " + asset.name;
  remove.setAttribute("aria-label", remove.title);
  remove.onclick = action(() => removeAsset(asset));
  item.append(visibilityToggle(asset.name, asset), name, remove);
  return item;
}
function renderTree() {
  const model = document.createElement("li");
  model.className = "node";
  const name = document.createElement("span");
  name.className = "node-name";
  name.textContent = "MuJoCo model";
  model.append(visibilityToggle("MuJoCo model", physics.group), name);
  const children = document.createElement("ul");
  children.append(model, ...assets.map(assetItem));
  const root = document.createElement("li");
  root.className = "tree-root";
  root.append("World", children);
  $("sceneTree").replaceChildren(root);
}
function selectAsset(asset) {
  selected = asset;
  renderTree();
  showPlacement();
  updateLabels();
}
function refreshTimeline() {
  $("timeline").max = lastTime();
  $("play").disabled = $("step").disabled = !live().length;
}
// Lists a capture in the scene, as loading, and selects it.
function listAsset(asset) {
  // Number a name already in the scene, so each node can be told apart.
  const base = asset.name;
  for (let n = 2; assets.some((a) => a.name === asset.name); n++)
    asset.name = `${base} (${n})`;
  assets.push(asset);
  selectAsset(asset);
}
// Opens a listed capture and shows it at the current time.
async function loadAsset(asset) {
  setPlaying(false);
  try {
    await asset.open();
  } catch (e) {
    // Removed while it loaded, which can fail the open.
    if (asset.closed) return;
    await removeAsset(asset);
    throw e;
  }
  // Removed while it loaded.
  if (asset.closed) return;
  scene.add(asset.node);
  applyPlacement(asset);
  if (live().length === 1) {
    time = 0;
    physics.reset();
  }
  refreshTimeline();
  renderTree();
  showPlacement();
  await requestSeek(Math.min(time, lastTime()));
  return asset;
}
async function removeAsset(asset) {
  const i = assets.indexOf(asset);
  if (i < 0) return;
  setPlaying(false);
  assets.splice(i, 1);
  scene.remove(asset.node);
  asset.close();
  if (selected === asset) selected = assets[Math.min(i, assets.length - 1)] ?? null;
  refreshTimeline();
  renderTree();
  showPlacement();
  if (!live().length) {
    seekTarget = null;
    time = 0;
    updateLabels();
  } else if (time > lastTime()) await requestSeek(lastTime());
}
async function clearScene() {
  for (const asset of [...assets]) await removeAsset(asset);
}
const fileName = (url) =>
  decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? url.href);
// Every ECZ capture is played with one render system, so with WebGPU the SDK sorts the splats of all of them
// together and overlapping captures blend correctly. With WebGL it draws each capture by itself.
let eczRenderSystem = null;
function eczAsset(source) {
  eczRenderSystem ??= WebSdkCapture.createRenderSystem(renderer);
  return new EczAsset(eczRenderSystem, source, { workerRoot });
}
function manifestAsset(url, name) {
  return new PlyAsset(name, () => PlySequence.fromManifest(url), { webgpu });
}
// Captures for files: one per .ecz file, and one sequence of all the .ply / .vframe frames.
function assetsForFiles(files) {
  const list = Array.from(files ?? []),
    ecz = list.filter((f) => /\.ecz$/i.test(f.name)),
    frames = list.filter((f) => /\.(ply|vframe)$/i.test(f.name));
  if (!list.length || ecz.length + frames.length !== list.length)
    throw Error("Add .ecz files, or the .ply / .vframe frames of a sequence");
  const result = ecz.map(eczAsset);
  if (frames.length) {
    const sequence = PlySequence.fromFiles(frames, Number($("fps").value)),
      first = sequence.frames[0].path;
    result.push(
      new PlyAsset(
        frames.length > 1 ? `${first} (${frames.length} frames)` : first,
        async () => sequence,
        { webgpu }
      )
    );
  }
  return result;
}
// A capture for a URL: a sequence manifest when it names a .json file, otherwise an ECZ.
function assetForUrl(value) {
  let url;
  try {
    url = new URL(value, location.href);
  } catch {
    throw Error("Enter the URL of an ECZ or a sequence manifest");
  }
  if (!["http:", "https:"].includes(url.protocol))
    throw Error("Enter an HTTP(S) URL");
  if (/\.json$/i.test(url.pathname)) {
    const parts = url.pathname.split("/").filter(Boolean);
    return manifestAsset(url.href, decodeURIComponent(parts.slice(-2).join("/")));
  }
  return eczAsset(url.href);
}
async function addAsset(asset) {
  listAsset(asset);
  return loadAsset(asset);
}
// Closes the dialog and lists every capture, then opens them one at a time. A capture that fails to open is
// removed and the rest still open; the first error is reported.
async function addAll(list) {
  if (dialog.open) dialog.close();
  list.forEach(listAsset);
  let failure = null;
  for (const asset of list)
    await loadAsset(asset).catch((e) => (failure ??= e));
  if (failure) throw failure;
}
// Seeks one at a time, to the latest time asked for: the timeline asks on every move of a drag, and an ECZ
// seek waits for its exact frame, so overlapping seeks would wait on frames that are no longer wanted.
function requestSeek(t) {
  seekTarget = t;
  // Show the time asked for now: the loop leaves the slider alone until the seek is done.
  $("timeline").value = t;
  seekQueue ??= (async () => {
    try {
      while (seekTarget !== null) {
        const next = seekTarget;
        seekTarget = null;
        await seek(next);
      }
    } finally {
      seekQueue = null;
    }
  })();
  return seekQueue;
}
// Every capture shows time t, or its last frame once t is past its end.
async function seek(t) {
  if (!Number.isFinite(t) || t < 0 || t >= duration())
    throw Error("Time outside capture duration");
  setPlaying(false);
  await Promise.all(
    live().map((a) =>
      a.seek(t).catch((e) => {
        // Removed while seeking.
        if (!a.closed) throw e;
      })
    )
  );
  time = t;
  physics.advance(t, 10_000_000);
  draw();
  updateLabels();
}
function draw() {
  if ($("camera").value !== "orbit")
    physics.camera(Number($("camera").value), camera);
  else orbit.update();
  // Sequences sort their splats by the capture's world matrix, which the gizmo may have just changed.
  scene.updateMatrixWorld();
  for (const a of live()) if (a.kind === "ply") a.view.update(camera, renderer);
  renderer.render(scene, camera);
}
function updateLabels() {
  const s = selected?.ready ? selected : null;
  $("time").textContent = time.toFixed(3) + " s";
  $("simTime").textContent = physics.data.time.toFixed(3) + " s";
  if (!scrubbing && !seekQueue) $("timeline").value = time;
  $("frame").textContent = s?.frameId ?? "—";
  $("count").textContent = s ? s.primitiveCount.toLocaleString() : "—";
  $("format").textContent = s?.format ?? "—";
}
function cameraOptions() {
  $("camera").replaceChildren(new Option("Orbit", "orbit"));
  for (let i = 0; i < physics.model.ncam; i++)
    $("camera").add(new Option(`Model camera ${i}`, String(i)));
  if (document.body.classList.contains("camera-mode") && physics.model.ncam)
    $("camera").value = "0";
  $("controls").value = JSON.stringify(physics.commands);
}
function download(blob, name) {
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function selectedEcz() {
  if (selected?.kind !== "ecz" || !selected.ready)
    throw Error("Select an ECZ capture in the scene");
  return selected.capture;
}
// Calibration and source frame for an RGB export. The top-level capture fields are the selected capture's;
// `captures` lists every capture in the scene.
function cameraMetadata() {
  camera.updateMatrixWorld();
  const size = renderer.getDrawingBufferSize(new THREE.Vector2()),
    s = selected?.ready ? selected : null;
  return {
    version: 1,
    simulation_time: physics.data.time,
    capture_time: time,
    source_frame_id: s?.frameId,
    camera: {
      width: size.x,
      height: size.y,
      fx: 0.5 * size.x * camera.projectionMatrix.elements[0],
      fy: 0.5 * size.y * camera.projectionMatrix.elements[5],
      cx: size.x / 2,
      cy: size.y / 2,
      world_from_camera: new THREE.Matrix4()
        .copy(camera.matrixWorld)
        .multiply(new THREE.Matrix4().makeScale(1, -1, -1)).elements,
      storage: "column-major",
      convention: "OpenCV +Z forward, +Y down",
    },
    world_from_capture: (s ? worldFromCapture(s) : new THREE.Matrix4())
      .elements,
    storage: "column-major",
    renderer:
      s?.kind === "ecz" ? "Evercoast WebSDK" : "open PLY preview, SH degree 0",
    renderer_backend: backend,
    observation: "RGB only; no metric depth claim for this browser export",
    captures: live().map((a) => ({
      name: a.name,
      format: a.kind,
      visible: a.visible,
      source_frame_id: a.frameId,
      world_from_capture: worldFromCapture(a).elements,
    })),
  };
}
$("addCapture").onclick = () => {
  $("addError").textContent = "";
  dialog.showModal();
};
$("closeAdd").onclick = () => dialog.close();
$("chooseFiles").onclick = () => $("assetFiles").click();
$("assetFiles").onchange = action(async () => {
  const list = assetsForFiles($("assetFiles").files);
  // Cleared so choosing the same files again adds them again.
  $("assetFiles").value = "";
  await addAll(list);
});
$("urlForm").onsubmit = (e) => {
  e.preventDefault();
  action(() => addAll([assetForUrl($("assetUrl").value)]))();
};
$("addSample").onclick = action(() =>
  addAll([manifestAsset(SAMPLE, "Sample sequence (gaussians)")])
);
// Drop capture files anywhere in the window, open dialog included. Drops onto the model folder input keep
// their native behaviour.
let dragDepth = 0;
const fileDrag = (e) =>
  e.dataTransfer?.types.includes("Files") &&
  !(e.target instanceof HTMLInputElement && e.target.type === "file");
// An open dialog is drawn above the page's overlay, so its drop zone shows the hint instead.
function dropHint(show) {
  $("dropHint").hidden = !show || dialog.open;
  $("dropZone").classList.toggle("active", show && dialog.open);
}
addEventListener("dragenter", (e) => {
  if (!fileDrag(e)) return;
  e.preventDefault();
  dragDepth++;
  dropHint(true);
});
addEventListener("dragleave", (e) => {
  if (!fileDrag(e) || --dragDepth > 0) return;
  dragDepth = 0;
  dropHint(false);
});
addEventListener("dragover", (e) => {
  if (!fileDrag(e)) return;
  // Without this the browser opens a dropped file in place of the app.
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});
addEventListener("drop", (e) => {
  dragDepth = 0;
  dropHint(false);
  if (!fileDrag(e)) return;
  e.preventDefault();
  const files = e.dataTransfer.files;
  action(() => addAll(assetsForFiles(files)))();
});
// Plays from the current time, or from the start once the end is reached.
async function startPlayback() {
  await seekQueue;
  if (time >= lastTime() - 1e-7) await requestSeek(0);
  setPlaying(true);
  await Promise.all(
    live()
      .filter((a) => a.kind === "ecz")
      .map((a) => a.play(time))
  );
}
$("play").onclick = action(() =>
  playing ? setPlaying(false) : startPlayback()
);
// Looping plays again from the start at the end of the timeline, the simulation with it.
const looping = () => $("loop").getAttribute("aria-pressed") === "true";
$("loop").onclick = () =>
  $("loop").setAttribute("aria-pressed", String(!looping()));
$("step").onclick = action(() =>
  requestSeek(
    Math.min(lastTime(), time + 1 / (selected?.ready ? selected.frameRate : 30))
  )
);
$("reset").onclick = action(async () => {
  physics.reset();
  if (duration()) await requestSeek(0);
});
// Seek as the timeline is dragged, clicked or moved with the keyboard, not only once it's released.
$("timeline").oninput = action(() =>
  requestSeek(Number($("timeline").value))
);
// Taking hold of the timeline pauses, as in a video player: holding the thumb still sends no input to seek on.
$("timeline").addEventListener("pointerdown", () => {
  scrubbing = true;
  if (playing) setPlaying(false);
});
for (const type of ["pointerup", "pointercancel"])
  addEventListener(type, () => (scrubbing = false));
for (const id of ["up", "scale", "tx", "ty", "tz", "rx", "ry", "rz"])
  $(id).onchange = action(placementFromInputs);
gizmo.addEventListener("dragging-changed", (e) => {
  orbit.enabled = !e.value && $("camera").value === "orbit";
});
gizmo.addEventListener("objectChange", () => {
  if (!selected?.ready) return;
  placementFromNode(selected);
  showPlacement();
});
function setGizmoMode(mode) {
  gizmo.setMode(mode);
  for (const button of document.querySelectorAll("[data-gizmo]"))
    button.setAttribute("aria-pressed", String(button.dataset.gizmo === mode));
}
for (const button of document.querySelectorAll("[data-gizmo]"))
  button.onclick = () => setGizmoMode(button.dataset.gizmo);
$("gizmoLocal").onchange = () =>
  gizmo.setSpace($("gizmoLocal").checked ? "local" : "world");
// W, E and R pick the gizmo mode, as in common 3D tools, and Escape deselects the capture, hiding the gizmo;
// not while typing in a field or dragging the gizmo.
addEventListener("keydown", (e) => {
  if (
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    dialog.open ||
    gizmo.dragging ||
    e.target.closest?.("input, select, textarea")
  )
    return;
  if (e.key === "Escape" && selected) return selectAsset(null);
  const mode = { w: "translate", e: "rotate", r: "scale" }[e.key.toLowerCase()];
  if (mode) setGizmoMode(mode);
});
$("camera").onchange = () => {
  orbit.enabled = $("camera").value === "orbit";
  draw();
};
$("modelFiles").onchange = () => {
  const xml = Array.from($("modelFiles").files).filter((f) =>
    f.name.endsWith(".xml")
  );
  $("modelEntry").replaceChildren(
    ...xml.map((f) => new Option(f.webkitRelativePath, f.webkitRelativePath))
  );
};
$("loadModel").onclick = action(async () => {
  setPlaying(false);
  const files = await Promise.all(
    Array.from($("modelFiles").files).map(async (f) => [
      f.webkitRelativePath,
      new Uint8Array(await f.arrayBuffer()),
    ])
  );
  physics.loadFiles(files, $("modelEntry").value);
  cameraOptions();
});
$("applyControls").onclick = action(() => {
  const values = JSON.parse($("controls").value);
  if (
    !Array.isArray(values) ||
    values.length !== physics.model.nu ||
    values.some((x) => typeof x !== "number" || !Number.isFinite(x))
  )
    throw Error(`Provide ${physics.model.nu} finite actuator values`);
  physics.commands = values;
  physics.reset();
  physics.advance(time, 10_000_000);
});
$("saveRgb").onclick = action(() => {
  // The image is of the scene, without the gizmo.
  const helper = gizmo.getHelper();
  helper.visible = false;
  draw();
  renderer.domElement.toBlob((blob) => download(blob, "camera.png"));
  helper.visible = true;
  download(
    new Blob([JSON.stringify(cameraMetadata(), null, 2)], {
      type: "application/json",
    }),
    "camera.json"
  );
});
$("saveFrame").onclick = action(async () => {
  const f = await exportEczFrame(selectedEcz());
  download(new Blob([f.buffer]), `frame_${f.metadata.source_frame_id}.vframe`);
});
$("exportManifest").onclick = action(() => {
  if (selected?.kind !== "ply" || !selected.ready)
    throw Error("Placement manifest export requires a PLY/vframe sequence");
  const sequence = selected.sequence,
    m = worldFromCapture(selected);
  const rows = Array.from({ length: 4 }, (_, r) =>
    Array.from({ length: 4 }, (_, c) => m.elements[c * 4 + r])
  );
  download(
    new Blob(
      [
        JSON.stringify(
          {
            version: 1,
            type: "volumetric-sequence",
            duration: sequence.duration,
            world_from_capture: rows,
            frames: sequence.frames.map(({ id, time, path, sha256 }) => ({
              id,
              time,
              path,
              sha256,
            })),
          },
          null,
          2
        ),
      ],
      { type: "application/json" }
    ),
    "sequence.json"
  );
});
new ResizeObserver(() => {
  const rect = renderer.domElement.parentElement.getBoundingClientRect();
  renderer.setSize(rect.width, rect.height, false);
  camera.aspect = rect.width / rect.height;
  camera.updateProjectionMatrix();
}).observe(renderer.domElement.parentElement);
await physics.initialize();
cameraOptions();
renderTree();
$("status").textContent = "Add a capture";
renderer.setAnimationLoop((now) => {
  const dt = lastNow ? Math.min(0.1, (now - lastNow) / 1000) : 0;
  lastNow = now;
  try {
    const active = live();
    for (const a of active) if (a.kind === "ecz") a.update();
    if (playing) {
      // An ECZ player that is playing drives the timeline. Without one, the clock does, waiting for any PLY
      // frame that is loading.
      const leader = active.find((a) => a.running);
      if (leader) time = Math.min(leader.time, lastTime());
      else if (!active.some((a) => a.pending))
        time = Math.min(lastTime(), time + dt);
      for (const a of active) if (a.kind === "ply") a.show(time, error);
      // Stop at the end once every sequence shows its last frame.
      if (
        !leader &&
        time >= lastTime() - 1e-7 &&
        !active.some((a) => a.pending)
      ) {
        setPlaying(false);
        if (looping()) action(startPlayback)();
      }
    }
    const synced = physics.advance(time);
    if (!lastError)
      $("status").textContent =
        active.length < assets.length
          ? "Loading"
          : duration()
          ? synced
            ? playing
              ? "Playing"
              : "Paused"
            : "Simulation catching up"
          : "Add a capture";
    draw();
    updateLabels();
  } catch (e) {
    if (!lastError) error(e);
  }
});
window.research = {
  // Each adds a capture to the scene and selects it, resolving once it shows the current time.
  openEcz: (source) => addAsset(eczAsset(source)),
  openSequence: (sequence, name = "Sequence") =>
    addAsset(new PlyAsset(name, async () => sequence, { webgpu })),
  openUrl: (url) => addAsset(assetForUrl(url)),
  removeAsset,
  clear: clearScene,
  select: selectAsset,
  seek: requestSeek,
  gizmo,
  orbit,
  worldFromCapture,
  physics,
  camera,
  renderer,
  backend,
  get assets() {
    return assets;
  },
  get selected() {
    return selected;
  },
  // A capture is loading, or a seek is queued or running.
  get busy() {
    return !!seekQueue || assets.some((a) => !a.ready);
  },
  // The selected capture's player or sequence.
  get sdk() {
    return selected?.kind === "ecz" && selected.ready ? selected.capture : null;
  },
  get sequence() {
    return selected?.kind === "ply" ? selected.sequence ?? null : null;
  },
  get error() {
    return lastError?.message;
  },
  metadata: cameraMetadata,
  exportEczFrame: () => exportEczFrame(selectedEcz()),
  ready: true,
};
window.addEventListener("pagehide", () => {
  renderer.setAnimationLoop(null);
  setPlaying(false);
  for (const asset of assets) asset.close();
  physics.close();
  gizmo.dispose();
  orbit.dispose();
  renderer.dispose();
});
