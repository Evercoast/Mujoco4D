"""Explicit timestamps, source IDs, integrity checks and a bounded decoded-frame cache."""

from collections import OrderedDict
from fractions import Fraction
import hashlib
import json
from pathlib import Path
import re

import numpy as np
from .frame import read_frame


def natural_key(path):
    return [int(x) if x.isdigit() else x.lower() for x in re.split(r"(\d+)", str(path))]


class Sequence:
    def __init__(self, manifest, *, cache_bytes=256 * 1024 * 1024):
        self.path = Path(manifest).resolve()
        self.manifest = json.loads(self.path.read_text())
        m = self.manifest
        if m.get("version") != 1 or m.get("type") != "volumetric-sequence":
            raise ValueError("Expected volumetric-sequence manifest version 1")
        self.frames = m.get("frames", [])
        if not self.frames:
            raise ValueError("Sequence must have frames")
        self.timestamps = np.array([f["time"] for f in self.frames], dtype=float)
        self.duration = float(m["duration"])
        if (
            not np.isfinite(self.timestamps).all()
            or self.timestamps[0] != 0
            or (np.diff(self.timestamps) <= 0).any()
        ):
            raise ValueError("Frame times must start at zero and increase strictly")
        if not np.isfinite(self.duration) or self.duration <= self.timestamps[-1]:
            raise ValueError("Duration must extend beyond the last frame timestamp")
        ids = [f["id"] for f in self.frames]
        if any(not isinstance(i, int) or isinstance(i, bool) for i in ids) or len(
            set(ids)
        ) != len(ids):
            raise ValueError("Frame IDs must be unique integers")
        self.paths = []
        for f in self.frames:
            p = (self.path.parent / f["path"]).resolve()
            if not p.is_relative_to(self.path.parent):
                raise ValueError(
                    "Frame paths must remain inside the manifest directory"
                )
            if p.suffix.lower() not in (".ply", ".vframe"):
                raise ValueError("Unsupported frame type")
            self.paths.append(p)
        self.transform = np.asarray(m.get("world_from_capture", np.eye(4)), dtype=float)
        # Validate the transform even before reading a frame.
        from .frame import Frame

        Frame(np.empty((0, 3)), np.empty((0, 4))).transformed(self.transform)
        if not isinstance(cache_bytes, int) or cache_bytes < 0:
            raise ValueError("cache_bytes must be a nonnegative integer")
        self.cache_bytes = cache_bytes
        self._cache = OrderedDict()
        self.cached_bytes = 0

    def index_at(self, time, *, policy="hold"):
        if policy not in ("hold", "loop", "error"):
            raise ValueError("policy must be hold, loop or error")
        if not np.isfinite(time):
            raise ValueError("Time must be finite")
        if policy == "error" and not 0 <= time < self.duration:
            raise IndexError("Time outside sequence [0, duration)")
        if policy == "loop":
            time %= self.duration
        return int(
            np.clip(
                np.searchsorted(self.timestamps, time, side="right") - 1,
                0,
                len(self.frames) - 1,
            )
        )

    def frame(self, index):
        if not 0 <= index < len(self.frames):
            raise IndexError(index)
        if index in self._cache:
            self._cache.move_to_end(index)
            return self._cache[index]
        path = self.paths[index]
        expected = self.frames[index].get("sha256")
        if expected:
            with path.open("rb") as f:
                digest = (
                    hashlib.file_digest(f, "sha256").hexdigest()
                    if hasattr(hashlib, "file_digest")
                    else hashlib.sha256(f.read()).hexdigest()
                )
            if digest != expected:
                raise ValueError(
                    f"SHA256 mismatch for frame {self.frames[index]['id']}"
                )
        frame = read_frame(path).transformed(self.transform)
        if frame.nbytes <= self.cache_bytes:
            while self._cache and self.cached_bytes + frame.nbytes > self.cache_bytes:
                _, removed = self._cache.popitem(last=False)
                self.cached_bytes -= removed.nbytes
            self._cache[index] = frame
            self.cached_bytes += frame.nbytes
        return frame

    def sample(self, time, *, policy="hold"):
        return self.frame(self.index_at(time, policy=policy))

    def close(self):
        self._cache.clear()
        self.cached_bytes = 0


def make_manifest(directory, fps="30", *, pattern="*.ply", output="sequence.json"):
    root = Path(directory)
    rate = Fraction(str(fps))
    if rate <= 0:
        raise ValueError("FPS must be positive")
    paths = sorted(root.glob(pattern), key=lambda p: natural_key(p.relative_to(root)))
    if not paths:
        raise ValueError("No frames matched")
    if any(p.suffix.lower() not in (".ply", ".vframe") for p in paths):
        raise ValueError("Frame glob must match only PLY or vframe files")
    frames = []
    for i, p in enumerate(paths):
        frames.append(
            {
                "id": i,
                "time": float(i / rate),
                "path": p.relative_to(root).as_posix(),
                "sha256": hashlib.sha256(p.read_bytes()).hexdigest(),
            }
        )
    m = {
        "version": 1,
        "type": "volumetric-sequence",
        "fps": str(rate),
        "duration": float(len(frames) / rate),
        "world_from_capture": np.eye(4).tolist(),
        "frames": frames,
        "coordinates": "source coordinates; set world_from_capture to metres, MuJoCo Z-up",
    }
    destination = root / output
    if destination.exists():
        raise FileExistsError(destination)
    destination.write_text(json.dumps(m, indent=2) + "\n")
    return destination
