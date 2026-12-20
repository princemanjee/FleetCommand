#!/usr/bin/env python3
"""Capture a container's writable-layer changes (docker diff A/C entries) into a tar.

Usage: capture-rw.py <container> <out.tar>
Run with the container stopped. Skips /tmp, /run, /var/run, /proc, /sys, /dev.
Restore into a created (not started) replacement with: docker cp -a - <new> :/ < out.tar
Writes <out.tar>.list with the member names for checking.
"""
import subprocess, sys, tarfile

name, out = sys.argv[1], sys.argv[2]
skip = ("/tmp", "/run", "/var/run", "/proc", "/sys", "/dev")
diff = subprocess.run(["docker", "diff", name], check=True, capture_output=True, text=True).stdout.splitlines()
want = set()
for line in diff:
    kind, path = line[0], line[2:]
    if kind == "D":
        sys.exit(f"{name}: deletion {path} cannot be replayed; handle by hand")
    if path == "/" or path.startswith(tuple(s + "/" for s in skip)) or path in skip:
        continue
    want.add(path.lstrip("/"))
exp = subprocess.Popen(["docker", "export", name], stdout=subprocess.PIPE)
n = 0
with tarfile.open(fileobj=exp.stdout, mode="r|") as src, tarfile.open(out, "w") as dst, open(out + ".list", "w") as lst:
    for m in src:
        if m.name.rstrip("/") in want:
            dst.addfile(m, src.extractfile(m) if m.isreg() else None)
            lst.write(m.name + "\n")
            n += 1
if exp.wait() != 0:
    sys.exit("docker export failed")
print(f"{name}: wanted {len(want)}, captured {n}")
if n != len(want):
    sys.exit(f"{name}: INCOMPLETE capture")
