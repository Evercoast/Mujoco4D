import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { OrbitControls } from "../vendor/OrbitControls.js";
import { PlySequence } from "./sequence.js";
import { CaptureView } from "./capture-view.js";
import { Physics } from "./physics.js";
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
const captureView = new CaptureView({ webgpu: renderer.isWebGPURenderer });
scene.add(captureView.group);
const physics = new Physics();
scene.add(physics.group);
let sequence = null,
  sdk = null,
  playing = false,
  time = 0,
  index = -1,
  pending = false,
  // The timeline is being dragged, or a seek is queued or running: the loop leaves the slider alone.
  scrubbing = false,
  seekQueue = null,
  seekTarget = null,
  generation = 0,
  lastNow = 0,
  lastError = null,
  manifestTransform = null;
const duration = () => sdk?.player?.duration ?? sequence?.duration ?? 0;
const lastTime = () => Math.max(0, duration() - 1e-8);
function setPlaying(value) {
  playing = value;
  $("play").textContent = value ? "Pause" : "Play";
  if (!value) sdk?.player?.pause();
}
function error(e) {
  lastError = e;
  $("error").textContent = e.message ?? String(e);
  setPlaying(false);
  $("status").textContent = "Error";
  console.error(e);
}
const action = (fn) => async () => {
  try {
    $("error").textContent = "";
    lastError = null;
    await fn();
  } catch (e) {
    error(e);
  }
};
function closeCapture() {
  generation++;
  setPlaying(false);
  seekTarget = null;
  if (sdk?.mesh) scene.remove(sdk.mesh);
  sdk?.close();
  sdk = null;
  sequence?.close();
  sequence = null;
  captureView.close();
  index = -1;
  time = 0;
  manifestTransform = null;
}
function placement() {
  const scale = Number($("scale").value),
    xyz = ["tx", "ty", "tz"].map((id) => Number($(id).value));
  if (
    !(scale > 0) ||
    !Number.isFinite(scale) ||
    xyz.some((v) => !Number.isFinite(v))
  )
    throw Error("Invalid capture placement");
  const group = sdk?.mesh ?? captureView.group;
  group.matrixAutoUpdate = false;
  const ui = new THREE.Matrix4().compose(
    new THREE.Vector3(...xyz),
    new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(1, 0, 0),
      $("up").value === "y" ? Math.PI / 2 : 0
    ),
    new THREE.Vector3(scale, scale, scale)
  );
  group.matrix.copy(
    manifestTransform
      ? ui.multiply(new THREE.Matrix4().set(...manifestTransform.flat()))
      : ui
  );
  group.updateMatrixWorld(true);
}
function resetPlacement(up = "z") {
  for (const id of ["tx", "ty", "tz"]) $(id).value = 0;
  $("scale").value = 1;
  $("up").value = up;
  placement();
}
function ready() {
  time = 0;
  physics.reset();
  $("timeline").max = lastTime();
  $("play").disabled = $("step").disabled = false;
  $("status").textContent = "Ready";
}
async function openSequence(value) {
  closeCapture();
  sequence = value;
  manifestTransform = value.transform;
  resetPlacement();
  ready();
  await seek(0);
  $("format").textContent = "PLY / normalized frames";
}
// ecz: an HTTP(S) URL, or a local File from the file input or a drop.
async function openEcz(ecz) {
  closeCapture();
  const source = new WebSdkCapture(renderer, {
    workerRoot: $("workerRoot").value,
  });
  sdk = source;
  try {
    $("status").textContent = "Loading ECZ";
    const mesh = await source.open(ecz);
    // Another capture was opened while this one loaded. Close the player this open went on to create.
    if (sdk !== source) return source.close();
    scene.add(mesh);
    resetPlacement("y");
    ready();
    $("format").textContent = "ECZ / WebSDK " + source.version;
  } catch (e) {
    source.close();
    if (sdk !== source) return;
    sdk = null;
    throw e;
  }
}
function eczFile(files) {
  const list = Array.from(files ?? []);
  if (list.length !== 1 || !/\.ecz$/i.test(list[0].name))
    throw Error("Choose or drop a single .ecz file");
  return list[0];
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
async function seek(t) {
  if (!Number.isFinite(t) || t < 0 || t >= duration())
    throw Error("Time outside capture duration");
  const gen = generation;
  setPlaying(false);
  if (sdk) {
    try {
      await sdk.seek(t);
    } catch (e) {
      // The capture was closed or replaced while seeking.
      if (gen !== generation) return;
      throw e;
    }
    if (gen !== generation) return;
  } else if (sequence) {
    const i = sequence.indexAt(t);
    const f = await sequence.frame(i);
    if (gen !== generation) return;
    captureView.setFrame(f);
    index = i;
  }
  time = t;
  physics.advance(t, 10_000_000);
  draw();
  updateLabels();
}
function draw() {
  if ($("camera").value !== "orbit")
    physics.camera(Number($("camera").value), camera);
  else orbit.update();
  captureView.update(camera, renderer);
  renderer.render(scene, camera);
}
function updateLabels() {
  $("time").textContent = time.toFixed(3) + " s";
  $("simTime").textContent = physics.data.time.toFixed(3) + " s";
  if (!scrubbing && !seekQueue) $("timeline").value = time;
  $("frame").textContent =
    sdk?.player?.currentFrameNumber ?? sequence?.frames[index]?.id ?? "—";
  $("count").textContent = (
    sdk?.player?.currentPrimitiveCount ??
    captureView.frame?.count ??
    0
  ).toLocaleString();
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
function cameraMetadata() {
  camera.updateMatrixWorld();
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  return {
    version: 1,
    simulation_time: physics.data.time,
    capture_time: time,
    source_frame_id:
      sdk?.player?.currentFrameNumber ?? sequence?.frames[index]?.id,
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
    world_from_capture: (sdk?.mesh ?? captureView.group).matrix.elements,
    storage: "column-major",
    renderer: sdk ? "Evercoast WebSDK" : "open PLY preview, SH degree 0",
    renderer_backend: backend,
    observation: "RGB only; no metric depth claim for this browser export",
  };
}
$("loadEcz").onclick = action(() => openEcz($("eczUrl").value));
$("eczFile").onchange = action(async () => {
  const file = eczFile($("eczFile").files);
  // Cleared so choosing the same file again reloads it.
  $("eczFile").value = "";
  await openEcz(file);
});
// Drop an ECZ file anywhere in the window. Drops onto the other file inputs keep their native behaviour.
let dragDepth = 0;
const fileDrag = (e) =>
  e.dataTransfer?.types.includes("Files") &&
  !(e.target instanceof HTMLInputElement && e.target.type === "file");
const dropHint = (show) => ($("dropHint").hidden = !show);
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
  action(() => openEcz(eczFile(files)))();
});
$("loadManifest").onclick = action(async () =>
  openSequence(await PlySequence.fromManifest($("manifestUrl").value))
);
$("loadDemo").onclick = action(async () =>
  openSequence(
    await PlySequence.fromManifest("../examples/gaussians/sequence.json")
  )
);
$("plyFiles").onchange = action(() =>
  openSequence(
    PlySequence.fromFiles($("plyFiles").files, Number($("fps").value))
  )
);
$("play").onclick = action(async () => {
  if (playing) return setPlaying(false);
  await seekQueue;
  // Play from the start once the end is reached.
  if (time >= lastTime() - 1e-7) await requestSeek(0);
  setPlaying(true);
  if (sdk) await sdk.player.play();
});
$("step").onclick = action(() =>
  requestSeek(
    Math.min(
      lastTime(),
      time + 1 / (sdk?.player?.originalFrameRate ?? Number($("fps").value))
    )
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
$("timeline").addEventListener("pointerdown", () => (scrubbing = true));
for (const type of ["pointerup", "pointercancel"])
  addEventListener(type, () => (scrubbing = false));
for (const id of ["up", "scale", "tx", "ty", "tz"])
  $(id).onchange = action(placement);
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
  draw();
  renderer.domElement.toBlob((blob) => download(blob, "camera.png"));
  download(
    new Blob([JSON.stringify(cameraMetadata(), null, 2)], {
      type: "application/json",
    }),
    "camera.json"
  );
});
$("saveFrame").onclick = action(async () => {
  if (!sdk) throw Error("Load an ECZ to export its decoded frame");
  const f = await exportEczFrame(sdk);
  download(new Blob([f.buffer]), `frame_${f.metadata.source_frame_id}.vframe`);
});
$("exportManifest").onclick = action(() => {
  if (!sequence)
    throw Error("Placement manifest export requires a PLY/vframe sequence");
  const m = captureView.group.matrix;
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
$("status").textContent = "Load a capture";
renderer.setAnimationLoop((now) => {
  const dt = lastNow ? Math.min(0.1, (now - lastNow) / 1000) : 0;
  lastNow = now;
  try {
    if (sdk?.player) {
      sdk.update();
      const player = sdk.player;
      // The player's time is followed while it plays; paused, the time is the one last sought.
      if (playing) time = Math.min(player.currentTime || 0, lastTime());
      // The SDK stops at its last frame, up to a frame before its duration: show the end.
      if (
        playing &&
        !player.isPlaying &&
        !player.isSeeking &&
        player.currentTime >= duration() - 1.5 / player.originalFrameRate
      ) {
        time = lastTime();
        setPlaying(false);
      }
    }
    if (sequence && playing && !pending) {
      const next = Math.min(duration() - 1e-8, time + dt),
        i = sequence.indexAt(next);
      if (i !== index) {
        pending = true;
        const gen = generation;
        sequence
          .frame(i)
          .then((f) => {
            if (gen !== generation) return;
            captureView.setFrame(f);
            index = i;
            time = next;
          })
          .catch(error)
          .finally(() => (pending = false));
      } else time = next;
      if (time >= lastTime() - 1e-7) setPlaying(false);
    }
    const synced = physics.advance(time);
    if (!lastError)
      $("status").textContent = duration()
        ? synced
          ? playing
            ? "Playing"
            : "Paused"
          : "Simulation catching up"
        : "Load a capture";
    draw();
    updateLabels();
  } catch (e) {
    if (!lastError) error(e);
  }
});
window.research = {
  openEcz,
  openSequence,
  seek: requestSeek,
  physics,
  camera,
  renderer,
  backend,
  get sdk() {
    return sdk;
  },
  get sequence() {
    return sequence;
  },
  get error() {
    return lastError?.message;
  },
  metadata: cameraMetadata,
  exportEczFrame: () => exportEczFrame(sdk),
  ready: true,
};
window.addEventListener("pagehide", () => {
  renderer.setAnimationLoop(null);
  closeCapture();
  physics.close();
  orbit.dispose();
  renderer.dispose();
});
