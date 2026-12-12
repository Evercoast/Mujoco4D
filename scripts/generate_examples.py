"""Small redistributable synthetic fixtures. No customer capture data."""

from pathlib import Path
import json
import numpy as np
from plyfile import PlyData, PlyElement
from volumetric_mujoco.sequence import make_manifest

ROOT = Path(__file__).resolve().parents[1] / "examples"
for kind in ("gaussians", "points", "meshes"):
    directory = ROOT / kind
    directory.mkdir(parents=True, exist_ok=True)
    for f in range(12):
        theta = np.linspace(0, 2 * np.pi, 20, endpoint=False)
        z = np.linspace(0.2, 1.8, 16)
        tt, zz = np.meshgrid(theta, z)
        r = 0.22 + 0.07 * np.sin(zz * 5)
        xyz = np.column_stack(
            [
                (r * np.cos(tt) + 0.1 * np.sin(f * 0.4)).ravel(),
                (r * np.sin(tt)).ravel(),
                zz.ravel(),
            ]
        )
        # Changing count is intentional.
        xyz = xyz[: len(xyz) - f * 2]
        if kind == "meshes":
            xyz = np.array(
                [
                    [-0.2, 0, 0.3],
                    [0.2, 0, 0.3],
                    [0.2, 0, 1.5 + f * 0.02],
                    [-0.2, 0, 1.5 + f * 0.02],
                ]
            )
        props = [("x", "f4"), ("y", "f4"), ("z", "f4")] + [
            (k, "u1") for k in ("red", "green", "blue")
        ]
        if kind == "gaussians":
            props += [
                (k, "f4")
                for k in (
                    "scale_0",
                    "scale_1",
                    "scale_2",
                    "rot_0",
                    "rot_1",
                    "rot_2",
                    "rot_3",
                    "opacity",
                )
            ]
        v = np.zeros(len(xyz), dtype=props)
        for i, k in enumerate(("x", "y", "z")):
            v[k] = xyz[:, i]
        v["red"] = 165
        v["green"] = 185
        v["blue"] = 210
        if kind == "gaussians":
            for k in ("scale_0", "scale_1", "scale_2"):
                v[k] = np.log(0.035)
            v["rot_0"] = 1
            v["opacity"] = 3
        elements = [PlyElement.describe(v, "vertex")]
        if kind == "meshes":
            faces = np.empty(1, dtype=[("vertex_indices", "O")])
            faces[0] = (np.array([0, 1, 2, 3], dtype=np.int32),)
            elements.append(PlyElement.describe(faces, "face"))
        # Exercise all three encodings in the shipped examples.
        PlyData(elements, text=f % 3 == 0, byte_order=">" if f % 3 == 2 else "<").write(
            directory / f"frame_{f:04d}.ply"
        )
    manifest = directory / "sequence.json"
    if manifest.exists():
        manifest.unlink()
    make_manifest(directory, "30")
print(ROOT)
