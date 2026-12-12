"""Optional NVIDIA runner; requires a MJWarp build with the documented splat APIs.

Run on a CUDA host. No GPU result is claimed by this package's macOS validation.
"""

from pathlib import Path
import mujoco
import mujoco_warp as mjw
import warp as wp
from volumetric_mujoco import Sequence
from volumetric_mujoco.warp import WarpCapture

root = Path(__file__).parent
with wp.ScopedDevice("cuda:0"):
    model = mujoco.MjModel.from_xml_path(str(root / "scene.xml"))
    data = mujoco.MjData(model)
    mujoco.mj_forward(model, data)
    m = mjw.put_model(model)
    d = mjw.put_data(model, data)
    sequence = Sequence(root / "gaussians/sequence.json")
    capture = WarpCapture(model, nworld=1, cam_res=(160, 120), render_rgb=True)
    for i in range(len(sequence.frames)):
        target = sequence.timestamps[i]
        while float(d.time.numpy()[0]) + model.opt.timestep <= target + 1e-10:
            mjw.step(m, d)
        capture.update(sequence.frame(i))
        context = capture.render(m, d)
        wp.synchronize()
        print(i, context.rgb.shape)
