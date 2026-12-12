// Standalone PLY parser. No Evercoast SDK or network dependency.
const types = {
  char: [1, "getInt8"],
  int8: [1, "getInt8"],
  uchar: [1, "getUint8"],
  uint8: [1, "getUint8"],
  short: [2, "getInt16"],
  int16: [2, "getInt16"],
  ushort: [2, "getUint16"],
  uint16: [2, "getUint16"],
  int: [4, "getInt32"],
  int32: [4, "getInt32"],
  uint: [4, "getUint32"],
  uint32: [4, "getUint32"],
  float: [4, "getFloat32"],
  float32: [4, "getFloat32"],
  double: [8, "getFloat64"],
  float64: [8, "getFloat64"],
};
export function covariance(scale, q) {
  const norm = Math.hypot(...q);
  if (!norm || !Number.isFinite(norm))
    throw Error("Invalid Gaussian quaternion");
  const [w, x, y, z] = q.map((v) => v / norm);
  const r = [
    1 - 2 * (y * y + z * z),
    2 * (x * y - z * w),
    2 * (x * z + y * w),
    2 * (x * y + z * w),
    1 - 2 * (x * x + z * z),
    2 * (y * z - x * w),
    2 * (x * z - y * w),
    2 * (y * z + x * w),
    1 - 2 * (x * x + y * y),
  ];
  const dot = (i, j) =>
    [0, 1, 2].reduce(
      (s, k) => s + r[i * 3 + k] * r[j * 3 + k] * scale[k] ** 2,
      0
    );
  return [dot(0, 0), dot(0, 1), dot(0, 2), dot(1, 1), dot(1, 2), dot(2, 2)];
}
export function parsePly(buffer) {
  const bytes = new Uint8Array(buffer);
  let end = -1;
  const text = new TextDecoder().decode(
    bytes.subarray(0, Math.min(bytes.length, 1_000_000))
  );
  const match = /end_header\r?\n/.exec(text);
  if (!match || !text.startsWith("ply")) throw Error("Invalid PLY header");
  end = new TextEncoder().encode(
    text.slice(0, match.index + match[0].length)
  ).length;
  const elements = [];
  let current, format;
  for (const line of text.slice(0, match.index).split(/\r?\n/)) {
    const p = line.trim().split(/\s+/);
    if (p[0] === "format") format = p[1];
    if (p[0] === "element") {
      const count = Number(p[2]);
      if (!Number.isSafeInteger(count) || count < 0 || count > 50_000_000)
        throw Error("Invalid PLY element count");
      elements.push((current = { name: p[1], count, properties: [] }));
    }
    if (p[0] === "property") {
      if (!current) throw Error("Property before element");
      const prop =
        p[1] === "list"
          ? { name: p[4], type: p[3], list: p[2] }
          : { name: p[2], type: p[1] };
      if (!types[prop.type] || (prop.list && !types[prop.list]))
        throw Error("Unsupported PLY scalar type");
      current.properties.push(prop);
    }
  }
  if (!["ascii", "binary_little_endian", "binary_big_endian"].includes(format))
    throw Error("Unsupported PLY encoding");
  const vertex = elements.find((e) => e.name === "vertex");
  if (!vertex) throw Error("PLY has no vertices");
  const props = new Map(vertex.properties.map((p) => [p.name, p]));
  if (!["x", "y", "z"].every((p) => props.has(p)))
    throw Error("PLY requires x, y, z");
  const gs = [
    "scale_0",
    "scale_1",
    "scale_2",
    "rot_0",
    "rot_1",
    "rot_2",
    "rot_3",
    "opacity",
  ];
  const gaussian = gs.every((p) => props.has(p));
  if (gs.filter((p) => p !== "opacity").some((p) => props.has(p)) && !gaussian)
    throw Error("Incomplete Gaussian properties");
  let offset = end,
    token = 0;
  const tokens =
    format === "ascii"
      ? new TextDecoder().decode(bytes.subarray(end)).trim().split(/\s+/)
      : null;
  const view = new DataView(buffer);
  const scalar = (type) => {
    const [size, method] = types[type];
    let value;
    if (tokens) {
      if (token >= tokens.length) throw Error("Truncated ASCII PLY");
      value = Number(tokens[token++]);
    } else {
      if (offset + size > buffer.byteLength)
        throw Error("Truncated binary PLY");
      value = view[method](offset, format === "binary_little_endian");
      offset += size;
    }
    if (!Number.isFinite(value)) throw Error("Non-finite PLY value");
    return value;
  };
  const count = vertex.count,
    positions = new Float32Array(count * 3),
    rgba = new Float32Array(count * 4),
    cov = gaussian ? new Float32Array(count * 6) : null,
    faces = [];
  const rgbNames = ["red", "green", "blue"].every((k) => props.has(k))
    ? ["red", "green", "blue"]
    : ["r", "g", "b"];
  const hasRgb = rgbNames.every((k) => props.has(k));
  const hasDC = [0, 1, 2].every((k) => props.has("f_dc_" + k));
  const rest = [...props.keys()]
    .filter((k) => k.startsWith("f_rest_"))
    .sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));
  const dims = rest.length / 3;
  if (
    rest.length &&
    (!hasDC ||
      ![3, 8, 15].includes(dims) ||
      rest.some((k, i) => k !== `f_rest_${i}`))
  )
    throw Error("Incomplete PLY SH coefficients");
  const sh = hasDC ? new Float32Array(count * (dims + 1) * 3) : null;
  for (const e of elements)
    for (let i = 0; i < e.count; i++) {
      const row = {};
      for (const p of e.properties) {
        if (p.list) {
          const n = scalar(p.list);
          if (!Number.isSafeInteger(n) || n < 0 || n > 10_000_000)
            throw Error("Invalid PLY list length");
          const list = [];
          for (let j = 0; j < n; j++) {
            const value = scalar(p.type);
            if (e.name === "face") list.push(value);
          }
          row[p.name] = list;
        } else row[p.name] = scalar(p.type);
      }
      if (e.name === "vertex") {
        positions.set([row.x, row.y, row.z], i * 3);
        if (sh)
          for (let c = 0; c < 3; c++) {
            sh[i * (dims + 1) * 3 + c] = row[`f_dc_${c}`];
            for (let k = 0; k < dims; k++)
              sh[(i * (dims + 1) + k + 1) * 3 + c] =
                row[`f_rest_${c * dims + k}`];
          }
        const colors = hasDC
          ? [0, 1, 2].map((k) =>
              Math.max(
                0,
                Math.min(1, 0.5 + 0.28209479177387814 * row["f_dc_" + k])
              )
            )
          : hasRgb
          ? rgbNames.map(
              (k) => row[k] / (/float|double/.test(props.get(k).type) ? 1 : 255)
            )
          : [0.7, 0.7, 0.7];
        const alpha = gaussian
          ? 1 / (1 + Math.exp(-Math.max(-80, Math.min(80, row.opacity))))
          : props.has("alpha")
          ? row.alpha / (/float|double/.test(props.get("alpha").type) ? 1 : 255)
          : 1;
        if ([...colors, alpha].some((v) => v < 0 || v > 1))
          throw Error("PLY colors must be uchar 0..255 or floats 0..1");
        rgba.set([...colors, alpha], i * 4);
        if (gaussian) {
          const scales = [0, 1, 2].map((k) => {
            const x = row["scale_" + k];
            if (Math.abs(x) > 40) throw Error("Extreme log scale");
            return Math.exp(x);
          });
          cov.set(
            covariance(
              scales,
              [0, 1, 2, 3].map((k) => row["rot_" + k])
            ),
            i * 6
          );
        }
      }
      if (e.name === "face") {
        const f = row.vertex_indices ?? row.vertex_index;
        if (!Array.isArray(f) || f.length < 3)
          throw Error("Invalid face indices");
        if (f.some((x) => !Number.isInteger(x) || x < 0 || x >= count))
          throw Error("Face index out of bounds");
        for (let j = 1; j < f.length - 1; j++) faces.push(f[0], f[j], f[j + 1]);
      }
    }
  if (gaussian && faces.length)
    throw Error("Ambiguous PLY: both Gaussian parameters and faces");
  if (!positions.every(Number.isFinite) || (cov && !cov.every(Number.isFinite)))
    throw Error("Float32 overflow");
  return {
    count,
    positions,
    rgba,
    covariance: cov,
    faces: faces.length ? new Uint32Array(faces) : null,
    kind: gaussian ? "gaussians" : faces.length ? "mesh" : "points",
    sh,
    shDegree: sh ? Math.sqrt(dims + 1) - 1 : 0,
  };
}

export function parseVframe(buffer) {
  const view = new DataView(buffer);
  if (
    buffer.byteLength < 8 ||
    ![0x31464d56, 0x32464d56].includes(view.getUint32(0, true))
  )
    throw Error("Invalid VMF1 header");
  const length = view.getUint32(4, true);
  if (length > 1_000_000 || length + 8 > buffer.byteLength)
    throw Error("Invalid VMF1 metadata size");
  const meta = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 8, length))
  );
  const n = meta.count,
    version2 = view.getUint32(0, true) === 0x32464d56;
  const degree = meta.sh_degree_exported ?? 0,
    k = (degree + 1) ** 2;
  if (![0, 1, 2, 3].includes(degree)) throw Error("Invalid vframe SH degree");
  if (
    !Number.isSafeInteger(n) ||
    n < 0 ||
    8 + length + n * (52 + (version2 ? k * 12 : 0)) !== buffer.byteLength
  )
    throw Error("Invalid VMF1 count");
  const positions = new Float32Array(n * 3),
    rgba = new Float32Array(n * 4),
    covariance = new Float32Array(n * 6);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < 13; j++) {
      const value = view.getFloat32(8 + length + (i * 13 + j) * 4, true);
      if (!Number.isFinite(value)) throw Error("Non-finite VMF1 value");
      if (j < 3) positions[i * 3 + j] = value;
      else if (j < 7) rgba[i * 4 + j - 3] = value;
      else covariance[i * 6 + j - 7] = value;
    }
  const sh = version2 ? new Float32Array(n * k * 3) : null;
  if (sh)
    for (let i = 0; i < sh.length; i++) {
      sh[i] = view.getFloat32(8 + length + n * 52 + i * 4, true);
      if (!Number.isFinite(sh[i])) throw Error("Non-finite vframe SH");
    }
  return {
    sh,
    shDegree: degree,
    count: n,
    positions,
    rgba,
    covariance,
    faces: null,
    kind: "gaussians",
    metadata: meta,
  };
}
