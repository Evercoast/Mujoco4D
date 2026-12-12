// Public WebSDK playback adapter; the caller owns the renderer, scene and physics clock.
export class WebSdkCapture {
  constructor(
    renderer,
    {
      workerRoot = new URL("../vendor/workers/", import.meta.url).href,
      moduleUrl = new URL("../vendor/evercoast-three.js", import.meta.url).href,
    } = {}
  ) {
    this.renderer = renderer;
    this.workerRoot = workerRoot;
    this.moduleUrl = moduleUrl;
  }
  async open(url) {
    const sdk = await import(this.moduleUrl);
    this.version = sdk.VERSION ?? globalThis.Evercoast?.VERSION;
    const config = new sdk.PlayerApiConfig();
    config.maxFramerate = 120;
    config.root = new URL(this.workerRoot, document.baseURI).href;
    this.player = sdk.createPlayerApi(this.renderer, config);
    this.player.loop = false;
    this.player.muted = true;
    this.error = null;
    this.player.onError.add(
      (reason) => (this.error = Error(`Evercoast playback error ${reason}`))
    );
    // The SDK's default reader settings, as Evercoast's own player uses, with the capture metadata requested.
    this.mesh = await this.player.open(url, { requestMetaData: true });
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
    const target =
      this.player.originalFrameRange.start +
      Math.floor(time * this.player.originalFrameRate + 1e-6);
    if (!this.player.seek(time)) throw Error("WebSDK rejected seek");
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
  }
}
