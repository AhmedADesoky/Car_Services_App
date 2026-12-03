"""Which model package serves which station (spec section 3.6).

Today every station uses the platform package (PLATE_PACKAGE_DIR). Phase 9 adds per-station fine-tuned packages:
a station's active version comes from the backend (tenant_ai_models) and is loaded from
<PLATE_PACKAGES_ROOT>/<tenant_id>/<version>/ - a station NEVER gets another station's package.
Packages are loaded once and kept in memory (LRU, small: each plate package is ~15 MB).
"""
from __future__ import annotations

import os
import re
import threading
from collections import OrderedDict
from pathlib import Path
from typing import Optional

from Plate_Reader import Plate_Reader

_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_VERSION = re.compile(r"^[0-9A-Za-z.\-]{1,40}$")


class Model_Router:
    def __init__(self, default_dir: Path, per_station_root: Optional[Path] = None, max_loaded: int = 8, threads: int = 2):
        self.default_dir = Path(default_dir)
        self.root = Path(per_station_root) if per_station_root else None
        self.max_loaded = max_loaded
        self.threads = threads
        self._cache: "OrderedDict[str, Plate_Reader]" = OrderedDict()
        self._lock = threading.Lock()
        self.default = self._load(str(self.default_dir), self.default_dir)

    @classmethod
    def from_env(cls) -> "Model_Router":
        default = os.environ.get("PLATE_PACKAGE_DIR") or str(Path(__file__).resolve().parents[1] / "Plate_Recognition" / "plate_package_2.0.1-kw")
        root = os.environ.get("PLATE_PACKAGES_ROOT")
        return cls(Path(default), Path(root) if root else None, threads=int(os.environ.get("ORT_THREADS", "2")))

    def _load(self, key: str, path: Path) -> Plate_Reader:
        with self._lock:
            if key in self._cache:
                self._cache.move_to_end(key)
                return self._cache[key]
        reader = Plate_Reader(path, threads=self.threads)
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
        """The station's own package when it has one (validated ids only: no path tricks), else the platform one."""
        if self.root and tenant_id and version and _UUID.match(tenant_id) and _VERSION.match(version):
            path = self.root / tenant_id / version
            if (path / "plate_detector.onnx").exists():
                return self._load(f"{tenant_id}/{version}", path)
        return self.default
