#!/usr/bin/env python3
"""Generate one recreate script per container from its recorded docker inspect.

Usage: gen-run.py <restore-dir>
Reads <restore-dir>/inspect/container-*.json, writes <restore-dir>/run/<name>.sh,
<name>.env (mode 600) and <name>.labels. Prints bind sources missing on the host.
"""
import json, os, shlex, sys, glob

root = sys.argv[1]
outdir = os.path.join(root, "run")
os.makedirs(outdir, exist_ok=True)
missing = []


def ns(v):
    # nanoseconds -> docker duration string
    return f"{int(v) // 1000000}ms"


for path in sorted(glob.glob(os.path.join(root, "inspect", "container-*.json"))):
    c = json.load(open(path))[0]
    name = c["Name"].lstrip("/")
    cfg, hc = c["Config"], c["HostConfig"]
    a = ["docker", "create", "--name", name]
    if c.get("Platform") and c["Platform"] != "linux":
        pass
    # image architecture: pass platform for non-native images
    arch = c.get("_arch")
    a += ["--hostname", cfg["Hostname"]] if cfg.get("Hostname") and cfg["Hostname"] != c["Id"][:12] else []
    if cfg.get("Domainname"):
        a += ["--domainname", cfg["Domainname"]]
    if cfg.get("User"):
        a += ["--user", cfg["User"]]
    if cfg.get("WorkingDir"):
        a += ["--workdir", cfg["WorkingDir"]]
    if cfg.get("Tty"):
        a.append("--tty")
    if cfg.get("OpenStdin"):
        a.append("--interactive")
    if cfg.get("StopSignal"):
        a += ["--stop-signal", cfg["StopSignal"]]
    if cfg.get("StopTimeout") is not None:
        a += ["--stop-timeout", str(cfg["StopTimeout"])]
    # env and labels go to side files
    envf = os.path.join(outdir, f"{name}.env")
    with open(envf, "w") as f:
        for e in cfg.get("Env") or []:
            if "\n" in e:
                raise SystemExit(f"{name}: multi-line env not supported: {e.split('=')[0]}")
            f.write(e + "\n")
    os.chmod(envf, 0o600)
    imgl = {}
    ip = os.path.join(root, "inspect", "image-" + c["Image"].split(":")[-1] + ".json")
    if os.path.exists(ip):
        imgl = (json.load(open(ip))[0].get("Config") or {}).get("Labels") or {}
    labf = os.path.join(outdir, f"{name}.labels")
    with open(labf, "w") as f:
        for k, v in sorted((cfg.get("Labels") or {}).items()):
            if imgl.get(k) == v:
                continue
            if "\n" in v:
                raise SystemExit(f"{name}: multi-line label {k}")
            f.write(f"{k}={v}\n")
    a += ["--env-file", "$D/" + f"{name}.env", "--label-file", "$D/" + f"{name}.labels"]
    # healthcheck
    h = cfg.get("Healthcheck")
    if h:
        t = h.get("Test") or []
        if t == ["NONE"]:
            a.append("--no-healthcheck")
        elif t:
            if t[0] == "CMD-SHELL":
                a += ["--health-cmd", t[1]]
            elif t[0] == "CMD":
                a += ["--health-cmd", shlex.join(t[1:])]
            for k, flag in (("Interval", "--health-interval"), ("Timeout", "--health-timeout"),
                            ("StartPeriod", "--health-start-period"), ("StartInterval", "--health-start-interval")):
                if h.get(k):
                    a += [flag, ns(h[k])]
            if h.get("Retries"):
                a += ["--health-retries", str(h["Retries"])]
    # restart, resources
    rp = hc.get("RestartPolicy") or {}
    if rp.get("Name") and rp["Name"] != "no":
        a += ["--restart", rp["Name"] + (f":{rp['MaximumRetryCount']}" if rp["Name"] == "on-failure" and rp.get("MaximumRetryCount") else "")]
    if hc.get("Memory"):
        a += ["--memory", str(hc["Memory"])]
    if hc.get("MemorySwap"):
        a += ["--memory-swap", str(hc["MemorySwap"])]
    if hc.get("MemoryReservation"):
        a += ["--memory-reservation", str(hc["MemoryReservation"])]
    if hc.get("NanoCpus"):
        a += ["--cpus", str(hc["NanoCpus"] / 1e9)]
    if hc.get("CpuShares"):
        a += ["--cpu-shares", str(hc["CpuShares"])]
    if hc.get("PidsLimit"):
        a += ["--pids-limit", str(hc["PidsLimit"])]
    if hc.get("ShmSize") and hc["ShmSize"] != 67108864:
        a += ["--shm-size", str(hc["ShmSize"])]
    if hc.get("Privileged"):
        a.append("--privileged")
    if hc.get("Init"):
        a.append("--init")
    if hc.get("ReadonlyRootfs"):
        a.append("--read-only")
    for cap in hc.get("CapAdd") or []:
        a += ["--cap-add", cap]
    for cap in hc.get("CapDrop") or []:
        a += ["--cap-drop", cap]
    for so in hc.get("SecurityOpt") or []:
        a += ["--security-opt", so]
    for d in hc.get("Devices") or []:
        a += ["--device", f"{d['PathOnHost']}:{d['PathInContainer']}:{d['CgroupPermissions']}"]
    for eh in hc.get("ExtraHosts") or []:
        a += ["--add-host", eh]
    for dns in hc.get("Dns") or []:
        a += ["--dns", dns]
    for k, v in (hc.get("Sysctls") or {}).items():
        a += ["--sysctl", f"{k}={v}"]
    for u in hc.get("Ulimits") or []:
        a += ["--ulimit", f"{u['Name']}={u['Soft']}:{u['Hard']}"]
    for k, v in (hc.get("Tmpfs") or {}).items():
        a += ["--tmpfs", f"{k}:{v}" if v else k]
    if hc.get("CgroupnsMode") == "host":
        a += ["--cgroupns", "host"]
    if hc.get("IpcMode") and hc["IpcMode"] not in ("private", "shareable", ""):
        a += ["--ipc", hc["IpcMode"]]
    if hc.get("PidMode"):
        a += ["--pid", hc["PidMode"]]
    lc = hc.get("LogConfig") or {}
    if lc.get("Type"):
        a += ["--log-driver", lc["Type"]]
        for k, v in (lc.get("Config") or {}).items():
            a += ["--log-opt", f"{k}={v}"]
    # mounts (from .Mounts, which carries type/rw/propagation)
    for m in c.get("Mounts") or []:
        ro = "" if m.get("RW", True) else ",readonly"
        if m["Type"] == "volume":
            a += ["--mount", f"type=volume,source={m['Name']},target={m['Destination']}{ro}"]
        elif m["Type"] == "bind":
            src = m["Source"]
            if src.startswith("/host_mnt"):
                src = src[len("/host_mnt"):]
            if not os.path.exists(src) and not src.startswith(("/var/run", "/run")):
                missing.append(f"{name}: {src}")
            a += ["--mount", f"type=bind,source={src},target={m['Destination']}{ro}"]
        elif m["Type"] == "tmpfs":
            a += ["--mount", f"type=tmpfs,target={m['Destination']}"]
    # ports
    for cport, binds in (hc.get("PortBindings") or {}).items():
        for b in binds or []:
            hip = b.get("HostIp") or ""
            hp = b.get("HostPort") or ""
            spec = (f"{hip}:" if hip else "") + (f"{hp}:" if hp else ("" if not hip else ":")) + cport
            a += ["--publish", spec]
    # network: first network at create, the rest connected after
    nets = c["NetworkSettings"]["Networks"] or {}
    mode = hc.get("NetworkMode") or "default"
    extra = []
    if mode in nets or mode not in ("default", "bridge", "host", "none") and not mode.startswith("container:"):
        first = mode
    else:
        first = mode
    a += ["--network", first]
    if first in nets:
        al = [x for x in (nets[first].get("Aliases") or []) if x != name and x != c["Id"][:12]]
        for x in al:
            a += ["--network-alias", x]
    for n, nv in nets.items():
        if n == first:
            continue
        al = [x for x in (nv.get("Aliases") or []) if x != name and x != c["Id"][:12]]
        extra.append((n, al))
    if cfg.get("Entrypoint") is not None:
        ep = cfg["Entrypoint"]
        a += ["--entrypoint", ep[0] if ep else ""]
        rest = ep[1:]
    else:
        rest = []
    plat = c.get("ImageManifestDescriptor", {}).get("platform", {})
    if plat.get("architecture") and plat["architecture"] != "arm64":
        a += ["--platform", f"{plat.get('os', 'linux')}/{plat['architecture']}"]
    # image: use the image ID when the config named an image ID, else the name
    img = cfg["Image"]
    a.append(img)
    cmdargs = rest + (cfg.get("Cmd") or [])

    def q(x):
        return '"$D/' + x[3:] + '"' if x.startswith("$D/") else shlex.quote(x)

    lines = ["#!/bin/bash", f"# Recreate container {name} exactly as recorded in inspect/container-{name}.json",
             "# Generated by gen-run.py. Does not start it: run start-all.sh or docker start.",
             "set -euo pipefail", 'D="$(cd "$(dirname "$0")" && pwd)"',
             " \\\n  ".join(q(x) for x in a + cmdargs)]
    for n, al in extra:
        lines.append(" ".join(["docker network connect"] + [f"--alias {shlex.quote(x)}" for x in al] + [shlex.quote(n), shlex.quote(name)]))
    sh = os.path.join(outdir, f"{name}.sh")
    open(sh, "w").write("\n".join(lines) + "\n")
    os.chmod(sh, 0o700)
    print("wrote", sh)

print("\nMISSING BIND SOURCES:" if missing else "\nall bind sources exist")
for m in missing:
    print("  ", m)
