"""Canonical metres/right-handed frame data. Reading never silently changes axes."""

from dataclasses import dataclass, field
import json
from pathlib import Path
import struct

import numpy as np
from plyfile import PlyData


def quaternion_matrix(q):
    q = np.asarray(q, dtype=np.float64)
    norm = np.linalg.norm(q, axis=-1, keepdims=True)
    if not np.isfinite(q).all() or (norm < 1e-12).any():
        raise ValueError("Rotations must be finite nonzero wxyz quaternions")
    w, x, y, z = np.moveaxis(q / norm, -1, 0)
    return np.stack(
        (
            1 - 2 * (y * y + z * z),
            2 * (x * y - z * w),
            2 * (x * z + y * w),
            2 * (x * y + z * w),
            1 - 2 * (x * x + z * z),
            2 * (y * z - x * w),
            2 * (x * z - y * w),
            2 * (y * z + x * w),
            1 - 2 * (x * x + y * y),
        ),
        axis=-1,
    ).reshape(q.shape[:-1] + (3, 3))


@dataclass
class Frame:
    positions: np.ndarray
    rgba: np.ndarray
    covariance: np.ndarray | None = None
    faces: np.ndarray | None = None
    attributes: dict = field(default_factory=dict)
    metadata: dict = field(default_factory=dict)
    sh: np.ndarray | None = None
    sh_from_world: np.ndarray = field(default_factory=lambda: np.eye(3))

    def __post_init__(self):
        self.positions = np.asarray(self.positions, dtype=np.float32)
        self.rgba = np.asarray(self.rgba, dtype=np.float32)
        n = len(self.positions)
        if self.positions.shape != (n, 3) or self.rgba.shape != (n, 4):
            raise ValueError("Expected positions (N,3) and rgba (N,4)")
        if not np.isfinite(self.positions).all() or not np.isfinite(self.rgba).all():
            raise ValueError("Non-finite position/color")
        if ((self.rgba < 0) | (self.rgba > 1)).any():
            raise ValueError("RGBA must be in [0,1]")
        if self.covariance is not None:
            self.covariance = np.asarray(self.covariance, dtype=np.float32)
            if (
                self.covariance.shape != (n, 3, 3)
                or not np.isfinite(self.covariance).all()
            ):
                raise ValueError("Expected finite covariance (N,3,3)")
            if not np.allclose(
                self.covariance, self.covariance.swapaxes(1, 2), atol=1e-7
            ):
                raise ValueError("Covariance must be symmetric")
            if n and np.linalg.eigvalsh(self.covariance).min() < -1e-7:
                raise ValueError("Covariance must be positive semidefinite")
        if self.faces is not None:
            self.faces = np.asarray(self.faces, dtype=np.int32).reshape(-1, 3)
            if len(self.faces) and (self.faces.min() < 0 or self.faces.max() >= n):
                raise ValueError("Face index outside vertex array")
        if self.sh is not None:
            self.sh = np.asarray(self.sh, dtype=np.float32)
            if (
                self.sh.ndim != 3
                or self.sh.shape[0] != n
                or self.sh.shape[1] not in (1, 4, 9, 16)
                or self.sh.shape[2] != 3
                or not np.isfinite(self.sh).all()
            ):
                raise ValueError("SH must be finite (N, (degree+1)^2, 3), degree 0..3")
        self.sh_from_world = np.asarray(self.sh_from_world, dtype=np.float64)
        if (
            self.sh_from_world.shape != (3, 3)
            or not np.isfinite(self.sh_from_world).all()
            or abs(np.linalg.det(self.sh_from_world)) < 1e-12
        ):
            raise ValueError("Invalid SH direction transform")

    @property
    def kind(self):
        return (
            "gaussians"
            if self.covariance is not None
            else "mesh"
            if self.faces is not None
            else "points"
        )

    @property
    def nbytes(self):
        return sum(
            a.nbytes
            for a in (
                self.positions,
                self.rgba,
                self.covariance,
                self.faces,
                self.sh,
                *self.attributes.values(),
            )
            if isinstance(a, np.ndarray)
        )

    def transformed(self, matrix):
        m = np.asarray(matrix, dtype=np.float64)
        if (
            m.shape != (4, 4)
            or not np.isfinite(m).all()
            or not np.allclose(m[3], [0, 0, 0, 1])
        ):
            raise ValueError("world_from_capture must be a finite affine 4x4 matrix")
        if abs(np.linalg.det(m[:3, :3])) < 1e-12:
            raise ValueError("Capture transform must be invertible")
        a = m[:3, :3]
        cov = None if self.covariance is None else a @ self.covariance @ a.T
        # Evaluate SH in its original coordinate system, including under repeated affine transforms.
        return Frame(
            self.positions @ a.T + m[:3, 3],
            self.rgba.copy(),
            cov,
            self.faces,
            self.attributes,
            self.metadata,
            self.sh,
            self.sh_from_world @ np.linalg.inv(a),
        )


def read_ply(path):
    """ASCII and binary little/big endian PLY, arbitrary property order and extra elements.

    Standard 3DGS log-scale/logit-opacity/wxyz properties are recognized. Polygon
    faces are fan-triangulated (convex polygons only). Other scalar properties are retained.
    """
    ply = PlyData.read(str(path), mmap=False)
    if "vertex" not in ply:
        raise ValueError("PLY has no vertex element")
    v = ply["vertex"].data
    names = set(v.dtype.names)
    if not {"x", "y", "z"} <= names:
        raise ValueError("PLY vertices require x, y, z")
    column = lambda keys: np.column_stack([v[k] for k in keys]).astype(np.float32)
    xyz = column(("x", "y", "z"))
    rgba = np.ones((len(v), 4), np.float32)
    color_names = next(
        (
            keys
            for keys in (("red", "green", "blue"), ("r", "g", "b"))
            if set(keys) <= names
        ),
        None,
    )
    dc = {f"f_dc_{i}" for i in range(3)}
    gaussian_names = (
        {f"scale_{i}" for i in range(3)} | {f"rot_{i}" for i in range(4)} | {"opacity"}
    )
    if names & (gaussian_names - {"opacity"}) and not gaussian_names <= names:
        raise ValueError(
            "Incomplete Gaussian properties: require scale_0..2, rot_0..3, opacity"
        )
    if dc <= names:
        rgba[:, :3] = np.clip(
            0.5 + 0.28209479177387814 * column([f"f_dc_{i}" for i in range(3)]), 0, 1
        )
    elif color_names:
        rgb = column(color_names)
        integer = all(v.dtype[k].kind in "ui" for k in color_names)
        rgba[:, :3] = rgb / 255 if integer else rgb
    else:
        rgba[:, :3] = 0.7
    cov = None
    if gaussian_names <= names:
        log_scale = column([f"scale_{i}" for i in range(3)])
        if not np.isfinite(log_scale).all() or (np.abs(log_scale) > 40).any():
            raise ValueError("Invalid or extreme Gaussian log scales")
        scale = np.exp(log_scale)
        rot = quaternion_matrix(column([f"rot_{i}" for i in range(4)]))
        rs = rot * scale[:, None, :]
        cov = rs @ rs.swapaxes(1, 2)
        opacity = np.asarray(v["opacity"], dtype=np.float64)
        if not np.isfinite(opacity).all():
            raise ValueError("Non-finite opacity")
        rgba[:, 3] = 1 / (1 + np.exp(-np.clip(opacity, -80, 80)))
    elif "alpha" in names:
        rgba[:, 3] = v["alpha"] / (255 if v.dtype["alpha"].kind in "ui" else 1)
    faces = None
    if "face" in ply and len(ply["face"].data):
        if cov is not None:
            raise ValueError("Ambiguous PLY: both Gaussian parameters and faces")
        f = ply["face"].data
        key = next(
            (k for k in ("vertex_indices", "vertex_index") if k in f.dtype.names), None
        )
        if key is None:
            raise ValueError("PLY face element requires vertex_indices")
        triangles = []
        for face in f[key]:
            if len(face) < 3:
                raise ValueError("Faces require at least three vertices")
            triangles.extend(
                (face[0], face[i], face[i + 1]) for i in range(1, len(face) - 1)
            )
        faces = np.array(triangles)
    attrs = {
        k: v[k].copy()
        for k in v.dtype.names
        if v.dtype[k].kind != "O" and k not in ("x", "y", "z")
    }
    sh = None
    rest = sorted(
        (k for k in names if k.startswith("f_rest_")), key=lambda k: int(k[7:])
    )
    if rest or dc <= names:
        count = len(rest) // 3
        if (
            not dc <= names
            or len(rest) != count * 3
            or count not in (0, 3, 8, 15)
            or rest != [f"f_rest_{i}" for i in range(len(rest))]
        ):
            raise ValueError("Incomplete or unsupported PLY SH coefficients")
        sh = np.empty((len(v), count + 1, 3), np.float32)
        sh[:, 0] = column([f"f_dc_{i}" for i in range(3)])
        if count:
            sh[:, 1:] = column(rest).reshape(len(v), 3, count).transpose(0, 2, 1)
    return Frame(xyz, rgba, cov, faces, attrs, {"source": str(path)}, sh)


def read_frame(path):
    path = Path(path)
    if path.suffix.lower() == ".ply":
        return read_ply(path)
    if path.suffix.lower() == ".vframe":
        with path.open("rb") as f:
            magic = f.read(4)
            if magic not in (b"VMF1", b"VMF2"):
                raise ValueError("Invalid vframe magic")
            raw = f.read(4)
            if len(raw) != 4:
                raise ValueError("Truncated vframe")
            size = struct.unpack("<I", raw)[0]
            if size > 1_000_000:
                raise ValueError("Oversized vframe header")
            meta = json.loads(f.read(size))
            count = meta["count"]
            if not isinstance(count, int) or count < 0:
                raise ValueError("Invalid vframe count")
            data = np.frombuffer(f.read(), dtype="<f4")
            degree = meta.get("sh_degree_exported", 0)
            if not isinstance(degree, int) or degree not in (0, 1, 2, 3):
                raise ValueError("Invalid vframe SH degree")
            k = (degree + 1) ** 2
            if data.size != count * (13 + (k * 3 if magic == b"VMF2" else 0)):
                raise ValueError("vframe payload size mismatch")
            a = data[: count * 13].reshape(count, 13)
            cov = a[:, [7, 8, 9, 8, 10, 11, 9, 11, 12]].reshape(count, 3, 3)
            sh = data[count * 13 :].reshape(count, k, 3) if magic == b"VMF2" else None
            return Frame(a[:, :3], a[:, 3:7], cov, metadata=meta, sh=sh)
    raise ValueError(f"Unsupported frame extension: {path.suffix}; use .ply or .vframe")
