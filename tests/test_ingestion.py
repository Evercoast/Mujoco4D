from pathlib import Path
import json
import struct
import numpy as np
import pytest
from plyfile import PlyData, PlyElement
from volumetric_mujoco import Frame, Sequence, read_frame
from volumetric_mujoco.sequence import make_manifest


@pytest.mark.parametrize("text,endian", [(True, "<"), (False, "<"), (False, ">")])
def test_property_order_extra_elements_and_polygon(tmp_path, text, endian):
    v = np.array(
        [(255, 0.0, 0.0, 0.0, 12), (128, 1.0, 0.0, 0.0, 13), (0, 0.0, 1.0, 0.0, 14)],
        dtype=[("red", "u1"), ("z", "f8"), ("x", "f4"), ("y", "f4"), ("label", "i4")],
    )
    path = tmp_path / "mesh.ply"
    faces = np.empty(1, dtype=[("vertex_indices", "O")])
    faces[0] = (np.array([0, 1, 2], np.int32),)
    PlyData(
        [PlyElement.describe(v, "vertex"), PlyElement.describe(faces, "face")],
        text=text,
        byte_order=endian,
    ).write(path)
    frame = read_frame(path)
    assert frame.kind == "mesh" and frame.faces.tolist() == [[0, 1, 2]]
    assert frame.attributes["label"].tolist() == [12, 13, 14]
    np.testing.assert_array_equal(frame.positions, [[0, 0, 0], [0, 0, 1], [1, 0, 0]])


def test_gaussian_covariance_and_transform():
    root = Path(__file__).parents[1] / "examples/gaussians"
    f = read_frame(root / "frame_0000.ply")
    np.testing.assert_allclose(
        f.covariance[0], np.eye(3) * 0.035**2, rtol=1e-5, atol=1e-8
    )
    m = np.eye(4)
    m[:3, :3] *= 2
    m[:3, 3] = [1, 2, 3]
    transformed = f.transformed(m)
    np.testing.assert_allclose(
        transformed.positions, f.positions * 2 + [1, 2, 3], rtol=1e-6
    )
    np.testing.assert_allclose(transformed.covariance, f.covariance * 4)


def test_manifest_time_cache_integrity(tmp_path):
    for name in ["frame_10.ply", "frame_2.ply", "frame_1.ply"]:
        (tmp_path / name).write_text(
            "ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 1\n"
        )
    path = make_manifest(tmp_path, "30000/1001")
    seq = Sequence(path, cache_bytes=28)
    assert [f["path"] for f in seq.frames] == [
        "frame_1.ply",
        "frame_2.ply",
        "frame_10.ply",
    ]
    assert seq.index_at(seq.timestamps[1]) == 1
    assert seq.index_at(-1) == 0
    assert seq.index_at(seq.duration) == 2
    assert seq.index_at(seq.duration, policy="loop") == 0
    with pytest.raises(IndexError):
        seq.index_at(seq.duration, policy="error")
    for i in range(3):
        seq.frame(i)
    assert seq.cached_bytes <= 28
    seq.close()
    (tmp_path / "frame_1.ply").write_text("modified")
    with pytest.raises(ValueError, match="SHA256"):
        seq.frame(0)


@pytest.mark.parametrize(
    "mutation",
    [
        lambda m: m["frames"][0].update(path="../escape.ply"),
        lambda m: m["frames"][1].update(time=0),
        lambda m: m.update(duration=0.01),
        lambda m: m.update(world_from_capture=[[0] * 4] * 4),
        lambda m: m["frames"][1].update(id=0),
    ],
)
def test_invalid_manifest(tmp_path, mutation):
    m = {
        "version": 1,
        "type": "volumetric-sequence",
        "duration": 1,
        "frames": [
            {"id": 0, "time": 0, "path": "a.ply"},
            {"id": 1, "time": 0.5, "path": "b.ply"},
        ],
    }
    mutation(m)
    p = tmp_path / "sequence.json"
    p.write_text(json.dumps(m))
    with pytest.raises(ValueError):
        Sequence(p)


def test_vframe_roundtrip(tmp_path):
    h = json.dumps({"count": 1}).encode()
    data = np.array([1, 2, 3, 1, 0, 0, 0.8, 0.01, 0, 0, 0.02, 0, 0.03], dtype="<f4")
    p = tmp_path / "f.vframe"
    p.write_bytes(b"VMF1" + struct.pack("<I", len(h)) + h + data.tobytes())
    f = read_frame(p)
    np.testing.assert_allclose(f.covariance[0], np.diag([0.01, 0.02, 0.03]))
    p.write_bytes(p.read_bytes()[:-1])
    with pytest.raises(ValueError):
        read_frame(p)


def test_nonfinite_rejected():
    with pytest.raises(ValueError):
        Frame([[np.nan, 0, 1]], [[1, 1, 1, 1]])
    with pytest.raises(ValueError):
        Frame([[0, 0, 1]], [[1, 1, 1, 1]], [[[-1, 0, 0], [0, 1, 0], [0, 0, 1]]])
