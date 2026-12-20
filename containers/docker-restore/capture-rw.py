#!/usr/bin/env python3
"""Capture a container's writable-layer changes (docker diff A/C entries) into a tar.

Usage: capture-rw.py <container> <out.tar>
Run with the container stopped. Skips /tmp, /run, /var/run, /proc, /sys, /dev.
Restore into a created (not started) replacement with: docker cp -a - <new> :/ < out.tar
Writes <out.tar>.list with the member names for checking.
"""
import json, subprocess, sys, tarfile

name, out = sys.argv[1], sys.argv[2]
skip = ("/tmp", "/run", "/var/run", "/proc", "/sys", "/dev")
# Never capture mount targets or anything under them: copying them back would write
# through the mount into a volume or a host file.
info = json.loads(subprocess.run(["docker", "inspect", name], check=True, capture_output=True, text=True).stdout)[0]
skip += tuple(m["Destination"] for m in info.get("Mounts") or [])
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
got = set()
with tarfile.open(fileobj=exp.stdout, mode="r|") as src, tarfile.open(out, "w") as dst, open(out + ".list", "w") as lst:
    for m in src:
        if m.name.rstrip("/") in want:
            dst.addfile(m, src.extractfile(m) if m.isreg() else None)
            lst.write(m.name + "\n")
            got.add(m.name.rstrip("/"))
            n += 1
if exp.wait() != 0:
    sys.exit("docker export failed")
# Unix sockets are never in an export (tar cannot hold them); they are made again at run time.
missing = sorted(want - got)
sockets = [p for p in missing if p.endswith(".sock") or "/.ssh/agent/" in "/" + p]
other = [p for p in missing if p not in sockets]
with open(out + ".missing", "w") as fh:
    fh.writelines(p + "\n" for p in missing)
print(f"{name}: wanted {len(want)}, captured {n}, sockets skipped {len(sockets)}")
if other:
    sys.exit(f"{name}: INCOMPLETE capture, missing {other[:5]}")
