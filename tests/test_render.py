import numpy as np
import pytest
from volumetric_mujoco import Frame, Camera, render


def camera():
    return Camera(32, 32, 30, 30, 16, 16, np.eye(4))


def test_occlusion_and_depth():
    f = Frame([[0, 0, 2]], [[1, 0, 0, 1]], [np.eye(3) * 0.01])
    bg = np.zeros((32, 32, 3))
    bg[:, :, 2] = 1
    hidden = render(f, camera(), background_rgb=bg, background_depth=np.ones((32, 32)))
    np.testing.assert_array_equal(hidden.rgb, bg)
    assert not hidden.capture_mask.any()
    visible = render(
        f, camera(), background_rgb=bg, background_depth=np.full((32, 32), 3)
    )
    assert visible.capture_mask[16, 16] and visible.rgb[16, 16, 0] > 0.5
    assert visible.depth[16, 16] == pytest.approx(2)


def test_order_independent_and_deterministic():
    xyz = np.array([[0, 0, 2], [0, 0, 3]])
    colors = np.array([[1, 0, 0, 0.8], [0, 1, 0, 0.8]])
    cov = np.tile(np.eye(3) * 0.01, (2, 1, 1))
    a = render(Frame(xyz, colors, cov), camera())
    b = render(Frame(xyz[::-1], colors[::-1], cov), camera())
    np.testing.assert_array_equal(a.rgb, b.rgb)
    assert a.rgb[16, 16, 0] > a.rgb[16, 16, 1]


def test_mesh_camera_and_near_clip():
    f = Frame([[-1, -1, 2], [1, -1, 2], [0, 1, 2]], np.ones((3, 4)), faces=[[0, 1, 2]])
    obs = render(f, camera())
    assert obs.capture_mask[16, 16]
    assert obs.depth[16, 16] == pytest.approx(2)
    f.positions[0, 2] = -0.2
    obs = render(f, camera())
    assert np.isfinite(obs.rgb).all() and obs.capture_mask.any()


def test_empty_and_behind_camera():
    empty = Frame(np.empty((0, 3)), np.empty((0, 4)))
    assert not render(empty, camera()).capture_mask.any()
    behind = Frame([[0, 0, -1]], [[1, 1, 1, 1]])
    assert not render(behind, camera()).capture_mask.any()


def test_invalid_camera():
    with pytest.raises(ValueError):
        Camera(32, 32, 0, 30, 16, 16, np.eye(4))
    with pytest.raises(ValueError):
        Camera(32, 32, 30, 30, 16, 16, np.diag([2, 2, 2, 1]))
