import numpy as np
import pytest
from volumetric_mujoco import Camera, Frame, render
from volumetric_mujoco.sh import colors


def test_compiled_matches_reference_with_occlusion_and_full_sh():
    pytest.importorskip("numba")
    from volumetric_mujoco.accelerated import render as fast

    rng = np.random.default_rng(12)
    n = 150
    xyz = rng.uniform([-1, -1, 0.1], [1, 1, 4], (n, 3))
    q = rng.normal(size=(n, 3, 3)) * 0.04
    frame = Frame(
        xyz,
        rng.uniform(0.05, 1, (n, 4)),
        q @ q.transpose(0, 2, 1),
        sh=rng.normal(0, 0.1, (n, 16, 3)),
    )
    camera = Camera(64, 48, 50, 50, 32, 24, np.eye(4))
    bg = rng.uniform(0, 1, (48, 64, 3))
    depth = np.full((48, 64), 3.0)
    depth[:, :20] = 1.2
    a = render(frame, camera, background_rgb=bg, background_depth=depth)
    b = fast(frame, camera, background_rgb=bg, background_depth=depth)
    np.testing.assert_allclose(a.rgb, b.rgb, atol=2e-6)
    np.testing.assert_allclose(a.depth, b.depth, atol=2e-6)
    np.testing.assert_allclose(a.alpha, b.alpha, atol=2e-6)
    np.testing.assert_array_equal(a.capture_mask, b.capture_mask)


def test_sh_direction_and_affine_transform():
    sh = np.zeros((1, 4, 3))
    sh[0, 3, 0] = 0.5
    frame = Frame([[0, 0, 2]], [[0.5, 0.5, 0.5, 1]], sh=sh)
    a = colors(frame, np.array([1, 0, 2]))
    b = colors(frame, np.array([-1, 0, 2]))
    assert a[0, 0] > 0.5 and b[0, 0] < 0.5
    m = np.array([[0, -2, 0, 3], [2, 0, 0, 4], [0, 0, 2, 5], [0, 0, 0, 1.0]])
    c = colors(frame.transformed(m), (m @ np.array([1, 0, 2, 1]))[:3])
    np.testing.assert_allclose(a, c, atol=1e-6)


def test_vmf2_full_sh(tmp_path):
    import json, struct
    from volumetric_mujoco.frame import read_frame

    meta = json.dumps({"count": 1, "sh_degree_exported": 3}).encode()
    base = np.array([1, 2, 3, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1], dtype="<f4")
    sh = np.arange(48, dtype="<f4") / 100
    p = tmp_path / "test.vframe"
    p.write_bytes(
        b"VMF2" + struct.pack("<I", len(meta)) + meta + base.tobytes() + sh.tobytes()
    )
    f = read_frame(p)
    np.testing.assert_array_equal(f.sh.reshape(-1), sh)
    p.write_bytes(p.read_bytes()[:-4])
    with pytest.raises(ValueError):
        read_frame(p)
