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

Call `capture.update()` in the host animation loop. Remove the mesh from the scene before closing the player. The caller owns rendering, camera, simulation state and time.

Snapshot contract version 1 owns all arrays: they remain valid after seeking or closing. Covariance is `[xx,xy,xz,yy,yz,zz]`, with standard Gaussian variance. SH is splat-major, coefficient-major RGB, including DC, in the standard 3DGS real basis. Coordinates are local to the capture, before the mesh transform. Finish seeking before export. The frame showing at the call is converted in the `gaussian_snapshot` worker (served from the configured worker root), so playback may continue meanwhile; `exportEczFrame` checks the result against the frame that was showing when it was called.

The snapshot data does not depend on the renderer, so a host can use a Three.js `WebGPURenderer` instead of the samples' `WebGLRenderer`. The SDK's WebGPU path follows the original CUDA gsplat rasterizer and renders higher-quality results than its WebGL2 path; snapshots are the same with either.

The normalized VMF2 serializer is `browser/src/ecz-export.js`. Its output is accepted by the Python library and browser PLY-sequence loader. No private SDK fields are accessed.

The sample interfaces use the Evercoast Studio logo, a dark neutral palette, and factual labels. Use the same styling and asset for additional sample apps.
