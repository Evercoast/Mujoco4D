from dataclasses import dataclass
import numpy as np


@dataclass(frozen=True)
class Camera:
    """Pinhole camera: image x right/y down, camera +Z forward; pixel centres at x+.5,y+.5."""

    width: int
    height: int
    fx: float
    fy: float
    cx: float
    cy: float
    world_from_camera: np.ndarray
    near: float = 0.01
    far: float = 1000.0

    def __post_init__(self):
        m = np.asarray(self.world_from_camera, dtype=float)
        object.__setattr__(self, "world_from_camera", m)
        if (
            self.width < 1
            or self.height < 1
            or not isinstance(self.width, int)
            or not isinstance(self.height, int)
        ):
            raise ValueError("Positive integer image dimensions required")
        if (
            not np.isfinite(
                [self.fx, self.fy, self.cx, self.cy, self.near, self.far]
            ).all()
            or min(self.fx, self.fy, self.near) <= 0
            or self.far <= self.near
        ):
            raise ValueError("Invalid camera intrinsics or clipping range")
        if (
            m.shape != (4, 4)
            or not np.isfinite(m).all()
            or not np.allclose(m[3], [0, 0, 0, 1])
        ):
            raise ValueError("Camera pose must be a finite 4x4 matrix")
        r = m[:3, :3]
        if not np.allclose(r.T @ r, np.eye(3), atol=1e-6) or not np.isclose(
            np.linalg.det(r), 1
        ):
            raise ValueError("Camera rotation must be right-handed and orthonormal")

    @classmethod
    def from_mujoco(cls, model, data, name, width, height):
        import mujoco

        idx = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_CAMERA, name)
        if idx < 0:
            raise ValueError(f"Unknown MuJoCo camera: {name}")
        if hasattr(model, "cam_orthographic") and model.cam_orthographic[idx]:
            raise ValueError("Orthographic cameras require a different projection")
        # Native renderer's fovy convention. Physical-intrinsics cameras need explicit conversion.
        if hasattr(model, "cam_sensorsize") and np.any(model.cam_sensorsize[idx]):
            raise ValueError(
                "Physical sensor intrinsics are not supported by this adapter; use a fovy camera"
            )
        pose = np.eye(4)
        pose[:3, :3] = data.cam_xmat[idx].reshape(3, 3) @ np.diag([1, -1, -1])
        pose[:3, 3] = data.cam_xpos[idx]
        f = height / (2 * np.tan(np.deg2rad(model.cam_fovy[idx]) / 2))
        return cls(
            width,
            height,
            f,
            f,
            width / 2,
            height / 2,
            pose,
            float(model.vis.map.znear * model.stat.extent),
            float(model.vis.map.zfar * model.stat.extent),
        )

    def as_dict(self):
        return {
            "width": self.width,
            "height": self.height,
            "fx": self.fx,
            "fy": self.fy,
            "cx": self.cx,
            "cy": self.cy,
            "near": self.near,
            "far": self.far,
            "world_from_camera": self.world_from_camera.tolist(),
            "convention": "opencv; metres; pixel centres x+.5,y+.5",
        }
