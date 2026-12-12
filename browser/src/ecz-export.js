// Public WebSDK snapshot API. No renderer-private fields or release-number checks.
export async function exportEczFrame(capture) {
  if (!capture?.player?.snapshotGaussianFrame)
    throw Error(
      "This SDK has no Gaussian snapshot API. Run npm run prepare:vendor with @evercoast/three 2.6.0 or later."
    );
  // The SDK snapshots the frame showing when called and converts it in a worker, so playback may move on
  // meanwhile: check the snapshot against the frame that was showing, not the one showing once it resolves.
  const showing = capture.player.currentFrameNumber;
  const s = await capture.player.snapshotGaussianFrame();
  if (s.version !== 1 || s.frameNumber !== showing)
    throw Error("Unsupported snapshot contract or source-frame mismatch");
  const metadata = {
    count: s.pointCount,
    source_frame_id: s.frameNumber,
    source_timestamp: s.timestamp,
    sdk_version: capture.version,
    snapshot_version: s.version,
    source_format: "ecz",
    coordinates: "WebSDK local coordinates, Y-up",
    sh_degree_source: s.shDegree,
    sh_degree_exported: s.shDegree,
    sh_layout: "splat-coefficient-rgb",
    loss: "Decoded quantization retained; pre-encoding precision cannot be recovered",
  };
  const header = new TextEncoder().encode(JSON.stringify(metadata));
  const buffer = new ArrayBuffer(
    8 + header.length + (s.pointCount * 13 + s.shCoefficients.length) * 4
  );
  const view = new DataView(buffer);
  view.setUint32(0, 0x32464d56, true); // VMF2: base VMF1 records, followed by full SH
  view.setUint32(4, header.length, true);
  new Uint8Array(buffer, 8, header.length).set(header);
  let offset = 8 + header.length;
  const write = (value) => {
    if (!Number.isFinite(value)) throw Error("Non-finite snapshot data");
    view.setFloat32(offset, value, true);
    offset += 4;
  };
  for (let i = 0; i < s.pointCount; i++) {
    s.positions.subarray(i * 3, i * 3 + 3).forEach(write);
    s.rgba.subarray(i * 4, i * 4 + 4).forEach(write);
    s.covariance.subarray(i * 6, i * 6 + 6).forEach(write);
  }
  s.shCoefficients.forEach(write);
  return { buffer, metadata };
}
