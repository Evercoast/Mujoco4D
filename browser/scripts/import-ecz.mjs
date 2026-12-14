// Offline ingestion bridge. Decodes sequential frames with the pinned WebSDK,
// verifies actual source IDs, writes one normalized frame at a time.
import { parseArgs } from "node:util";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve, extname, sep } from "node:path";
import { chromium } from "playwright";
const { values: a } = parseArgs({
  options: {
    url: { type: "string" },
    output: { type: "string" },
    start: { type: "string", default: "0" },
    frames: { type: "string" },
    chrome: { type: "string" },
    "worker-root": { type: "string" },
    help: { type: "boolean" },
  },
});
if (a.help || !a.url || !a.output) {
  console.log(
    "node scripts/import-ecz.mjs --url https://…/capture.ecz --output /path/to/output [--start 0] [--frames 30] [--chrome /path/to/chrome] [--worker-root URL]"
  );
  process.exit(a.help ? 0 : 1);
}
if (!["http:", "https:"].includes(new URL(a.url).protocol))
  throw Error("ECZ source must be an HTTP(S) URL");
const start = Number(a.start),
  requested = a.frames === undefined ? null : Number(a.frames);
if (
  !Number.isSafeInteger(start) ||
  start < 0 ||
  (requested !== null && (!Number.isSafeInteger(requested) || requested < 1))
)
  throw Error("start and frames must be nonnegative/positive integers");
const output = resolve(a.output);
await mkdir(output, { recursive: true });
if ((await readdir(output)).length)
  throw Error("Output directory must be empty");
const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const server = createServer(async (req, res) => {
  try {
    const path = resolve(
      root,
      "." + decodeURIComponent(new URL(req.url, "http://localhost").pathname)
    );
    if (!path.startsWith(root + sep) && path !== root) {
      res.writeHead(403).end();
      return;
    }
    const target = (await stat(path)).isDirectory()
      ? resolve(path, "index.html")
      : path;
    const bytes = await readFile(target);
    res.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".wasm": "application/wasm",
        ".svg": "image/svg+xml",
        ".css": "text/css",
      }[extname(target)] || "application/octet-stream"
    );
    res.end(bytes);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((ok, bad) => {
  server.once("error", bad);
  server.listen(0, "127.0.0.1", ok);
});
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    ...(a.chrome ? { executablePath: a.chrome } : {}),
  });
  const page = await browser.newPage();
  page.on("response", (r) => {
    if (r.status() >= 400)
      console.error("HTTP", r.status(), new URL(r.url()).pathname);
  });
  page.on("pageerror", (error) => console.error("Browser:", error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error("Browser:", msg.text());
  });
  // Snapshots do not depend on the renderer; WebGL avoids unreliable headless WebGPU.
  const query = new URLSearchParams({ renderer: "webgl" });
  if (a["worker-root"]) query.set("workerRoot", a["worker-root"]);
  await page.goto(
    `http://127.0.0.1:${server.address().port}/browser/?${query}`
  );
  await page.waitForFunction(() => window.research?.ready);
  await page.evaluate(
    (url) =>
      Promise.race([
        research.openEcz(url),
        new Promise((_, reject) =>
          setTimeout(() => reject(Error("ECZ open timed out")), 60000)
        ),
      ]),
    a.url
  );
  const info = await page.evaluate(() => {
    const p = research.sdk.player;
    return {
      fps: p.originalFrameRate,
      duration: p.duration,
      range: p.originalFrameRange,
      version: research.sdk.version,
    };
  });
  const available = Math.round(info.duration * info.fps);
  const count = requested ?? available - start;
  if (count < 1 || start + count > available)
    throw Error(`Requested frames exceed stream (${available})`);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const t = (start + i) / info.fps;
    await page.evaluate((t) => research.seek(t + 1e-7), t);
    const appError = await page.evaluate(() => research.error);
    if (appError) throw Error(`Sample application failed: ${appError}`);
    const result = await page.evaluate(async () => {
      const { buffer, metadata } = await research.exportEczFrame();
      const bytes = new Uint8Array(buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 32768)
        binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { base64: btoa(binary), metadata };
    });
    const expected = info.range.start + start + i;
    if (result.metadata.source_frame_id !== expected)
      throw Error(
        `Frame ID mismatch: expected ${expected}, got ${result.metadata.source_frame_id}`
      );
    const filename = `frame_${String(expected).padStart(8, "0")}.vframe`,
      bytes = Buffer.from(result.base64, "base64");
    await writeFile(resolve(output, filename), bytes, { flag: "wx" });
    frames.push({
      id: expected,
      time: i / info.fps,
      path: filename,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    console.log(
      `Exported ${i + 1}/${count}: source frame ${expected}, ${
        result.metadata.count
      } splats`
    );
  }
  const source = new URL(a.url);
  source.username = "";
  source.password = "";
  source.search = "";
  source.hash = "";
  const manifest = {
    version: 1,
    type: "volumetric-sequence",
    duration: count / info.fps,
    fps: String(info.fps),
    world_from_capture: [
      [1, 0, 0, 0],
      [0, 0, -1, 0],
      [0, 1, 0, 0],
      [0, 0, 0, 1],
    ],
    frames,
    provenance: {
      source: source.href,
      source_format: "ecz",
      source_start_frame: info.range.start + start,
      source_start_time: start / info.fps,
      sdk_version: info.version,
      snapshot_version: 1,
      limitations:
        "Full decoded SH and standard covariance. Source geometry coordinates are WebSDK Y-up.",
    },
  };
  await writeFile(
    resolve(output, "sequence.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    { flag: "wx" }
  );
  console.log(
    "Wrote sequence.json. Python can consume this directory without the WebSDK."
  );
} finally {
  await browser?.close();
  await new Promise((ok) => server.close(ok));
}
