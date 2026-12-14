// Public WebSDK playback adapter; the caller owns the renderer, scene and physics clock.
const defaultModuleUrl = new URL("../vendor/evercoast-three.js", import.meta.url)
  .href;
export class WebSdkCapture {
  // A render system to share between captures: with WebGPU the SDK sorts the splats of all the captures of one
  // render system together, so overlapping captures blend in the right order. Pass it, or a promise of it, to
  // the constructor in place of the renderer.
  static async createRenderSystem(
    renderer,
    options = {},
    moduleUrl = defaultModuleUrl
  ) {
    const sdk = await import(moduleUrl);
    return new sdk.EvercoastThreeJSRenderSystem(renderer, options);
  }
  // renderer: a three.js renderer, or an EvercoastThreeJSRenderSystem (or a promise of one).
  constructor(
    renderer,
    {
      workerRoot = new URL("../vendor/workers/", import.meta.url).href,
      moduleUrl = defaultModuleUrl,
    } = {}
  ) {
    this.renderer = renderer;
    this.workerRoot = workerRoot;
    this.moduleUrl = moduleUrl;
  }
  // source: an ECZ/ECM URL, or a local ECZ File/Blob (e.g. from a file input or a drop).
  async open(source) {
    let name = source,
      options;
    if (typeof source !== "string") {
      // The SDK reads content with HTTP Range requests, which blob: URLs answer, so the file is read
      // in parts as it plays rather than loaded into memory. As the resolveRequest docs describe, it's
      // opened by a stable name ending in its extension and each request is resolved to the blob URL.
      this.objectUrl = URL.createObjectURL(source);
      const url = this.objectUrl;
      name = "local.ecz";
      options = { resolveRequest: () => ({ url }) };
    }
    const sdk = await import(this.moduleUrl);
    this.version = sdk.VERSION ?? globalThis.Evercoast?.VERSION;
    const config = new sdk.PlayerApiConfig();
    config.maxFramerate = 120;
    config.root = new URL(this.workerRoot, document.baseURI).href;
    this.player = sdk.createPlayerApi(await this.renderer, config);
    this.player.loop = false;
    this.player.muted = true;
    this.error = null;
    this.player.onError.add(
      (reason) => (this.error = Error(`Evercoast playback error ${reason}`))
    );
    // The SDK's default reader settings, as Evercoast's own player uses, with the capture metadata requested.
    this.mesh = await this.player.open(
      name,
      { requestMetaData: true },
      options
    );
    this.player.pause();
    return this.mesh;
  }
  update() {
    if (this.error) throw this.error;
    this.player?.update();
  }
  async seek(time, { timeout = 30000 } = {}) {
    if (!this.player || time < 0 || time >= this.player.duration)
      throw Error("Seek outside capture duration");
    this.player.pause();
    // The duration is rounded (8 frames at 30 fps is 0.266667 s, past the content's end at 8/30 s), and the
    // player never finishes a seek past the content's end, so seek no later than within the last frame.
    const rate = this.player.originalFrameRate,
      frames = Math.round(this.player.duration * rate),
      at = Math.min(time, frames / rate - 1e-6),
      target =
        this.player.originalFrameRange.start +
        Math.min(frames - 1, Math.floor(at * rate + 1e-6));
    if (!this.player.seek(at)) throw Error("WebSDK rejected seek");
    const start = performance.now();
    while (performance.now() - start < timeout) {
      this.update();
      if (!this.player.isSeeking && this.player.currentFrameNumber === target)
        return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error(
      `Timed out waiting for source frame ${target}; actual ${this.player.currentFrameNumber}`
    );
  }
  close() {
    this.player?.close();
    this.player = null;
    this.mesh = null;
    // Revoked only here: the player reads ranges of the file during playback and seeking.
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }
}
