"""Adapter for an existing MuJoCo loop. This object never advances or resets physics."""

import numpy as np
from .camera import Camera
from .render import render


class CaptureRenderer:
    def __init__(
        self,
        model,
        sequence,
        *,
        width=640,
        height=480,
        time_offset=0.0,
        policy="hold",
        point_radius=0.005,
        backend="cpu",
    ):
        import mujoco

        if not np.isfinite(time_offset):
            raise ValueError("time_offset must be finite")
        if backend not in ("cpu", "reference"):
            raise ValueError("backend must be cpu or reference")
        if backend == "cpu":
            from .accelerated import render as compositor
        else:
            compositor = render
        self.compositor, self.backend = compositor, backend
        self.model, self.sequence = model, sequence
        self.width, self.height = width, height
        self.time_offset, self.policy = time_offset, policy
        self.point_radius = point_radius
        self.native = mujoco.Renderer(model, height=height, width=width)

    def observe(self, data, camera, *, capture_time=None):
        import mujoco

        # mj_forward belongs to the caller; avoid changing their integration state.
        c = Camera.from_mujoco(self.model, data, camera, self.width, self.height)
        self.native.update_scene(data, camera=camera)
        self.native.disable_depth_rendering()
        rgb = self.native.render().copy().astype(np.float32) / 255
        self.native.enable_depth_rendering()
        try:
            depth = self.native.render().copy()
        finally:
            self.native.disable_depth_rendering()
        t = float(
            data.time - self.time_offset if capture_time is None else capture_time
        )
        index = self.sequence.index_at(t, policy=self.policy)
        result = self.compositor(
            self.sequence.frame(index),
            c,
            background_rgb=rgb,
            background_depth=depth,
            point_radius=self.point_radius,
        )
        return result, {
            "simulation_time": float(data.time),
            "capture_time": t,
            "frame_index": index,
            "source_frame_id": self.sequence.frames[index]["id"],
            "source_time": float(self.sequence.timestamps[index]),
            "camera": c.as_dict(),
            "mujoco_version": mujoco.__version__,
            "renderer": "numba-cpu-sh"
            if self.backend == "cpu"
            else "numpy-reference-sh",
            "depth_semantics": "MuJoCo metric camera-Z; capture pixels use opacity-weighted splat-centre Z when alpha >= 0.5",
            "collision_geometry": "not generated from capture",
        }

    def close(self):
        self.native.close()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
