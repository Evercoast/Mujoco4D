import argparse
import hashlib
import json
from pathlib import Path
import sys
import time
import numpy as np
from .sequence import Sequence, make_manifest


def main(argv=None):
    p = argparse.ArgumentParser(
        description="Volumetric sequence validation and MuJoCo camera observations"
    )
    sub = p.add_subparsers(dest="command", required=True)
    manifest = sub.add_parser(
        "manifest", help="Index naturally ordered PLY files; does not re-encode them"
    )
    manifest.add_argument("directory")
    manifest.add_argument("--fps", default="30")
    manifest.add_argument("--pattern", default="*.ply")
    validate = sub.add_parser(
        "validate",
        help="Decode all frames and verify hashes, properties and transforms",
    )
    validate.add_argument("sequence")
    inspect = sub.add_parser("inspect", help="Inspect metadata and first frame")
    inspect.add_argument("sequence")
    render = sub.add_parser(
        "render", help="Record calibrated RGB, metric depth, capture alpha and mask"
    )
    render.add_argument("sequence")
    render.add_argument("--model", required=True)
    render.add_argument("--camera", required=True)
    render.add_argument("--output", required=True)
    render.add_argument("--width", type=int, default=320)
    render.add_argument("--height", type=int, default=240)
    render.add_argument("--fps", type=float, default=30)
    render.add_argument("--frames", type=int, default=30)
    render.add_argument("--start", type=float, default=0)
    render.add_argument("--policy", choices=["hold", "loop", "error"], default="error")
    render.add_argument("--backend", choices=["cpu", "reference"], default="cpu")
    render.add_argument("--point-radius", type=float, default=0.005)
    a = p.parse_args(argv)
    try:
        if a.command == "manifest":
            print(make_manifest(a.directory, a.fps, pattern=a.pattern))
            return 0
        sequence = Sequence(a.sequence)
        if a.command in ("inspect", "validate"):
            start = time.perf_counter()
            indices = range(len(sequence.frames)) if a.command == "validate" else [0]
            counts = []
            kinds = set()
            peak = 0
            for i in indices:
                f = sequence.frame(i)
                counts.append(len(f.positions))
                kinds.add(f.kind)
                peak = max(peak, f.nbytes)
            print(
                json.dumps(
                    {
                        "frames": len(sequence.frames),
                        "frames_decoded": len(counts),
                        "duration": sequence.duration,
                        "kinds": sorted(kinds),
                        "min_primitives": min(counts),
                        "max_primitives": max(counts),
                        "largest_decoded_frame_bytes": peak,
                        "cache_bytes": sequence.cached_bytes,
                        "seconds": time.perf_counter() - start,
                    },
                    indent=2,
                )
            )
            return 0
        if (
            a.frames < 1
            or a.width < 1
            or a.height < 1
            or not np.isfinite([a.fps, a.start]).all()
            or a.fps <= 0
            or a.start < 0
        ):
            raise ValueError("Invalid recording dimensions, count or time")
        # Fail before writing anything when the requested time interval is invalid.
        sequence.index_at(a.start, policy=a.policy)
        sequence.index_at(a.start + (a.frames - 1) / a.fps, policy=a.policy)
        output = Path(a.output)
        if output.exists() and any(output.iterdir()):
            raise FileExistsError("Output directory must be empty")
        output.mkdir(parents=True, exist_ok=True)
        import mujoco
        from PIL import Image
        from .mujoco import CaptureRenderer

        model = mujoco.MjModel.from_xml_path(str(Path(a.model).resolve()))
        data = mujoco.MjData(model)
        model.vis.global_.offwidth = max(model.vis.global_.offwidth, a.width)
        model.vis.global_.offheight = max(model.vis.global_.offheight, a.height)
        rows = []
        started = time.perf_counter()
        with CaptureRenderer(
            model,
            sequence,
            width=a.width,
            height=a.height,
            policy=a.policy,
            point_radius=a.point_radius,
            backend=a.backend,
        ) as renderer:
            for i in range(a.frames):
                target = a.start + i / a.fps
                while data.time + model.opt.timestep <= target + 1e-10:
                    mujoco.mj_step(model, data)
                mujoco.mj_forward(model, data)
                before = time.perf_counter()
                obs, meta = renderer.observe(data, a.camera, capture_time=target)
                name = f"{i:06d}"
                rgb = np.rint(obs.rgb * 255).astype(np.uint8)
                np.savez_compressed(
                    output / (name + ".npz"),
                    rgb=rgb,
                    depth=obs.depth,
                    alpha=obs.alpha,
                    capture_mask=obs.capture_mask,
                )
                Image.fromarray(rgb).save(output / (name + ".png"))
                meta.update(index=i, render_seconds=time.perf_counter() - before)
                rows.append(meta)
        record = {
            "version": 1,
            "complete": True,
            "sequence_sha256": hashlib.sha256(
                Path(a.sequence).read_bytes()
            ).hexdigest(),
            "model_xml_sha256": hashlib.sha256(Path(a.model).read_bytes()).hexdigest(),
            "elapsed_seconds": time.perf_counter() - started,
            "source_frame_hashes": [f.get("sha256") for f in sequence.frames],
            "observations": rows,
        }
        (output / "recording.json").write_text(json.dumps(record, indent=2) + "\n")
        print(
            json.dumps(
                {
                    "output": str(output),
                    "frames": len(rows),
                    "elapsed_seconds": record["elapsed_seconds"],
                },
                indent=2,
            )
        )
        return 0
    except (ValueError, KeyError, IndexError, OSError, RuntimeError, ImportError) as e:
        print(f"Error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
