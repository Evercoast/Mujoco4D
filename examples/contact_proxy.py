"""Author a simple contact proxy and drive it from a measured pose track.

Replace this illustrative sphere/track with the customer's verified geometry and
tracking data. Use the same capture_time for track.apply and CaptureRenderer.observe.
"""

import mujoco
from volumetric_mujoco.proxies import MocapTrack

model = mujoco.MjModel.from_xml_string("""<mujoco><worldbody>
<body name="capture_proxy" mocap="true"><geom type="sphere" size=".1"/></body>
<body pos=".3 0 0"><freejoint/><geom type="sphere" size=".1" mass="1"/></body>
</worldbody></mujoco>""")
data = mujoco.MjData(model)
track = MocapTrack(
    "capture_proxy", [0, 1], [[0, 0, 0], [0.2, 0, 0]], [[1, 0, 0, 0], [1, 0, 0, 0]]
)
for time in [0, 0.5, 1]:
    track.apply(model, data, time)
    mujoco.mj_forward(model, data)
    print(f"capture_time={time:.1f}, contact_count={data.ncon}")
