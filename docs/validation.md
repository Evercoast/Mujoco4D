# Validation

## Published WebSDK 2.6.2 — 2026-12-12

Same machine, browser and servers as 2.6.1, with `@evercoast/three` 2.6.2 and `@evercoast/workers` 2.6.2 from npm. 2.6.2 fixes both issues found with 2.6.1.

- **15 browser-library tests** and the browser integration check pass.
- **Frame range:** correct on all 12 opens, 6 per capture: `originalFrameRange` matched the absolute source frames each time.
- **Playback:** no stalls in 24 runs, 12 behind `scripts/serve.py` and 12 behind the faster streaming server, with either renderer and with one or two assets.
- **Real ECZ, both captures:** the importer exported three sequential frames with verified source-frame IDs in all six runs, three per capture (source frames 1456–1458 and 600–602).
- **Multiple Gaussian assets:** merged and unmerged rendering behave as described for 2.6.1.

## Published WebSDK 2.6.1 — 2026-12-12

Same machine and browser as 2.6.0, with `@evercoast/three` 2.6.1 and `@evercoast/workers` 2.6.1 from npm, served by `scripts/serve.py`. WebGPU ran on an NVIDIA RTX 3080 through Vulkan.

- **15 browser-library tests** and the browser integration check pass.
- **Real ECZ, first capture:** three sequential frames (source frames 1456–1458) exported in two of three importer runs; the third hit the frame-range issue below.
- **Multiple Gaussian assets in one scene:** two captures opened by two player APIs created with one `EvercoastThreeJSRenderSystem` render together with `WebGPURenderer`, both with the tiled rasterizer and with sorted quads. Where the captures overlap, their splats interleave by depth. With `disableMergedGaussianCloud`, separate render systems or `WebGLRenderer`, each asset is drawn on its own, so an overlapping asset is painted over the other. Mesh position and rotation are honoured in every mode. Every mode held the 60 fps display cap with both captures playing; this is not a performance measurement.

Known issues, reproduced with both local captures and fixed in 2.6.2:

- **Frame range:** on about half of opens, `player.originalFrameRange` is zero-based (e.g. `0–14`) while `currentFrameNumber` reports absolute source frames (e.g. 1456), and it stays that way. `WebSdkCapture.seek` then waits for a frame that never shows and times out. Also seen with 2.6.0.
- **Playback stall:** playback of the second capture intermittently stops advancing within its first second, with either renderer and with one or two assets. It happened in about 4 of 18 runs behind `scripts/serve.py`, and in 11 of 12 behind a faster streaming server. Both servers answered the player's single long range request with a valid 206 response. Not checked with 2.6.0.

## Published WebSDK 2.6.0 — 2026-12-12

Linux x86_64, installed Chrome 157, Three.js 0.187.0, MuJoCo WASM 4.0.0, `@evercoast/three` 2.6.0 and `@evercoast/workers` 2.6.0 from npm, served by `scripts/serve.py`.

- **15 browser-library tests** and the browser integration check (both sample pages, all three PLY kinds, seek/reset, calibration, local MJCF loading) pass.
- **SDK surface:** the vendored SDK reports version 2.6.0 and exposes `createPlayerApi`, `PlayerApiConfig` and `snapshotGaussianFrame()`; the decoder and `gaussian_snapshot` workers load from `browser/vendor/workers/`.
- **Real ECZ, first capture:** three sequential frames (source frames 1456–1458, about 48,000 splats each) exported through the importer with source-frame IDs verified.
- **Real ECZ, second capture:** not validated. The importer's seek timed out waiting for frame 0 while the player showed frame 600, the capture's first frame, so no frames were exported. The cause was later traced to the intermittent zero-based frame range described under 2.6.1, which affects both captures, not to the capture itself.

Python tests, CPU performance and the release ZIP were not rerun for this update.

## Pre-release snapshot build — 2026-12-10

These results were measured with a pre-release WebSDK build (based on 2.5.2) containing the snapshot API before it was published in 2.6.0, with decoder workers built alongside it.

macOS ARM64, Python 3.12, MuJoCo 4.1.0, NumPy 2.5.5, Numba 0.68.1. Browser: installed Chrome, Three.js 0.187.0, MuJoCo WASM 4.0.0, pre-release WebSDK with snapshot contract 1.

- **23 Python tests:** ingestion, timing, transforms, cameras, native rendering/state preservation, full-SH direction transforms, VMF2, compiled/reference image/depth/alpha parity, and authored collision-proxy contacts.
- **14 browser-library tests:** PLY types/encodings, covariance, timing/cache, malformed input, public snapshot serialization, full SH retention, source-ID guards.
- **SDK tests (pre-release build):** 8 core tests, including three new normalization/ownership/SH tests; 29 Player API tests, including four snapshot lifecycle guards. The Three.js SDK entry and dependencies typecheck with the matching Three.js/WebGPU declarations. Browser SDK/workers bundle successfully.
- **Browser integration:** both sample pages, all three PLY kinds, seek/reset, calibration, local MJCF loading and mobile layout.
- **Real ECZ:** frames 1/2/3, 237,845 / 237,845 / 232,758 splats, exported using the public API and the pre-release decoder workers. The source's degree-1 SH is preserved in VMF2; Python validates the exported frames. Source capture bytes are excluded from the download.
- **Compiled CPU performance:** one 237,845-splat frame at 160×120, five warm renders of 70.9–75.5 ms; median 71.0 ms. The same camera/frame took 6.04 s in the reference compositor, about 85× slower. These timings exclude native background rendering, I/O and first-call compilation, and do not describe batched training throughput.

Not validated: NVIDIA/CUDA execution or performance; long-duration ECZ runs; Windows graphics; Linux graphics other than Chrome on an NVIDIA RTX 3080; broad robot asset compatibility; production support matrix. Content that is not a Gaussian cloud is rejected explicitly.

The native Mac driver reports limited precision without ARB_clip_control. Depth semantics are documented in architecture.md. The optional MJWarp adapter remains experimental, single-world and DC-only; the default Python path uses the tested compiled CPU compositor and full SH.
