#!/usr/bin/env python3
"""Check every docker save archive is complete.

Usage: verify-images.py <restore-dir>
For each archive in images/map.tsv: every blob's sha256 matches its name, and every
manifest listed in manifest.json has its config and all its layers present.
"""
import hashlib, json, os, sys, tarfile

root = sys.argv[1]
bad = 0
for line in open(os.path.join(root, "images", "map.tsv")):
    ref, iid, f = line.rstrip("\n").split("\t")
    path = os.path.join(root, f)
    blobs, manifest, errs = set(), None, []
    try:
        with tarfile.open(path, "r|") as t:
            for m in t:
                if m.name.startswith("blobs/sha256/") and m.isreg():
                    h = hashlib.sha256()
                    fh = t.extractfile(m)
                    for chunk in iter(lambda: fh.read(1 << 20), b""):
                        h.update(chunk)
                    d = m.name.split("/")[-1]
                    if h.hexdigest() != d:
                        errs.append(f"blob {d} hash mismatch")
                    blobs.add("blobs/sha256/" + d)
                elif m.name == "manifest.json":
                    manifest = json.load(t.extractfile(m))
    except Exception as e:  # truncated or unreadable archive
        errs.append(f"read error: {e}")
    if manifest is None:
        errs.append("no manifest.json")
    else:
        for mf in manifest:
            for need in [mf["Config"]] + mf["Layers"]:
                if need not in blobs:
                    errs.append(f"missing {need}")
    st = "OK" if not errs else "FAIL"
    bad += bool(errs)
    print(f"{st}\t{ref}\tblobs {len(blobs)}\t{'; '.join(errs[:3])}")
sys.exit(1 if bad else 0)
