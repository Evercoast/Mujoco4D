// Copies the pinned browser libraries, the published Evercoast WebSDK and its decoder workers into vendor/.
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { copyWorkers, version as workersVersion } from "@evercoast/workers";
const root = new URL("../", import.meta.url);
const vendor = new URL("vendor/", root);
const modules = new URL("node_modules/", root);
const version = async (name) =>
  JSON.parse(await readFile(new URL(name + "/package.json", modules), "utf8"))
    .version;
const sdkVersion = await version("@evercoast/three");
if (sdkVersion !== workersVersion)
  throw Error(
    `@evercoast/three ${sdkVersion} and @evercoast/workers ${workersVersion} must be the same version`
  );
const sdkDist = new URL("@evercoast/three/dist/", modules);
if (
  !(await readFile(new URL("evercoast-three-core.js", sdkDist), "utf8")).includes(
    "snapshotGaussianFrame"
  )
)
  throw Error(`@evercoast/three ${sdkVersion} has no Gaussian snapshot API`);

await mkdir(vendor, { recursive: true });
// Remove earlier SDK builds and workers so the package only ships the pinned release.
for (const file of await readdir(vendor))
  if (/^(sdk-.*|evercoast-three.*)\.js$/.test(file))
    await rm(new URL(file, vendor));
await rm(new URL("workers/", vendor), { recursive: true, force: true });

for (const [source, target] of [
  ["three/build/three.module.js", "three.module.js"],
  ["three/build/three.core.js", "three.core.js"],
  ["three/build/three.webgpu.js", "three.webgpu.js"],
  ["three/build/three.tsl.js", "three.tsl.js"],
  ["three/examples/jsm/controls/OrbitControls.js", "OrbitControls.js"],
  ["three/examples/jsm/controls/TransformControls.js", "TransformControls.js"],
  ["three/LICENSE", "THREE-LICENSE"],
  ["@mujoco/mujoco/mujoco.js", "mujoco.js"],
  ["@mujoco/mujoco/mujoco.wasm", "mujoco.wasm"],
  ["@evercoast/three/dist/evercoast-three.js", "evercoast-three.js"],
  ["@evercoast/three/dist/evercoast-three-core.js", "evercoast-three-core.js"],
  ["@evercoast/three/dist/evercoast-three-webgpu.js", "evercoast-three-webgpu.js"],
  ["@evercoast/three/LICENSE", "EVERCOAST-LICENSE"],
])
  await cp(new URL(source, modules), new URL(target, vendor));
await cp(new URL("licenses/MUJOCO-LICENSE", root), new URL("MUJOCO-LICENSE", vendor));

const workers = new URL("workers/", vendor);
const files = [];
for (const file of (await copyWorkers(fileURLToPath(workers))).sort()) {
  const bytes = await readFile(new URL(file, workers));
  files.push({
    file,
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
}
await writeFile(
  new URL("manifest.json", workers),
  JSON.stringify(
    { source: `@evercoast/workers ${workersVersion}`, files },
    null,
    2
  )
);
await writeFile(
  new URL("versions.json", vendor),
  JSON.stringify(
    {
      three: await version("three"),
      mujoco: await version("@mujoco/mujoco"),
      evercoast: sdkVersion,
      workers: workersVersion,
      snapshot: 1,
    },
    null,
    2
  )
);
console.log(
  `Prepared pinned browser libraries with Evercoast WebSDK ${sdkVersion} and ${files.length} local decoder workers.`
);
