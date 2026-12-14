# Evercoast WebSDK — MuJoCo integration

ECZ and PLY-sequence playback with MuJoCo, browser sample apps, and Python camera observations.

## Run the sample apps

Unzip the download, open a terminal in this folder, and run:

```sh
python3 scripts/serve.py
```

Open:

- **Capture workbench:** http://127.0.0.1:4173/browser/
- **Camera observations:** http://127.0.0.1:4173/browser/camera.html

Select **Load sample sequence**. The browser libraries, decoder workers, Evercoast Studio logo, and synthetic datasets are included. No Node installation or build is needed to run the downloaded apps.

The apps render with WebGPU where the browser has a WebGPU adapter, and with WebGL 2 otherwise. The renderer in use is shown in the side panel. Add `?renderer=webgl` to the URL to use WebGL 2 anyway, e.g. for voxel ECZ content, which the WebSDK only plays with WebGL.

To use your data:

- **ECZ:** choose a local `.ecz` file, drop one anywhere on the window, or enter an HTTP(S) URL that permits browser access and select **Load ECZ**. Local files are read in parts as they play, not loaded into memory.
- **PLY sequence:** select the frame files and set FPS, or load a sequence manifest with explicit timestamps.
- **MuJoCo model:** select its folder, select the entry XML, and select **Load model**.
- Set source axis, scale and placement. Use a model camera to save RGB and calibration metadata.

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

A single frame can be exported from either browser app. For a sequence, install Node 20+, then:

```sh
cd browser
npm ci
npx playwright install chromium
node scripts/import-ecz.mjs --url 'https://your-host/capture.ecz' \
  --output ../output/capture --frames 30
```

The importer calls the bundled WebSDK's public `player.snapshotGaussianFrame()` API. It verifies source-frame IDs and writes normalized frames with full decoded spherical harmonics through degree 3, hashes, and a sequence manifest. Python can then use the exported directory offline. Existing Chrome can be selected with `--chrome /path/to/chrome`. To import a local capture, serve its folder with byte ranges and CORS, e.g. `python3 scripts/serve.py --directory /path/to/captures --port 8000 --cors`, and pass `--url http://127.0.0.1:8000/capture.ecz`.

ECZ decoding remains in the proprietary codec. PLY ingestion works independently of Evercoast decoding libraries or services. No customer data is included in this download.

## Data and observations

ASCII and binary little/big-endian PLY are supported: point clouds, standard 3DGS Gaussian properties, and opaque convex polygon meshes. Unsupported vendor-packed properties, external textures and concave polygon tessellation need a format adapter. [Format and timing details](docs/manifest.md)

RGB uses full SH where present. Native geometry depth is metric camera-Z; Gaussian depth is an opacity-weighted centre-depth approximation. Capture masks indicate rendered coverage, not semantic ground truth. [Observation contract](docs/architecture.md)

For contacts, supply verified collision geometry in MJCF. [contact_proxy.py](examples/contact_proxy.py) demonstrates driving an authored proxy from a pose track. Visual capture data alone does not supply mass or articulation.

The optional MJWarp/CUDA example is experimental and has not been validated on NVIDIA hardware. The CPU path and browser apps have local validation; performance depends on capture size and resolution. [Validation results](docs/validation.md)

## Source checkout

The browser apps use the published [`@evercoast/three`](https://www.npmjs.com/package/@evercoast/three) WebSDK and its matching [`@evercoast/workers`](https://www.npmjs.com/package/@evercoast/workers) decoder workers (2.6.2; the Gaussian frame snapshot API arrived in 2.6.0), pinned in `browser/package.json`. `npm run prepare:vendor` copies them, with Three.js and MuJoCo WASM, into `browser/vendor/` so the apps are served from your own origin.

```sh
cd browser
npm ci
npm run prepare:vendor
```

The ZIP already contains the prepared `browser/vendor/`. [WebSDK API integration](docs/websdk.md) · [Hosting notes](docs/deployment.md) · [Notices](THIRD_PARTY_NOTICES.md)

To build the release ZIP, install Python 3.11+ with `build` and `setuptools`, then run `PYTHON=/path/to/python node scripts/package.mjs` from this repository's root. It writes the ZIP, README and checksum to `output/`.
