#!/usr/bin/env python3
"""Compare each recreated container with its recorded inspect, field by field.

Usage: compare-inspect.py <restore-dir>
Prints one line per container: SAME, or DIFF with the fields that differ.
"""
import glob, json, os, subprocess, sys

root = sys.argv[1]


def key(c):
    cfg, hc = c["Config"], c["HostConfig"]
    lab = {k: v for k, v in (cfg.get("Labels") or {}).items() if not k.startswith("com.docker.compose.")}
    nets = {n: sorted(set(v.get("Aliases") or []) - {c["Name"].lstrip("/"), c["Id"][:12]})
            for n, v in (c["NetworkSettings"]["Networks"] or {}).items()}
    mounts = sorted((m["Type"], (m.get("Name") or m["Source"]).replace("/host_mnt", ""), m["Destination"], m.get("RW"))
                    for m in c.get("Mounts") or [])
    return {
        "image": c["Image"], "cmd": cfg.get("Cmd"), "entrypoint": cfg.get("Entrypoint"),
        "env": sorted(cfg.get("Env") or []), "user": cfg.get("User"), "workdir": cfg.get("WorkingDir"),
        "hostname": cfg["Hostname"] if cfg["Hostname"] != c["Id"][:12] else None,
        "health": cfg.get("Healthcheck"), "labels": lab, "stopsignal": cfg.get("StopSignal"),
        "tty": cfg.get("Tty"), "stdin": cfg.get("OpenStdin"),
        "mounts": mounts, "ports": {k: sorted((b.get("HostIp", ""), b.get("HostPort", "")) for b in (v or []))
                                    for k, v in (hc.get("PortBindings") or {}).items()},
        "restart": (hc.get("RestartPolicy") or {}).get("Name"), "memory": hc.get("Memory"),
        "memswap": hc.get("MemorySwap"), "cpus": hc.get("NanoCpus"), "privileged": hc.get("Privileged"),
        "capadd": sorted(hc.get("CapAdd") or []), "secopt": hc.get("SecurityOpt"), "devices": hc.get("Devices"),
        "extrahosts": sorted(hc.get("ExtraHosts") or []), "shm": hc.get("ShmSize"), "init": hc.get("Init"),
        "tmpfs": hc.get("Tmpfs"), "log": hc.get("LogConfig"), "networks": nets,
        "platform": (c.get("ImageManifestDescriptor") or {}).get("platform", {}).get("architecture"),
    }


bad = 0
for path in sorted(glob.glob(os.path.join(root, "inspect", "container-*.json"))):
    old = json.load(open(path))[0]
    name = old["Name"].lstrip("/")
    r = subprocess.run(["docker", "inspect", name], capture_output=True, text=True)
    if r.returncode:
        print(f"MISSING\t{name}")
        bad += 1
        continue
    new = json.loads(r.stdout)[0]
    a, b = key(old), key(new)
    diff = [k for k in a if a[k] != b[k]]
    if diff:
        bad += 1
        print(f"DIFF\t{name}\t" + "; ".join(f"{k}: {a[k]!r} -> {b[k]!r}"[:300] for k in diff))
    else:
        print(f"SAME\t{name}")
sys.exit(1 if bad else 0)
