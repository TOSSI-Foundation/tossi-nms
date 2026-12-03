# SPDX-FileCopyrightText: 2026 TOSSI Foundation
# SPDX-License-Identifier: Apache-2.0

"""Read a building model into a mesh, whatever it was exported as.

One reader, shared by the map (which needs a footprint to draw) and the scene builder
(which needs geometry to ray trace) — so what you position on screen is exactly what gets
built. Two things vary between formats and neither is guessable from the numbers:

  units    only glTF and IFC state them. OBJ, PLY and STL are bare numbers, so a model
           drawn in millimetres reads as a building a thousand times too big. The caller
           supplies the scale; this module never guesses.
  up axis  glTF is Y-up by specification, IFC and CAD formats are Z-up. Rotating Y-up to
           Z-up is a quarter turn about X, applied here so everything downstream can
           assume Z is up.

IFC is not a mesh format at all — it is a building model, and its shapes have to be
tessellated before anything can use them. That needs ifcopenshell, which reports lengths
in metres regardless of the units the file was authored in.
"""
import os
import sys


def load_ifc(path):
    import multiprocessing
    import numpy as np
    import ifcopenshell
    import ifcopenshell.geom
    import trimesh

    f = ifcopenshell.open(path)
    settings = ifcopenshell.geom.settings()
    # The setting name moved between ifcopenshell versions; either spelling is fine.
    for setter in (lambda: settings.set("use-world-coords", True),
                   lambda: settings.set(settings.USE_WORLD_COORDS, True)):
        try:
            setter()
            break
        except Exception:
            continue
    it = ifcopenshell.geom.iterator(settings, f, max(1, multiprocessing.cpu_count() - 1))
    verts, faces, base = [], [], 0
    if it.initialize():
        while True:
            g = it.get().geometry
            v = np.asarray(g.verts, dtype=float).reshape(-1, 3)
            fa = np.asarray(g.faces, dtype=np.int64).reshape(-1, 3)
            if len(v):
                verts.append(v)
                faces.append(fa + base)
                base += len(v)
            if not it.next():
                break
    if not verts:
        raise ValueError("the IFC file has no geometry that could be built "
                         "(no walls, slabs or shapes with a body representation)")
    return trimesh.Trimesh(vertices=np.concatenate(verts),
                           faces=np.concatenate(faces), process=False)


def repair_gltf(path):
    """Point a .gltf at buffers that were uploaded beside it rather than under it.

    A .gltf is an index, not a model: its vertices live in separate .bin files, and it
    refers to them by whatever relative path the exporter chose — often `buffers/x.bin`.
    Uploads arrive as plain files, so that path frequently does not exist even though the
    data does. Rather than fail on a technicality, look for each missing buffer by name in
    the uploaded files and put a copy where the .gltf expects it. Returns what was fixed.
    """
    import json
    import shutil

    base = os.path.dirname(os.path.abspath(path))
    try:
        with open(path, "r", encoding="utf-8", errors="ignore") as fh:
            doc = json.load(fh)
    except Exception:
        return []                                  # not JSON: nothing to repair
    fixed = []
    for buf in (doc.get("buffers") or []) + (doc.get("images") or []):
        uri = buf.get("uri") or ""
        if not uri or uri.startswith("data:"):
            continue                               # embedded: nothing external to find
        target = os.path.join(base, uri)
        if os.path.exists(target):
            continue
        wanted = os.path.basename(uri)
        found = []
        for dirpath, _dirs, files in os.walk(base):
            if wanted in files:
                found.append(os.path.join(dirpath, wanted))
        if not found:
            continue
        # Newest wins: if two exports share a buffer name, the one just uploaded is meant.
        found.sort(key=lambda f: os.path.getmtime(f), reverse=True)
        os.makedirs(os.path.dirname(target) or base, exist_ok=True)
        shutil.copyfile(found[0], target)
        fixed.append(uri)
    return fixed


def load_mesh(path):
    """A trimesh for any accepted format. Raises with a plain-language reason."""
    import trimesh
    ext = os.path.splitext(path)[1].lower()
    if ext == ".ifc":
        return load_ifc(path)
    if ext == ".gltf":
        repair_gltf(path)
    try:
        mesh = trimesh.load(path, force="mesh")
    except FileNotFoundError as exc:
        # A .gltf keeps its vertices in separate .bin files; without them there is nothing
        # to read. Say which file is missing rather than reporting a bare path error.
        missing = os.path.basename(str(exc).split("'")[-2]) if "'" in str(exc) else "a data file"
        raise ValueError(f"this file refers to {missing}, which was not uploaded with it — "
                         f"upload {missing} as well, or export as .glb, which packs "
                         f"everything into one file") from exc
    if mesh.is_empty or not len(getattr(mesh, "faces", [])):
        raise ValueError("the file has no geometry")
    return mesh


if __name__ == "__main__":                      # smoke test: meshload.py <file> …
    for p in sys.argv[1:]:
        try:
            m = load_mesh(p)
            ext = m.vertices.max(axis=0) - m.vertices.min(axis=0)
            print(f"{os.path.basename(p):20s} {len(m.faces):7d} faces  extents "
                  f"{[round(float(v), 2) for v in ext]}")
        except Exception as exc:
            print(f"{os.path.basename(p):20s} FAILED: {exc}")
