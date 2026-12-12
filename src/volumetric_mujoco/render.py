"""Deterministic NumPy reference renderer, intended for validation and small captures.

Gaussian colors use SH through degree 3. Splats use projected covariance and centre-depth
occlusion, not physical surfaces. RGB is composited in supplied color space.
"""

from dataclasses import dataclass
import numpy as np
from .sh import colors


@dataclass
class Observation:
    rgb: np.ndarray
    depth: np.ndarray
    alpha: np.ndarray
    capture_mask: np.ndarray


def render(
    frame,
    camera,
    *,
    background_rgb=None,
    background_depth=None,
    point_radius=0.005,
    mask_threshold=0.5,
):
    h, w = camera.height, camera.width
    if (
        point_radius <= 0
        or not np.isfinite(point_radius)
        or not 0 < mask_threshold <= 1
    ):
        raise ValueError("Invalid point radius or mask threshold")
    rgb = (
        np.zeros((h, w, 3), np.float32)
        if background_rgb is None
        else np.asarray(background_rgb, np.float32).copy()
    )
    depth = (
        np.full((h, w), np.inf, np.float32)
        if background_depth is None
        else np.asarray(background_depth, np.float32).copy()
    )
    if (
        rgb.shape != (h, w, 3)
        or depth.shape != (h, w)
        or not np.isfinite(rgb).all()
        or np.isnan(depth).any()
        or (depth <= 0).any()
    ):
        raise ValueError(
            "Background must have finite RGB (H,W,3) and positive depth (H,W), +inf allowed"
        )
    if ((rgb < 0) | (rgb > 1)).any():
        raise ValueError("Background RGB must be in [0,1]")
    alpha = np.zeros((h, w), np.float32)
    camera_from_world = np.linalg.inv(camera.world_from_camera)
    r = camera_from_world[:3, :3]
    xyz = frame.positions @ r.T + camera_from_world[:3, 3]
    rgb_splats = colors(frame, camera.world_from_camera[:3, 3])
    if frame.kind == "mesh":
        return _mesh(frame, xyz, camera, rgb, depth, alpha, mask_threshold)
    n = len(xyz)
    covariance = (
        np.tile(np.eye(3) * (point_radius**2), (n, 1, 1))
        if frame.covariance is None
        else r @ frame.covariance @ r.T
    )
    transmittance = np.ones((h, w), np.float32)
    accumulated = np.zeros_like(rgb)
    depth_sum = np.zeros((h, w), np.float32)
    valid = np.flatnonzero((xyz[:, 2] >= camera.near) & (xyz[:, 2] < camera.far))
    for i in valid[np.argsort(xyz[valid, 2], kind="stable")]:
        x, y, z = xyz[i]
        u, v = camera.fx * x / z + camera.cx, camera.fy * y / z + camera.cy
        j = np.array(
            [
                [camera.fx / z, 0, -camera.fx * x / z**2],
                [0, camera.fy / z, -camera.fy * y / z**2],
            ]
        )
        cov = j @ covariance[i] @ j.T + np.eye(2) * 0.3
        radius = 3 * np.sqrt(np.linalg.eigvalsh(cov)[-1])
        x0, x1 = max(0, int(np.floor(u - radius))), min(w, int(np.ceil(u + radius)))
        y0, y1 = max(0, int(np.floor(v - radius))), min(h, int(np.ceil(v + radius)))
        if x1 <= x0 or y1 <= y0:
            continue
        yy, xx = np.mgrid[y0:y1, x0:x1]
        delta = np.stack([xx + 0.5 - u, yy + 0.5 - v], axis=-1)
        power = np.einsum("...i,ij,...j->...", delta, np.linalg.inv(cov), delta)
        a = np.minimum(0.999, frame.rgba[i, 3] * np.exp(-0.5 * power))
        a[(power > 9) | (z >= depth[y0:y1, x0:x1])] = 0
        weight = transmittance[y0:y1, x0:x1] * a
        accumulated[y0:y1, x0:x1] += weight[..., None] * rgb_splats[i]
        depth_sum[y0:y1, x0:x1] += weight * z
        transmittance[y0:y1, x0:x1] *= 1 - a
    alpha = 1 - transmittance
    rgb = accumulated + transmittance[..., None] * rgb
    mask = alpha >= mask_threshold
    depth[mask] = depth_sum[mask] / alpha[mask]
    return Observation(np.clip(rgb, 0, 1), depth, alpha, mask)


def _clip_polygon(vertices, colors, near):
    out_v, out_c = [], []
    for i in range(len(vertices)):
        a, b = vertices[i - 1], vertices[i]
        ca, cb = colors[i - 1], colors[i]
        if (a[2] >= near) != (b[2] >= near):
            t = (near - a[2]) / (b[2] - a[2])
            out_v.append(a + t * (b - a))
            out_c.append(ca + t * (cb - ca))
        if b[2] >= near:
            out_v.append(b)
            out_c.append(cb)
    return np.array(out_v), np.array(out_c)


def _mesh(frame, xyz, c, rgb, depth, alpha, threshold):
    if np.any(frame.rgba[:, 3] != 1):
        raise ValueError("Reference mesh renderer supports opaque meshes only")
    for indices in frame.faces:
        verts, colors = _clip_polygon(xyz[indices], frame.rgba[indices, :3], c.near)
        for i in range(1, len(verts) - 1):
            tri, col = verts[[0, i, i + 1]], colors[[0, i, i + 1]]
            p = tri[:, :2] / tri[:, 2, None] * [c.fx, c.fy] + [c.cx, c.cy]
            x0, y0 = np.maximum(0, np.floor(p.min(axis=0))).astype(int)
            x1, y1 = np.minimum([c.width, c.height], np.ceil(p.max(axis=0))).astype(int)
            if x0 >= x1 or y0 >= y1:
                continue
            yy, xx = np.mgrid[y0:y1, x0:x1]
            x = xx + 0.5
            y = yy + 0.5
            a, b, d = p
            denom = (b[1] - d[1]) * (a[0] - d[0]) + (d[0] - b[0]) * (a[1] - d[1])
            if abs(denom) < 1e-12:
                continue
            wa = ((b[1] - d[1]) * (x - d[0]) + (d[0] - b[0]) * (y - d[1])) / denom
            wb = ((d[1] - a[1]) * (x - d[0]) + (a[0] - d[0]) * (y - d[1])) / denom
            weights = np.stack([wa, wb, 1 - wa - wb], axis=-1)
            inside = (weights >= -1e-8).all(axis=-1)
            invz = (weights / tri[:, 2]).sum(axis=-1)
            z = np.divide(1, invz, out=np.full_like(invz, np.inf), where=invz > 0)
            keep = inside & (z < depth[y0:y1, x0:x1]) & (z < c.far)
            perspective = weights / tri[:, 2] * z[..., None]
            rendered = perspective @ col
            rgb[y0:y1, x0:x1][keep] = rendered[keep]
            depth[y0:y1, x0:x1][keep] = z[keep]
            alpha[y0:y1, x0:x1][keep] = 1
    return Observation(np.clip(rgb, 0, 1), depth, alpha, alpha >= threshold)
