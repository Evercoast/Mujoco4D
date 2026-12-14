# WebSDK integration

The downloaded browser apps include an application-owned Three.js renderer, MuJoCo WASM and an ECZ playback adapter in `browser/src/websdk.js`. Open PLY sequences use `browser/src/sequence.js` and `capture-view.js` without the Evercoast decoder.

```js
import { WebSdkCapture } from './browser/src/websdk.js';
const capture = new WebSdkCapture(renderer);
scene.add(await capture.open(eczUrl));
await capture.seek(0.5);
const snapshot = await capture.player.snapshotGaussianFrame();
// snapshot.positions, covariance, rgba, shCoefficients, shDegree,
// frameNumber, timestamp, pointCount, version
```

`open()` also takes a local ECZ `File` or `Blob`, such as one from a file input or a drop:

```js
scene.add(await capture.open(fileInput.files[0]));
```

The adapter opens it by a name ending in `.ecz` and resolves the SDK's requests to a `blob:` URL with the public `resolveRequest` open option, so the player reads byte ranges of the file as it plays. The URL is revoked by `close()`. Checked in Chrome with Gaussian splat ECZ captures, on WebGPU and WebGL 2. Not validated: mesh and voxel ECZ content (a mesh's texture video is not covered by `resolveRequest`), and other browsers' range support for `blob:` URLs.

To play several captures, share one render system between them. With WebGPU the SDK then sorts the splats of all of them together, so overlapping captures blend in the right order; with WebGL each capture is still drawn by itself. The sample apps do this for every ECZ capture in the scene:

```js
const renderSystem = WebSdkCapture.createRenderSystem(renderer); // a promise; the constructor accepts it
const person = new WebSdkCapture(renderSystem);
const room = new WebSdkCapture(renderSystem);
```

Call `capture.update()` in the host animation loop. Remove the mesh from the scene before closing the player. The caller owns rendering, camera, simulation state and time.

Snapshot contract version 1 owns all arrays: they remain valid after seeking or closing. Covariance is `[xx,xy,xz,yy,yz,zz]`, with standard Gaussian variance. SH is splat-major, coefficient-major RGB, including DC, in the standard 3DGS real basis. Coordinates are local to the capture, before the mesh transform. Finish seeking before export. The frame showing at the call is converted in the `gaussian_snapshot` worker (served from the configured worker root), so playback may continue meanwhile; `exportEczFrame` checks the result against the frame that was showing when it was called.

The samples use a Three.js `WebGPURenderer` when `navigator.gpu` provides an adapter, and a `WebGLRenderer` otherwise or with `?renderer=webgl`. The SDK only plays content on the `WebGPURenderer`'s WebGPU backend, not its WebGL 2 fallback backend, so a host without WebGPU should create a `WebGLRenderer` rather than rely on that fallback. With WebGPU the SDK plays Gaussian splat and mesh content; voxel content needs a `WebGLRenderer`. The SDK's WebGPU path follows the original CUDA gsplat rasterizer and renders higher-quality results than its WebGL2 path. The snapshot data does not depend on the renderer, so snapshots are the same with either.

The normalized VMF2 serializer is `browser/src/ecz-export.js`. Its output is accepted by the Python library and browser PLY-sequence loader. No private SDK fields are accessed.

The sample interfaces use the Evercoast Studio logo, a dark neutral palette, and factual labels. Use the same styling and asset for additional sample apps.
