# Evercoast WebSDK — MuJoCo integration

ECZ and PLY-sequence playback with MuJoCo, browser sample apps, and Python camera observations.

## Run the sample apps

Requires Node 20+ and Python 3.10+. From the root of a clean checkout, install the browser packages, copy them into `browser/vendor/`, and start the server:

```sh
cd browser
npm ci
npm run prepare:vendor
cd ..
python3 scripts/serve.py
```

`npm ci` installs the versions pinned in `browser/package-lock.json`. `npm run prepare:vendor` copies Three.js, MuJoCo WASM, the Evercoast WebSDK and its decoder workers into `browser/vendor/`, which isn't checked in, so the apps are served from your own origin. Run both again after changing a version in `browser/package.json`. `scripts/serve.py` serves the repository on 127.0.0.1:4173 (`--port`, `--bind`) and, unlike `python3 -m http.server`, answers the byte-range requests ECZ playback needs. `npm start` in `browser/` runs the same server.

Open:

- **Capture workbench:** http://127.0.0.1:4173/browser/
- **Camera observations:** http://127.0.0.1:4173/browser/camera.html

Select **Add capture…**, then **Add sample sequence**. The Evercoast Studio logo and synthetic datasets are in the repository.

The apps render with WebGPU where the browser has a WebGPU adapter, and with WebGL 2 otherwise. The renderer in use is shown in the side panel. Add `?renderer=webgl` to the URL to use WebGL 2 anyway, e.g. for voxel ECZ content, which the WebSDK only plays with WebGL.

To use your data:

- **Captures:** select **Add capture…**, then choose files, drop them on the dialog or anywhere in the window, or enter a URL. Each `.ecz` file becomes a capture; `.ply` / `.vframe` files chosen or dropped together become one sequence at the dialog's frame rate. A URL names an ECZ that permits browser access, or a sequence manifest (`.json`) with explicit timestamps. Local ECZ files are read in parts as they play, not loaded into memory.
- **Scene:** the side panel lists the MuJoCo model and every capture. Captures play together on one timeline that runs to the longest one's end; shorter ones hold their last frame. The loop button plays the timeline, and the simulation with it, again from the start. Select a capture to place it or export its frame, use its checkbox to hide it, and × to remove it. The selected capture has a gizmo in the view: drag it to move, rotate or scale the capture (**Move** / **Rotate** / **Scale**, or W / E / R), or type its position, rotation and scale. Scale stays uniform. Click the selected capture again, or press Esc, to deselect it and hide the gizmo. With WebGPU, the splats of all ECZ captures are sorted together, so overlapping captures blend correctly; with WebGL, and for PLY sequences, each capture is sorted by itself and captures are ordered as whole objects.
- **MuJoCo model:** select its folder, select the entry XML, and select **Load model**.
- Set the source up axis, then place each capture. Use a model camera to save RGB and calibration metadata; the gizmo isn't drawn in saved images.

All samples use dark neutral styling and factual controls. The logo is copied from Evercoast Studio.

## Python

Requires Python 3.10+. In this folder:

```sh
python3 -m venv .venv
source .venv/bin/activate
# Windows: .venv\Scripts\activate
pip install '.[mujoco]'
volumetric-mujoco render examples/gaussians/sequence.json \
  --model examples/scene.xml --camera front --frames 12 \
  --width 320 --height 240 --output output/recording
```

The default Python compositor is compiled CPU code. The first render includes compilation. Linux headless hosts need a working EGL driver and `MUJOCO_GL=egl` before importing MuJoCo.

The recording contains RGB PNGs, NPZ arrays (`rgb`, `depth`, `alpha`, `capture_mask`) and JSON timestamps, source-frame IDs and camera calibration.

Use it in an existing loop:

```python
from volumetric_mujoco import Sequence
from volumetric_mujoco.mujoco import CaptureRenderer

sequence = Sequence("capture/sequence.json")
with CaptureRenderer(model, sequence, width=320, height=240) as capture:
    image, metadata = capture.observe(data, "front", capture_time=0.5)
    # image.rgb, image.depth, image.alpha, image.capture_mask
```

The caller owns simulation controls, stepping, reset and `mj_forward`. Playback supports hold, loop and error policies, variable frame counts/topology, and explicit placement transforms.

Index a customer's PLY files without converting them:

```sh
volumetric-mujoco manifest /path/to/frames --fps 30000/1001
volumetric-mujoco validate /path/to/frames/sequence.json
```

## Export ECZ for Python

A single frame can be exported from either browser app. For a sequence, after the browser setup in [Run the sample apps](#run-the-sample-apps):

```sh
cd browser
npx playwright install chromium
node scripts/import-ecz.mjs --url 'https://your-host/capture.ecz' \
  --output ../output/capture --frames 30
```

The importer calls the bundled WebSDK's public `player.snapshotGaussianFrame()` API. It verifies source-frame IDs and writes normalized frames with full decoded spherical harmonics through degree 3, hashes, and a sequence manifest. Python can then use the exported directory offline. Existing Chrome can be selected with `--chrome /path/to/chrome`, and other decoder workers with `--worker-root URL`. The apps take the same setting as `?workerRoot=URL`; by default they use the bundled workers. To import a local capture, serve its folder with byte ranges and CORS, e.g. `python3 scripts/serve.py --directory /path/to/captures --port 8000 --cors`, and pass `--url http://127.0.0.1:8000/capture.ecz`.

ECZ decoding remains in the proprietary codec. PLY ingestion works independently of Evercoast decoding libraries or services. No customer data is included in this repository.

## Data and observations

ASCII and binary little/big-endian PLY are supported: point clouds, standard 3DGS Gaussian properties, and opaque convex polygon meshes. Unsupported vendor-packed properties, external textures and concave polygon tessellation need a format adapter. [Format and timing details](docs/manifest.md)

RGB uses full SH where present. Native geometry depth is metric camera-Z; Gaussian depth is an opacity-weighted centre-depth approximation. Capture masks indicate rendered coverage, not semantic ground truth. [Observation contract](docs/architecture.md)

For contacts, supply verified collision geometry in MJCF. [contact_proxy.py](examples/contact_proxy.py) demonstrates driving an authored proxy from a pose track. Visual capture data alone does not supply mass or articulation.

The optional MJWarp/CUDA example is experimental and has not been validated on NVIDIA hardware. The CPU path and browser apps have local validation; performance depends on capture size and resolution. [Validation results](docs/validation.md)

## Browser dependencies

The browser apps use the published [`@evercoast/three`](https://www.npmjs.com/package/@evercoast/three) WebSDK and its matching [`@evercoast/workers`](https://www.npmjs.com/package/@evercoast/workers) decoder workers (2.6.2; the Gaussian frame snapshot API arrived in 2.6.0), pinned in `browser/package.json`. The two must be the same version; `npm run prepare:vendor` checks this. [WebSDK API integration](docs/websdk.md) · [Hosting notes](docs/deployment.md) · [Notices](THIRD_PARTY_NOTICES.md)

To build a release ZIP, which includes a prepared `browser/vendor/`, install Python 3.11+ with `build` and `setuptools`, then run `PYTHON=/path/to/python node scripts/package.mjs` from this repository's root. It writes the ZIP, README and checksum to `output/`.
