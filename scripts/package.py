"""Build the standalone WebSDK integration download. Never uploads or publishes."""

from pathlib import Path
import hashlib
import json
import shutil
import tomllib
import zipfile

root = Path(__file__).resolve().parents[1]
version = tomllib.loads((root / "pyproject.toml").read_text())["project"]["version"]
output = root / "output"
output.mkdir(exist_ok=True)
excluded = {
    "output",
    "node_modules",
    ".venv",
    ".pytest_cache",
    ".ruff_cache",
    "__pycache__",
    "build",
    ".git",
}
required = [
    "browser/vendor/mujoco.wasm",
    "browser/vendor/MUJOCO-LICENSE",
    "browser/vendor/three.core.js",
    "browser/vendor/three.webgpu.js",
    "browser/vendor/workers/manifest.json",
    f"dist/volumetric_mujoco-{version}-py3-none-any.whl",
    f"dist/volumetric_mujoco-{version}.tar.gz",
    "docs/validation.md",
]
if any(not (root / p).is_file() for p in required):
    raise SystemExit(
        "Build Python distributions and prepare browser vendor files before packaging."
    )
if json.loads((root / "browser/vendor/versions.json").read_text()).get("snapshot") != 1:
    raise SystemExit(
        "The bundled SDK must expose snapshot contract 1; run npm run prepare:vendor."
    )
workers = json.loads((root / "browser/vendor/workers/manifest.json").read_text())
for item in workers["files"]:
    path = root / "browser/vendor/workers" / item["file"]
    if (
        not path.is_file()
        or hashlib.sha256(path.read_bytes()).hexdigest() != item["sha256"]
    ):
        raise SystemExit(
            f"Missing or modified worker: {item['file']}; run npm run prepare:vendor."
        )
paths = []
for path in root.rglob("*"):
    relative = path.relative_to(root)
    if not path.is_file() or any(
        p in excluded or p.endswith(".egg-info") for p in relative.parts
    ):
        continue
    if path.suffix in {".pyc", ".nbc", ".nbi"} or path.name in {
        "MUJOCO_LOG.TXT",
        ".DS_Store",
    }:
        continue
    if relative.parts[0] == "dist" and path.name not in {
        f"volumetric_mujoco-{version}-py3-none-any.whl",
        f"volumetric_mujoco-{version}.tar.gz",
    }:
        continue
    paths.append(path)
inventory = {
    p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
    for p in sorted(paths)
}
prefix = "evercoast-websdk-mujoco/"
destination = output / "evercoast-websdk-mujoco.zip"
with zipfile.ZipFile(
    destination, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9
) as archive:
    for path in sorted(paths):
        archive.write(path, prefix + path.relative_to(root).as_posix())
    archive.writestr(prefix + "SHA256SUMS.json", json.dumps(inventory, indent=2) + "\n")
shutil.copyfile(root / "README.md", output / "evercoast-websdk-mujoco.README.md")
checksum = hashlib.sha256(destination.read_bytes()).hexdigest()
(output / "evercoast-websdk-mujoco.zip.sha256").write_text(
    f"{checksum}  {destination.name}\n"
)
print(
    f"{destination}\nVersion {version}, {len(paths)} files, {destination.stat().st_size} bytes\nSHA256 {checksum}"
)
