import os
from pathlib import Path
import numpy as np
import pytest
from volumetric_mujoco import Sequence, Camera


def test_native_camera_pose_and_no_simulation_mutation():
    mj = pytest.importorskip("mujoco")
    root = Path(__file__).parents[1] / "examples"
    m = mj.MjModel.from_xml_path(str(root / "scene.xml"))
    d = mj.MjData(m)
    mj.mj_forward(m, d)
    c = Camera.from_mujoco(m, d, "front", 160, 120)
    np.testing.assert_allclose(c.world_from_camera[:3, 2], [0, 1, 0], atol=1e-7)
    assert c.fx == pytest.approx(120 / (2 * np.tan(np.pi / 8)))
    with pytest.raises(ValueError):
        Camera.from_mujoco(m, d, "missing", 160, 120)


@pytest.mark.skipif(
    os.environ.get("TEST_MUJOCO_GL") != "1",
    reason="Explicit native graphics integration test",
)
def test_camera_observation_contains_capture_and_preserves_state():
    import mujoco as mj
    from volumetric_mujoco.mujoco import CaptureRenderer

    root = Path(__file__).parents[1] / "examples"
    seq = Sequence(root / "gaussians/sequence.json")
    m = mj.MjModel.from_xml_path(str(root / "scene.xml"))
    d = mj.MjData(m)
    mj.mj_forward(m, d)
    before = d.qpos.copy()
    with CaptureRenderer(m, seq, width=160, height=120) as renderer:
        a, ma = renderer.observe(d, "front")
        b, mb = renderer.observe(d, "front")
    assert a.capture_mask.sum() > 20
    np.testing.assert_array_equal(a.rgb, b.rgb)
    np.testing.assert_array_equal(d.qpos, before)
    assert d.time == 0 and ma["source_frame_id"] == 0
