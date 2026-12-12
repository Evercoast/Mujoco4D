# Sequence manifest v1

```json
{
  "version": 1,
  "type": "volumetric-sequence",
  "duration": 0.1,
  "fps": "30",
  "world_from_capture": [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],
  "frames": [
    {"id": 100, "time": 0.0, "path": "frame_100.ply", "sha256": "..."},
    {"id": 101, "time": 0.03333333333333333, "path": "frame_101.ply"},
    {"id": 102, "time": 0.06666666666666667, "path": "frame_102.ply"}
  ]
}
```

`time` is seconds relative to the capture start, starting at zero and strictly increasing. `id` is a unique integer source-frame identifier, independent of array index. Duration must exceed the final timestamp. A frame is held on `[time[i], time[i+1])`, with the last frame held until `duration`. `fps` is descriptive when explicit timestamps exist; the CLI accepts rational FPS when creating timestamps. Gaps in source IDs do not imply missing time.

`world_from_capture` is a row-major 4×4 affine matrix acting on column vectors: `p_world = M @ [p_capture, 1]`. Units after transformation are metres. Covariance transforms as `A @ covariance @ A.T`. No axis flip is inferred from a PLY extension. The browser's Y-up setting applies +90° about X. Exported camera JSON uses Three.js column-major matrices and explicitly labels that storage convention; the sequence manifest always uses nested row-major rows.

Python frame paths are relative to the manifest directory and cannot escape it, including through symlinks. Browser manifest paths resolve against the manifest URL. Optional SHA-256 is verified on each cache miss. Use hashes for reproducible datasets. The cache bounds retained decoded bytes, not the memory required to parse a single oversized input.

## Canonical frame

Positions: float32 `(N,3)`. RGBA: float32 `(N,4)`, values 0–1. Gaussian covariance: float32 `(N,3,3)`, symmetric positive semidefinite. Triangle indices: int32 `(F,3)`. All attributes refer to one frame; point identities are not assumed to persist across frames. Python retains other scalar PLY properties in `Frame.attributes`, in source coordinates, including SH and annotation fields.

## VMF1 normalized ECZ frame

Bytes 0–3: ASCII `VMF1`. Bytes 4–7: uint32 little-endian metadata length. Then UTF-8 JSON metadata including `count`. Remaining payload: exactly `count × 13` little-endian float32 values, row-major:

`x y z r g b a cov_xx cov_xy cov_xz cov_yy cov_yz cov_zz`

Metadata records original frame ID, SDK version, coordinate convention and discarded SH degree. This protocol is uncompressed and intended as an interoperability/cache format. Keep source ECZ/PLY archives separately. Do not label normalized exports as lossless ECZ conversion.

## VMF2 normalized frames

VMF2 starts with ASCII `VMF2`, uint32 little-endian JSON-header length, and UTF-8 metadata. It retains VMF1's 13 float32 values per splat (XYZ, RGBA, xx/xy/xz/yy/yz/zz), then appends `N * (degree+1)^2 * 3` float32 SH values in splat/coefficient/RGB order. The metadata records `sh_degree_exported` (0..3). DC is included; coefficients use the real 3DGS basis and source-local camera-to-splat directions. VMF1 remains readable.
