# Observation contract

The browser and Python consumers share a time-indexed manifest and canonical positions, RGBA, standard covariance and optional spherical harmonics. PLY parsing is independent of Evercoast; ECZ decoding occurs in the WebSDK.

## Time and simulation state

`CaptureRenderer.observe` never steps, resets or forwards physics. The caller supplies the state and optional capture time. The browser's sample controls are constant actuator values; seeking resets/replays that sample simulation and is not a replay of arbitrary policy state. There is no interpolation between independently reconstructed visual frames.

## Rendering

The default Python compositor uses Numba-compiled CPU projection and front-to-back splat compositing. `backend="reference"` selects the NumPy reference implementation. Both evaluate real SH through degree 3 in the source coordinate system, including after placement transforms. Both use covariance projection, centre-depth sorting, a 0.3 pixel covariance filter and 3-sigma truncation. Opaque mesh rendering currently uses the reference rasterizer.

`alpha` is capture coverage after occlusion by native geometry. `capture_mask` is `alpha >= 0.5`. Masked splat depth is opacity-weighted centre camera-Z; other pixels retain native MuJoCo metric depth. This is not a measured physical capture surface or semantic ground truth. Colors are composited in the supplied display-color space. Exact photometric parity with the WebSDK is not asserted.

Cameras use OpenCV convention: X right, Y down, Z forward; samples at pixel centres `(x+.5,y+.5)`. Native adapter cameras currently use pinhole fovy projection; orthographic and physical sensor-intrinsic MJCF cameras are rejected explicitly.

The browser uses a common Three.js camera/depth buffer for capture and MuJoCo visual geometry. Its model adapter supports basic primitives and meshes. Heightfields, skins, flexes, tendons and material textures are not reproduced; use native rendering for those models. Browser exports provide RGB and calibration, without a depth claim.

## SDK frame snapshots

`player.snapshotGaussianFrame()` is a public API of the Evercoast WebSDK (`@evercoast/three`) from release 2.6.0. Contract version 1 returns caller-owned arrays with source ID/time, positions, standard covariance, RGBA and full decoded SH. Callers only supply an `.ecz` URL; the player handles how the capture is encoded. The player takes the decoded frame that is showing and converts it on the CPU in the `gaussian_snapshot` worker, with no GPU readback, so the data is the same whichever Three.js renderer the host uses. Rendering quality is not: the SDK's `WebGPURenderer` path follows the original CUDA gsplat rasterizer and renders higher-quality results than its WebGL2 path. The sample apps use `WebGPURenderer` by default and fall back to `WebGLRenderer` when the browser has no WebGPU adapter, or with `?renderer=webgl`. The open PLY preview (`capture-view.js`) has a GLSL material for WebGL and a node material doing the same projection for WebGPU. WebGPU blends splats in linear colour, and draws points narrower than a pixel at their true size where WebGL rounds them up to one pixel. Saved RGB therefore differs slightly between the two renderers. `camera.json` records which one was used in `renderer_backend`. `rgba` is the drawn DC colour, clamped to [0,1]. The snapshot is of the frame showing when called; playback may continue during conversion. Snapshotting requires completed seeking, and rejects content that is not a Gaussian cloud.

The application exporter uses that public API, without private renderer access or SDK release-number checks. VMF2 preserves all decoded SH through degree 3. Codec quantization cannot be undone. The bundled SDK and decoder workers are copied unmodified from the matching `@evercoast/three` and `@evercoast/workers` npm releases; customers run the prepared files.

## Contact proxies and GPU rendering

`MocapTrack` drives authored MJCF mocap bodies from externally supplied world-space poses using linear position and shortest-arc quaternion interpolation. The caller supplies collision shapes and physical interpretation. No collision geometry, mass, articulation or semantic labels are inferred from appearance.

MJWarp remains an experimental single-world adapter with DC colors. Do not substitute it for a full-SH multi-camera renderer or claim CUDA throughput until the target GPU is tested. The default customer workflow uses the validated CPU/native and browser paths.
