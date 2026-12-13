"""Which model package serves which station (spec section 3.6).

Every station uses the platform package (PLATE_PACKAGE_DIR) until its owner approves its own fine-tuned model
(phase 9). The backend then sends X-Model-Version with each server read. A station package holds ONLY the
fine-tuned line reader (+ vocab, model card); the plate detector and layout geometry come from the platform package.

Packages live at <PLATE_PACKAGES_ROOT>/<tenant_id>/<version>/. When one is missing and BACKEND_URL is set, the
router fetches it once from the backend's internal endpoint (X-Inference-Key) through short signed URLs, checks
every file's size and SHA-256, and moves it into place atomically. A station NEVER gets another station's package:
the path is built from the validated tenant id the backend sends (from the station's JWT), and the backend only
serves that station's rows. If anything fails the platform package answers (and the read is still correct, just
not fine-tuned) - a missing package never breaks plate reading.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import tempfile
import threading
import time
import urllib.request
from collections import OrderedDict
from pathlib import Path
from typing import Dict, Optional

from Plate_Reader import Plate_Reader

log = logging.getLogger("model_router")
_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_VERSION = re.compile(r"^[0-9A-Za-z.\-]{1,40}$")
_FILE = re.compile(r"^[A-Za-z0-9_.\-]{1,80}$")
STATION_FILES = {"plate_line_reader.onnx", "vocab.json", "model_card.json", "metrics.json", "layout.json"}
MAX_FILE = 40 * 1024 * 1024
RETRY_AFTER_S = 120


class Model_Router:
    def __init__(self, default_dir: Path, per_station_root: Optional[Path] = None, max_loaded: int = 8, threads: int = 2,
                 backend_url: Optional[str] = None, inference_key: Optional[str] = None):
        self.default_dir = Path(default_dir)
        self.root = Path(per_station_root) if per_station_root else None
        self.max_loaded = max_loaded
        self.threads = threads
        self.backend_url = backend_url.rstrip("/") if backend_url else None
        self.key = inference_key
        self._cache: "OrderedDict[str, Plate_Reader]" = OrderedDict()
        self._lock = threading.Lock()
        self._fetch_locks: Dict[str, threading.Lock] = {}
        self._failed: Dict[str, float] = {}
        self.default = self._load(str(self.default_dir), self.default_dir)

    @classmethod
    def from_env(cls) -> "Model_Router":
        default = os.environ.get("PLATE_PACKAGE_DIR") or str(Path(__file__).resolve().parents[1] / "Plate_Recognition" / "plate_package_2.1.0-kw")
        backend = os.environ.get("BACKEND_URL")              # e.g. http://127.0.0.1:3000/v1 (private network only)
        root = os.environ.get("PLATE_PACKAGES_ROOT") or (str(Path(tempfile.gettempdir()) / "garageos_station_models") if backend else None)
        return cls(Path(default), Path(root) if root else None, threads=int(os.environ.get("ORT_THREADS", "2")),
                   backend_url=backend, inference_key=os.environ.get("INFERENCE_KEY"))

    def _load(self, key: str, path: Path, station: bool = False) -> Plate_Reader:
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
        reader = Plate_Reader(path, threads=self.threads, shared_detector=self.default if station else None)
        with self._lock:
            self._cache[key] = reader
            while len(self._cache) > self.max_loaded:
                oldest = next(iter(self._cache))
                if oldest == str(self.default_dir):
                    self._cache.move_to_end(oldest)
                    continue
                self._cache.popitem(last=False)
        return reader

    def plate(self, tenant_id: Optional[str], version: Optional[str]) -> Plate_Reader:
        """The station's own package when it has one (validated ids only: no path tricks), else the platform one.
        Blocking (may download a package): call it from a worker thread."""
        if not (self.root and tenant_id and version and _UUID.match(tenant_id) and _VERSION.match(version)):
            return self.default
        key = f"{tenant_id}/{version}"
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
        path = self.root / tenant_id / version
        if not (path / "plate_line_reader.onnx").exists():
            if not self._fetch(tenant_id, version, path):
                return self.default
        try:
            return self._load(key, path, station=not (path / "plate_detector.onnx").exists())
        except Exception as error:  # a broken package must not break reading
            log.warning("station package %s failed to load: %s", key, type(error).__name__)
            return self.default

    # ------------------------------------------------------------------------------------- fetching

    def _fetch(self, tenant_id: str, version: str, path: Path) -> bool:
        if not (self.backend_url and self.key):
            return False
        key = f"{tenant_id}/{version}"
        if time.monotonic() - self._failed.get(key, -1e9) < RETRY_AFTER_S:
            return False
        with self._lock:
            lock = self._fetch_locks.setdefault(key, threading.Lock())
        with lock:
            if (path / "plate_line_reader.onnx").exists():
                return True
            tmp: Optional[Path] = None
            try:
                self.root.mkdir(parents=True, exist_ok=True)
                tmp = Path(tempfile.mkdtemp(prefix="pkg_", dir=str(self.root)))
                req = urllib.request.Request(f"{self.backend_url}/internal/ai/plate/{tenant_id}/{version}", headers={"x-inference-key": self.key})
                with urllib.request.urlopen(req, timeout=10) as res:
                    manifest = json.loads(res.read(1_000_000))
                if manifest.get("tenantId") != tenant_id or manifest.get("version") != version:
                    raise ValueError("manifest mismatch")
                files = manifest.get("files") or []
                names = {f.get("name") for f in files}
                if "plate_line_reader.onnx" not in names or "vocab.json" not in names:
                    raise ValueError("incomplete package")
                for f in files:
                    name, size, digest, url = f.get("name"), int(f.get("size", -1)), str(f.get("sha256", "")), f.get("url")
                    if name not in STATION_FILES or not _FILE.match(name) or not (0 < size <= MAX_FILE) or not url:
                        raise ValueError(f"bad file entry {name}")
                    with urllib.request.urlopen(url, timeout=60) as res:
                        data = res.read(MAX_FILE + 1)
                    if len(data) != size or hashlib.sha256(data).hexdigest() != digest:
                        raise ValueError(f"{name}: size or hash mismatch")
                    (tmp / name).write_bytes(data)
                path.parent.mkdir(parents=True, exist_ok=True)
                os.replace(tmp, path)                 # atomic: a half-downloaded package is never visible
                log.info("station package %s fetched (%d files)", key, len(files))
                return True
            except Exception as error:
                self._failed[key] = time.monotonic()
                log.warning("station package %s not fetched: %s", key, type(error).__name__)
                return False
            finally:
                if tmp is not None and tmp.exists():
                    shutil.rmtree(tmp, ignore_errors=True)
