"""Optional MJWarp splat adapter. A render context is caller-owned except rebuilds.

Never silently downgrades to another renderer. Requires the documented 3DGS APIs.
GPU validation is separate from NumPy/native validation.
"""

import inspect
import numpy as np


def splat_arrays(frame, point_radius=0.005):
    if frame.faces is not None:
        raise ValueError(
            "MJWarp splat adapter accepts points/Gaussians; mesh PLY uses the reference adapter"
        )
    n = len(frame.positions)
    cov = (
        frame.covariance
        if frame.covariance is not None
        else np.tile(np.eye(3) * point_radius**2, (n, 1, 1))
    )
    values, vectors = np.linalg.eigh(cov)
    # Eigenbases may be reflections. Flip one eigenvector to obtain a proper rotation.
    vectors[:, :, 0] *= np.where(np.linalg.det(vectors) < 0, -1, 1)[:, None]
    q = np.empty((n, 4), np.float32)
    import mujoco

    for i in range(n):
        rotation = np.empty(4)
        mujoco.mju_mat2Quat(rotation, np.ascontiguousarray(vectors[i]).reshape(9))
        q[i] = rotation
    return dict(
        splat_position=np.ascontiguousarray(frame.positions),
        splat_rotation=q,
        splat_scale=np.sqrt(np.maximum(values, 1e-16)).astype(np.float32),
        splat_rgba=np.ascontiguousarray(frame.rgba),
    )


class WarpCapture:
    def __init__(self, model, **render_options):
        import mujoco_warp as mjw
        import warp as wp

        if (
            not hasattr(mjw, "refit_splat_bvh")
            or "splat_position"
            not in inspect.signature(mjw.create_render_context).parameters
        ):
            raise RuntimeError(
                "This MJWarp build lacks the required 3DGS APIs; install a build with create_render_context(splat_position=...) and refit_splat_bvh"
            )
        if render_options.get("nworld", 1) != 1:
            raise ValueError(
                "This first adapter supports one world; batch grouping needs application-specific allocation"
            )
        self.mjw, self.wp, self.model, self.options = mjw, wp, model, render_options
        self.context = None
        self.count = None

    def update(self, frame):
        arrays = splat_arrays(frame)
        n = len(frame.positions)
        if not n:
            raise ValueError("MJWarp adapter currently requires at least one splat")
        if self.context is None or n != self.count:
            self.context = self.mjw.create_render_context(
                self.model, **self.options, **arrays
            )
            self.count = n
        else:
            for name, array in arrays.items():
                target = getattr(self.context, name)
                self.wp.copy(
                    target,
                    self.wp.array(array, dtype=target.dtype, device=target.device),
                )
            self.mjw.refit_splat_bvh(self.context)
        return self.context

    def render(self, model_on_device, data_on_device):
        if self.context is None:
            raise RuntimeError("Call update(frame) before render")
        self.mjw.refit_bvh(model_on_device, data_on_device, self.context)
        self.mjw.render(model_on_device, data_on_device, self.context)
        return self.context
