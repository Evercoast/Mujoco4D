import { parsePly, parseVframe } from "./ply.js";
export const naturalCompare = (a, b) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
export class PlySequence {
  constructor(
    frames,
    duration,
    { cacheBytes = 256 * 1024 * 1024, transform = null } = {}
  ) {
    if (
      !frames.length ||
      frames[0].time !== 0 ||
      frames.some(
        (f, i) =>
          !Number.isFinite(f.time) || (i && f.time <= frames[i - 1].time)
      ) ||
      !Number.isFinite(duration) ||
      duration <= frames.at(-1).time
    )
      throw Error("Invalid sequence timestamps");
    if (
      frames.some((f) => !Number.isSafeInteger(f.id)) ||
      new Set(frames.map((f) => f.id)).size !== frames.length
    )
      throw Error("Frame IDs must be unique integers");
    if (
      transform &&
      (!Array.isArray(transform) ||
        transform.length !== 4 ||
        transform.some(
          (r) =>
            !Array.isArray(r) ||
            r.length !== 4 ||
            r.some((v) => !Number.isFinite(v))
        ) ||
        transform[3].some((v, i) => v !== (i === 3 ? 1 : 0)))
    )
      throw Error("Invalid capture transform");
    if (transform) {
      const a = transform;
      const determinant =
        a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) -
        a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
        a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
      if (Math.abs(determinant) < 1e-12)
        throw Error("Capture transform must be invertible");
    }
    this.frames = frames;
    this.duration = duration;
    this.transform = transform;
    this.cacheBytes = cacheBytes;
    this.cache = new Map();
    this.bytes = 0;
  }
  static fromFiles(files, fps) {
    if (!Number.isFinite(fps) || fps <= 0) throw Error("FPS must be positive");
    const sorted = Array.from(files)
      .filter((f) => /\.(ply|vframe)$/i.test(f.name))
      .sort((a, b) => naturalCompare(a.name, b.name));
    return new PlySequence(
      sorted.map((file, i) => ({
        id: i,
        time: i / fps,
        path: file.name,
        load: () => file.arrayBuffer(),
      })),
      sorted.length / fps
    );
  }
  static async fromManifest(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error(`Manifest HTTP ${response.status}`);
    const m = await response.json();
    if (m.version !== 1 || m.type !== "volumetric-sequence")
      throw Error("Unsupported manifest");
    const frames = m.frames.map((f) => ({
      ...f,
      load: async () => {
        const r = await fetch(new URL(f.path, response.url));
        if (!r.ok) throw Error(`Frame HTTP ${r.status}`);
        return r.arrayBuffer();
      },
    }));
    const sequence = new PlySequence(frames, m.duration, {
      transform: m.world_from_capture,
    });
    sequence.sourceUrl = response.url;
    return sequence;
  }
  indexAt(time, loop = false) {
    if (!Number.isFinite(time)) throw Error("Time must be finite");
    if (loop) time = ((time % this.duration) + this.duration) % this.duration;
    let lo = 0,
      hi = this.frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.frames[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }
  async frame(index) {
    if (!this.frames[index]) throw Error("Frame outside sequence");
    if (this.cache.has(index)) {
      const f = this.cache.get(index);
      this.cache.delete(index);
      this.cache.set(index, f);
      return f;
    }
    const source = this.frames[index],
      bytes = await source.load();
    if (source.sha256) {
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        (b) => b.toString(16).padStart(2, "0")
      ).join("");
      if (hash !== source.sha256)
        throw Error(`SHA256 mismatch: ${source.path}`);
    }
    const frame = /\.vframe$/i.test(source.path)
      ? parseVframe(bytes)
      : parsePly(bytes);
    frame.nbytes = [
      frame.positions,
      frame.rgba,
      frame.covariance,
      frame.faces,
      frame.sh,
    ].reduce((s, a) => s + (a?.byteLength ?? 0), 0);
    if (frame.nbytes <= this.cacheBytes) {
      while (this.bytes + frame.nbytes > this.cacheBytes && this.cache.size) {
        const k = this.cache.keys().next().value;
        this.bytes -= this.cache.get(k).nbytes;
        this.cache.delete(k);
      }
      this.cache.set(index, frame);
      this.bytes += frame.nbytes;
    }
    return frame;
  }
  close() {
    this.cache.clear();
    this.bytes = 0;
  }
}
