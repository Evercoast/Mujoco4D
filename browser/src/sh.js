export function splatColor(frame, i, camera) {
  const k = (frame.shDegree + 1) ** 2,
    p = frame.positions;
  let x = p[i * 3] - camera.x,
    y = p[i * 3 + 1] - camera.y,
    z = p[i * 3 + 2] - camera.z;
  const length = Math.hypot(x, y, z) || 1;
  x /= length;
  y /= length;
  z /= length;
  const xx = x * x,
    yy = y * y,
    zz = z * z;
  const basis = [
    0.28209479177387814,
    -0.4886025119029199 * y,
    0.4886025119029199 * z,
    -0.4886025119029199 * x,
    1.0925484305920792 * x * y,
    -1.0925484305920792 * y * z,
    0.31539156525252005 * (2 * zz - xx - yy),
    -1.0925484305920792 * x * z,
    0.5462742152960396 * (xx - yy),
    -0.5900435899266435 * y * (3 * xx - yy),
    2.890611442640554 * x * y * z,
    -0.4570457994644658 * y * (4 * zz - xx - yy),
    0.3731763325901154 * z * (2 * zz - 3 * xx - 3 * yy),
    -0.4570457994644658 * x * (4 * zz - xx - yy),
    1.445305721320277 * z * (xx - yy),
    -0.5900435899266435 * x * (xx - 3 * yy),
  ];
  return [0, 1, 2].map((c) =>
    Math.max(
      0,
      0.5 +
        basis
          .slice(0, k)
          .reduce((s, b, j) => s + b * frame.sh[(i * k + j) * 3 + c], 0)
    )
  );
}
