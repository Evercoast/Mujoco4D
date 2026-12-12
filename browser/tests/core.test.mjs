import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parsePly, covariance, parseVframe } from "../src/ply.js";
import { PlySequence } from "../src/sequence.js";
import { exportEczFrame } from "../src/ecz-export.js";
const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
for (const kind of ["gaussians", "points", "meshes"])
  for (const i of [0, 1, 2])
    test(`${kind}: encoding ${i}`, async () => {
      const b = await readFile(
        new URL(`../../examples/${kind}/frame_000${i}.ply`, import.meta.url)
      );
      const f = parsePly(ab(b));
      assert.equal(
        f.kind,
        { gaussians: "gaussians", points: "points", meshes: "mesh" }[kind]
      );
      assert.ok(f.count > 0);
      if (f.covariance)
        assert.ok(Math.abs(f.covariance[0] - 0.035 ** 2) < 1e-7);
    });
test("quaternion normalization and anisotropy", () => {
  const c = covariance([1, 2, 3], [2, 0, 0, 0]);
  assert.deepEqual(c, [1, 0, 0, 4, 0, 9]);
  assert.throws(() => covariance([1, 1, 1], [0, 0, 0, 0]));
});
test("timestamp boundaries and cache budget", async () => {
  const b = ab(
    await readFile(
      new URL("../../examples/points/frame_0000.ply", import.meta.url)
    )
  );
  const frames = [0, 0.1, 0.2].map((time, id) => ({
    time,
    id,
    path: "a.ply",
    load: async () => b,
  }));
  const s = new PlySequence(frames, 0.3, { cacheBytes: 1 });
  assert.equal(s.indexAt(0.1), 1);
  assert.equal(s.indexAt(0.3, true), 0);
  assert.equal(s.indexAt(-1), 0);
  assert.equal(s.indexAt(1), 2);
  await s.frame(1);
  assert.equal(s.bytes, 0);
  assert.throws(() => s.indexAt(NaN));
});
test("invalid files fail explicitly", () => {
  assert.throws(() => parsePly(new ArrayBuffer(10)));
  assert.throws(() => parseVframe(new ArrayBuffer(10)));
});
test("public SDK snapshot exports full SH and validates frame identity", async () => {
  const sh = Float32Array.from({ length: 48 }, (_, i) => i / 100);
  const capture = {
    version: "test-build",
    player: {
      currentFrameNumber: 7,
      snapshotGaussianFrame: async () => ({
        version: 1,
        frameNumber: 7,
        timestamp: 0.2,
        pointCount: 1,
        positions: new Float32Array([1, 2, 3]),
        covariance: new Float32Array([1, 0, 0, 1, 0, 1]),
        rgba: new Float32Array([1, 0, 0, 1]),
        shDegree: 3,
        shCoefficients: sh,
      }),
    },
  };
  const result = await exportEczFrame(capture),
    f = parseVframe(result.buffer);
  assert.deepEqual([...f.sh], [...sh]);
  assert.equal(result.metadata.sh_degree_exported, 3);
  capture.player.currentFrameNumber = 8;
  await assert.rejects(() => exportEczFrame(capture), /mismatch/);
});
test("snapshot export accepts playback advancing while the SDK converts the frame", async () => {
  const player = { currentFrameNumber: 7 };
  player.snapshotGaussianFrame = async () => {
    player.currentFrameNumber = 8; // the worker answers after the next frame is showing
    return {
      version: 1,
      frameNumber: 7,
      timestamp: 0.2,
      pointCount: 1,
      positions: new Float32Array([1, 2, 3]),
      covariance: new Float32Array([1, 0, 0, 1, 0, 1]),
      rgba: new Float32Array([1, 0, 0, 1]),
      shDegree: 0,
      shCoefficients: new Float32Array(3),
    };
  };
  const result = await exportEczFrame({ version: "test-build", player });
  assert.equal(result.metadata.source_frame_id, 7);
});
test("unsupported SDK requires the public API instead of private fallback", async () => {
  await assert.rejects(() => exportEczFrame({ player: {} }), /snapshot API/);
});
