"""Run from the package root: python examples/replay.py"""

from pathlib import Path
import mujoco
from volumetric_mujoco import Sequence
from volumetric_mujoco.mujoco import CaptureRenderer

root = Path(__file__).parent
sequence = Sequence(root / "gaussians/sequence.json")
model = mujoco.MjModel.from_xml_path(str(root / "scene.xml"))
data = mujoco.MjData(model)
with CaptureRenderer(model, sequence, width=160, height=120, policy="loop") as capture:
    for step in range(10):
        # A lab's policy owns data.ctrl and mj_step. The capture renderer does not.
        mujoco.mj_step(model, data)
        mujoco.mj_forward(model, data)
        observation, metadata = capture.observe(data, "front")
        print(
            metadata["simulation_time"],
            metadata["source_frame_id"],
            observation.rgb.shape,
        )
