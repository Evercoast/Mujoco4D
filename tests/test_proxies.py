import numpy as np
import pytest
from volumetric_mujoco.proxies import MocapTrack


def test_explicit_proxy_creates_native_contacts_and_does_not_step():
    mujoco = pytest.importorskip("mujoco")
    model = mujoco.MjModel.from_xml_string(
        '<mujoco><worldbody><body name="proxy" mocap="true"><geom type="sphere" size=".1"/></body><body pos=".3 0 0"><freejoint/><geom type="sphere" size=".1"/></body></worldbody></mujoco>'
    )
    data = mujoco.MjData(model)
    track = MocapTrack(
        "proxy", [0, 1], [[0, 0, 0], [0.2, 0, 0]], [[1, 0, 0, 0], [-1, 0, 0, 0]]
    )
    track.apply(model, data, 0)
    mujoco.mj_forward(model, data)
    assert data.ncon == 0
    track.apply(model, data, 1)
    mujoco.mj_forward(model, data)
    assert data.ncon > 0
    assert data.time == 0
    track.apply(model, data, 0.5)
    np.testing.assert_allclose(data.mocap_pos[0], [0.1, 0, 0])
    np.testing.assert_allclose(data.mocap_quat[0], [1, 0, 0, 0])
