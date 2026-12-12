"""Compiled CPU splat compositor. Explicit optional backend; no silent fallback.

Sorting and SH evaluation use NumPy. Projection and pixel compositing are compiled
with Numba. Compilation is paid once per process and excluded from steady-state benchmarks.
"""

import math
import numpy as np
from numba import njit
from .render import Observation, render as reference_render
from .sh import colors


@njit(cache=True)
def _composite(
    xyz, covs, order, color, opacity, rgb, depth, fx, fy, cx, cy, near, far, threshold
):
    h, w = depth.shape
    trans = np.ones((h, w), np.float32)
    accum = np.zeros((h, w, 3), np.float32)
    zsum = np.zeros((h, w), np.float32)
    for i in order:
        x, y, z = xyz[i]
        if z < near or z >= far:
            continue
        u, v = fx * x / z + cx, fy * y / z + cy
        jx, jz, ky, kz = fx / z, -fx * x / (z * z), fy / z, -fy * y / (z * z)
        c = covs[i]
        a = jx * jx * c[0, 0] + 2 * jx * jz * c[0, 2] + jz * jz * c[2, 2] + 0.3
        b = (
            jx * ky * c[0, 1]
            + jx * kz * c[0, 2]
            + jz * ky * c[1, 2]
            + jz * kz * c[2, 2]
        )
        d = ky * ky * c[1, 1] + 2 * ky * kz * c[1, 2] + kz * kz * c[2, 2] + 0.3
        det = a * d - b * b
        if det <= 0:
            continue
        radius = 3 * math.sqrt(
            max(0, (a + d) / 2 + math.sqrt((a - d) ** 2 / 4 + b * b))
        )
        x0, x1 = max(0, int(math.floor(u - radius))), min(w, int(math.ceil(u + radius)))
        y0, y1 = max(0, int(math.floor(v - radius))), min(h, int(math.ceil(v + radius)))
        for py in range(y0, y1):
            for px in range(x0, x1):
                if z >= depth[py, px]:
                    continue
                dx, dy = px + 0.5 - u, py + 0.5 - v
                power = (d * dx * dx - 2 * b * dx * dy + a * dy * dy) / det
                if power > 9:
                    continue
                alpha = min(0.999, opacity[i] * math.exp(-0.5 * power))
                weight = trans[py, px] * alpha
                for channel in range(3):
                    accum[py, px, channel] += weight * color[i, channel]
                zsum[py, px] += weight * z
                trans[py, px] *= 1 - alpha
    alpha = 1 - trans
    mask = alpha >= threshold
    for py in range(h):
        for px in range(w):
            for c in range(3):
                rgb[py, px, c] = min(
                    1, max(0, accum[py, px, c] + trans[py, px] * rgb[py, px, c])
                )
            if mask[py, px]:
                depth[py, px] = zsum[py, px] / alpha[py, px]
    return rgb, depth, alpha, mask


def render(
    frame,
    camera,
    *,
    background_rgb=None,
    background_depth=None,
    point_radius=0.005,
    mask_threshold=0.5,
):
    if frame.faces is not None:
        return reference_render(
            frame,
            camera,
            background_rgb=background_rgb,
            background_depth=background_depth,
            point_radius=point_radius,
            mask_threshold=mask_threshold,
        )
    h, w = camera.height, camera.width
    if (
        not np.isfinite(point_radius)
        or point_radius <= 0
        or not 0 < mask_threshold <= 1
    ):
        raise ValueError("Invalid point radius or mask threshold")
    rgb = (
        np.zeros((h, w, 3), np.float32)
        if background_rgb is None
        else np.array(background_rgb, dtype=np.float32, copy=True)
    )
    depth = (
        np.full((h, w), np.inf, np.float32)
        if background_depth is None
        else np.array(background_depth, dtype=np.float32, copy=True)
    )
    if (
        rgb.shape != (h, w, 3)
        or depth.shape != (h, w)
        or not np.isfinite(rgb).all()
        or np.any((rgb < 0) | (rgb > 1))
        or np.isnan(depth).any()
        or np.any(depth <= 0)
    ):
        raise ValueError("Invalid background RGB/depth")
    inverse = np.linalg.inv(camera.world_from_camera)
    rotation = inverse[:3, :3]
    xyz = np.ascontiguousarray(frame.positions @ rotation.T + inverse[:3, 3])
    cov = (
        np.broadcast_to(np.eye(3) * point_radius**2, (len(xyz), 3, 3))
        if frame.covariance is None
        else frame.covariance
    )
    cov = np.ascontiguousarray(rotation @ cov @ rotation.T)
    return Observation(
        *_composite(
            xyz,
            cov,
            np.argsort(xyz[:, 2], kind="stable"),
            colors(frame, camera.world_from_camera[:3, 3]),
            frame.rgba[:, 3],
            rgb,
            depth,
            camera.fx,
            camera.fy,
            camera.cx,
            camera.cy,
            camera.near,
            camera.far,
            mask_threshold,
        )
    )
