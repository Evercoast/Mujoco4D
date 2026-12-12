# Third-party components

The package's browser preparation script copies licensed dependencies into `browser/vendor/`:

- Three.js 0.187.0 and OrbitControls — MIT; `vendor/THREE-LICENSE`.
- MuJoCo WebAssembly 4.0.0 — Apache-2.0; `vendor/MUJOCO-LICENSE` and the [upstream project](https://github.com/google-deepmind/mujoco).
- Evercoast WebSDK Three.js integration (`@evercoast/three` 2.6.2) — package MIT notice; `vendor/EVERCOAST-LICENSE`. This notice does not establish rights to proprietary codecs, capture data or trademarks.
- Evercoast decoder workers (`@evercoast/workers` 2.6.2) — hashes recorded in `vendor/workers/manifest.json`. Proprietary codec rights remain with Evercoast.

Python dependencies retain their own licenses in their installed distributions: NumPy (BSD), Numba/llvmlite (BSD), plyfile 1.1.5 (GPLv3 or later), MuJoCo (Apache-2.0), Pillow (HPND), and optional Warp/MJWarp components. Consult the exact pinned distributions for authoritative notices. No Python dependency code is copied into the source package.

The supplied Evercoast SVG is the existing repository brand asset. The synthetic PLY/MJCF examples were generated for this package. No NYU Robotics or customer capture bytes are included in the download.
