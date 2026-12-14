// Captures in the scene: an ECZ played by the WebSDK, or a PLY/vframe sequence drawn by CaptureView. Both share one
// interface, so the app plays and seeks every capture on one timeline. `node` holds the capture in the scene: it is
// placed, moved by the gizmo and hidden. `object` is the capture's own object inside it, turned to the source's up
// axis and given a sequence manifest's transform.
import * as THREE from "three";
import { CaptureView } from "./capture-view.js";
import { WebSdkCapture } from "./websdk.js";

let nextId = 1;
class CaptureAsset {
  constructor(name) {
    this.id = nextId++;
    this.name = name;
    this.node = new THREE.Group();
    this.node.name = name;
    this.object = null;
    this.ready = false;
    this.closed = false;
    // Placement in the scene: `node` takes the position, rotation (degrees, XYZ order) and uniform scale, which
    // the gizmo moves, and `object` the source up axis.
    this.placement = { up: "z", scale: 1, position: [0, 0, 0], rotation: [0, 0, 0] };
    // A sequence manifest's world_from_capture, applied before the placement.
    this.transform = null;
  }
  get lastTime() {
    return Math.max(0, this.duration - 1e-8);
  }
  get visible() {
    return this.node.visible;
  }
  set visible(value) {
    this.node.visible = value;
  }
}

export class EczAsset extends CaptureAsset {
  kind = "ecz";
  // The player is playing, and hasn't reached its end.
  running = false;
  // source: an ECZ URL or File. renderer: a three.js renderer, or a render system shared with other captures
  // (or a promise of one).
  constructor(renderer, source, { workerRoot } = {}) {
    super(
      typeof source === "string"
        ? decodeURIComponent(new URL(source, location.href).pathname.split("/").pop()) || source
        : source.name
    );
    this.source = source;
    this.capture = new WebSdkCapture(renderer, workerRoot ? { workerRoot } : {});
    this.placement.up = "y";
  }
  async open() {
    this.object = await this.capture.open(this.source);
    if (this.closed) {
      this.capture.close();
      return;
    }
    this.node.add(this.object);
    this.ready = true;
  }
  get player() {
    return this.capture.player;
  }
  get duration() {
    return this.player?.duration ?? 0;
  }
  get frameRate() {
    return this.player?.originalFrameRate ?? 30;
  }
  get format() {
    return "ECZ / WebSDK " + this.capture.version;
  }
  get frameId() {
    return this.player?.currentFrameNumber;
  }
  get primitiveCount() {
    return this.player?.currentPrimitiveCount ?? 0;
  }
  // The player's own time, which the timeline follows while it plays.
  get time() {
    return this.player?.currentTime || 0;
  }
  async seek(t) {
    this.running = false;
    await this.capture.seek(Math.min(t, this.lastTime));
  }
  // Plays from where the last seek left it, unless time t is at or past this capture's end.
  async play(t) {
    if (t >= this.duration - 0.5 / this.frameRate) return;
    this.running = true;
    await this.player.play();
  }
  pause() {
    this.running = false;
    this.player?.pause();
  }
  // Called every frame, playing or not: the SDK decodes and uploads frames here.
  update() {
    this.capture.update();
    const player = this.player;
    // The SDK stops at its last frame, up to a frame before its duration.
    if (
      this.running &&
      !player.isPlaying &&
      !player.isSeeking &&
      player.currentTime >= this.duration - 1.5 / this.frameRate
    )
      this.running = false;
  }
  close() {
    this.closed = true;
    this.running = false;
    if (this.object) this.node.remove(this.object);
    this.capture.close();
  }
}

export class PlyAsset extends CaptureAsset {
  kind = "ply";
  // load: resolves to the PlySequence, e.g. by fetching its manifest.
  constructor(name, load, { webgpu = false } = {}) {
    super(name);
    this.load = load;
    this.view = new CaptureView({ webgpu });
    this.object = this.view.group;
    this.index = -1;
    // A frame is loading during playback; the timeline waits for it.
    this.pending = false;
  }
  async open() {
    const sequence = await this.load();
    if (this.closed) {
      sequence.close();
      return;
    }
    this.sequence = sequence;
    this.transform = sequence.transform;
    this.node.add(this.object);
    this.ready = true;
  }
  get duration() {
    return this.sequence.duration;
  }
  get frameRate() {
    const frames = this.sequence.frames;
    return frames.length > 1 ? 1 / (frames[1].time - frames[0].time) : 30;
  }
  get format() {
    return "PLY / normalized frames";
  }
  get frameId() {
    return this.sequence.frames[this.index]?.id;
  }
  get primitiveCount() {
    return this.view.frame?.count ?? 0;
  }
  async seek(t) {
    const i = this.sequence.indexAt(Math.min(t, this.lastTime));
    const frame = await this.sequence.frame(i);
    if (this.closed) return;
    this.view.setFrame(frame);
    this.index = i;
  }
  // During playback: start loading the frame for time t, if it isn't the one shown. Errors go to onError.
  show(t, onError) {
    if (this.pending) return;
    const i = this.sequence.indexAt(Math.min(t, this.lastTime));
    if (i === this.index) return;
    this.pending = true;
    this.sequence
      .frame(i)
      .then((frame) => {
        if (this.closed) return;
        this.view.setFrame(frame);
        this.index = i;
      })
      .catch(onError)
      .finally(() => (this.pending = false));
  }
  close() {
    this.closed = true;
    this.sequence?.close();
    this.view.close();
  }
}
