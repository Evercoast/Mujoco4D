"""Optional Gymnasium wrapper; assumes env.unwrapped exposes MuJoCo model and data.

Use with a task that defines the requested named camera. This wrapper adds visual
observations; it does not change the task's dynamics, actions, rewards or termination.
"""

import gymnasium as gym
import numpy as np
from volumetric_mujoco.mujoco import CaptureRenderer


class VolumetricObservation(gym.ObservationWrapper):
    def __init__(self, env, sequence, camera, *, width=160, height=120):
        super().__init__(env)
        self.camera = camera
        self.capture = CaptureRenderer(
            env.unwrapped.model, sequence, width=width, height=height, policy="loop"
        )
        self.observation_space = gym.spaces.Dict(
            {
                "state": env.observation_space,
                "capture_rgb": gym.spaces.Box(
                    0, 255, (height, width, 3), dtype=np.uint8
                ),
                "capture_alpha": gym.spaces.Box(
                    0, 1, (height, width), dtype=np.float32
                ),
            }
        )

    def observation(self, observation):
        image, self.last_capture_metadata = self.capture.observe(
            self.env.unwrapped.data, self.camera
        )
        return {
            "state": observation,
            "capture_rgb": np.rint(image.rgb * 255).astype(np.uint8),
            "capture_alpha": image.alpha,
        }

    def close(self):
        self.capture.close()
        super().close()
