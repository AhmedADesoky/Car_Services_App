"""Builds the single Kaggle notebooks (.ipynb) from their percent-format sources ("# %%" cells).

Edit the .py file (easy to diff and test as a plain script), then run (from AI_Models/Plate_Recognition):
    python Build_Kaggle_Notebook.py            # all three: plate, face recognition, face liveness
    python Build_Kaggle_Notebook.py <file.py>  # just one
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCES = [HERE / "Plate_Full_Pipeline_Kaggle.py",
           HERE.parent / "Face_Recognition" / "Face_Full_Pipeline_Kaggle.py",
           HERE.parent / "Face_Liveness" / "Liveness_Full_Pipeline_Kaggle.py",
           HERE / "Plate_Station_Fine_Tune_Kaggle.py"]
# notebooks that replace an older numbered notebook keep its name
TARGETS = {"Plate_Station_Fine_Tune_Kaggle.py": "07_Plate_Station_Fine_Tuning.ipynb"}
# "LIB_FILES = {}  # @@INLINE_LIB" becomes the source of these repository files (the notebook then needs no clone)
INLINE_LIB = [HERE.parent / "Common_Utils" / "Kuwait_Plate_Layout.py", HERE.parent / "Common_Utils" / "Plate_Normalizer.py",
              HERE.parent / "Inference_Service" / "Plate_Reader.py"]


def build(SOURCE: Path) -> None:
    TARGET = SOURCE.with_name(TARGETS[SOURCE.name]) if SOURCE.name in TARGETS else SOURCE.with_suffix(".ipynb")
    cells, kind, buffer = [], None, []

    def flush():
        if kind is None:
            return
        text = "\n".join(buffer).strip("\n")
        if kind == "markdown":
            text = "\n".join(line[2:] if line.startswith("# ") else line.lstrip("#") for line in text.splitlines())
        if not text.strip():
            return
        source = [line + "\n" for line in text.splitlines()]
        source[-1] = source[-1].rstrip("\n")
        cell = {"cell_type": kind, "metadata": {}, "source": source}
        if kind == "code":
            cell.update(execution_count=None, outputs=[])
        cells.append(cell)

    for line in SOURCE.read_text(encoding="utf-8").splitlines():
        if line.strip().endswith("# @@INLINE_LIB"):
            files = {p.name: p.read_text(encoding="utf-8") for p in INLINE_LIB}
            line = "LIB_FILES = {\n" + "".join(f"    {name!r}: {text!r},\n" for name, text in files.items()) + "}"
        if line.startswith("# %%"):
            flush()
            kind, buffer = ("markdown" if "[markdown]" in line else "code"), []
        else:
            buffer.append(line)
    flush()

    notebook = {
        "cells": cells,
        "metadata": {
            "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
            "language_info": {"name": "python"},
            "accelerator": "GPU",
            "kaggle": {"accelerator": "gpu", "isInternetEnabled": True, "isGpuEnabled": True},
        },
        "nbformat": 4,
        "nbformat_minor": 5,
    }
    TARGET.write_text(json.dumps(notebook, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {TARGET.name}: {len(cells)} cells")


if __name__ == "__main__":
    for source in ([Path(a).resolve() for a in sys.argv[1:]] or SOURCES):
        build(source)
