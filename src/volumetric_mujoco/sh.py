"""Real spherical harmonics through degree 3 in the standard 3DGS ordering."""

import numpy as np


def colors(frame, camera_position):
    if frame.sh is None:
        return frame.rgba[:, :3]
    d = (frame.positions - camera_position) @ frame.sh_from_world.T
    d /= np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-12)
    x, y, z = d.T
    xx, yy, zz = x * x, y * y, z * z
    basis = [np.full(len(d), 0.28209479177387814)]
    if frame.sh.shape[1] >= 4:
        basis += [
            -0.4886025119029199 * y,
            0.4886025119029199 * z,
            -0.4886025119029199 * x,
        ]
    if frame.sh.shape[1] >= 9:
        basis += [
            1.0925484305920792 * x * y,
            -1.0925484305920792 * y * z,
            0.31539156525252005 * (2 * zz - xx - yy),
            -1.0925484305920792 * x * z,
            0.5462742152960396 * (xx - yy),
        ]
    if frame.sh.shape[1] == 16:
        basis += [
            -0.5900435899266435 * y * (3 * xx - yy),
            2.890611442640554 * x * y * z,
            -0.4570457994644658 * y * (4 * zz - xx - yy),
            0.3731763325901154 * z * (2 * zz - 3 * xx - 3 * yy),
            -0.4570457994644658 * x * (4 * zz - xx - yy),
            1.445305721320277 * z * (xx - yy),
            -0.5900435899266435 * x * (xx - 3 * yy),
        ]
    return np.maximum(
        0, 0.5 + np.einsum("nk,nkc->nc", np.stack(basis, axis=1), frame.sh)
    ).astype(np.float32)
