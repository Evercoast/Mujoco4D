"""Drive explicitly authored MuJoCo contact proxies from externally supplied pose tracks."""

from dataclasses import dataclass
import numpy as np


@dataclass
class MocapTrack:
    body: str
    times: np.ndarray
    positions: np.ndarray
    quaternions: np.ndarray  # MuJoCo wxyz, all samples in world coordinates/metres

    def __post_init__(self):
        self.times = np.asarray(self.times, dtype=float)
        self.positions = np.asarray(self.positions, dtype=float)
        self.quaternions = np.asarray(self.quaternions, dtype=float)
        n = len(self.times)
        if (
            n < 1
            or self.times.shape != (n,)
            or self.positions.shape != (n, 3)
            or self.quaternions.shape != (n, 4)
        ):
            raise ValueError("Invalid mocap track dimensions")
        if not all(
            np.isfinite(a).all() for a in (self.times, self.positions, self.quaternions)
        ) or np.any(np.diff(self.times) <= 0):
            raise ValueError("Mocap times must increase and poses must be finite")
        norm = np.linalg.norm(self.quaternions, axis=1, keepdims=True)
        if np.any(norm < 1e-12):
            raise ValueError("Mocap rotations must be nonzero")
        self.quaternions = self.quaternions / norm

    def apply(self, model, data, time):
        """Set one mocap pose with linear position and shortest-arc quaternion interpolation.

        Holds at either end. Does not step/forward the simulation. No collision
        shape, articulation or physical properties are inferred from visual data.
        """
        import mujoco

        if not np.isfinite(time):
            raise ValueError("Mocap time must be finite")
        body = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, self.body)
        if body < 0 or model.body_mocapid[body] < 0:
            raise ValueError(f"Body {self.body} must exist and be mocap=true")
        i = int(
            np.clip(
                np.searchsorted(self.times, time, side="right") - 1,
                0,
                len(self.times) - 1,
            )
        )
        j = min(i + 1, len(self.times) - 1)
        t = (
            0.0
            if i == j
            else float(
                np.clip((time - self.times[i]) / (self.times[j] - self.times[i]), 0, 1)
            )
        )
        a, b = self.quaternions[i], self.quaternions[j]
        dot = float(a @ b)
        if dot < 0:
            b = -b
            dot = -dot
        if dot > 0.9995:
            q = (1 - t) * a + t * b
        else:
            theta = np.arccos(np.clip(dot, -1, 1))
            q = (np.sin((1 - t) * theta) * a + np.sin(t * theta) * b) / np.sin(theta)
        slot = model.body_mocapid[body]
        data.mocap_pos[slot] = (1 - t) * self.positions[i] + t * self.positions[j]
        data.mocap_quat[slot] = q / np.linalg.norm(q)
