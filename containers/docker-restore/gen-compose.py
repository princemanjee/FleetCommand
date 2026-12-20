#!/usr/bin/env python3
"""Generate one durable compose file per compose project from recorded docker inspects.

Usage: gen-compose.py <restore-dir>
Writes <restore-dir>/compose/<project>/compose.yaml (JSON, which is valid YAML).
Env lives in <restore-dir>/run/<name>.env (mode 600, made by gen-run.py), read raw.
"""
import json, os, sys, glob

root = sys.argv[1]
projects = {}


def dur(v):
    return f"{int(v) // 1000000}ms"


for path in sorted(glob.glob(os.path.join(root, "inspect", "container-*.json"))):
    c = json.load(open(path))[0]
    cfg, hc = c["Config"], c["HostConfig"]
    lab = cfg.get("Labels") or {}
    proj = lab.get("com.docker.compose.project")
    if not proj:
        continue
    name = c["Name"].lstrip("/")
    svc = lab["com.docker.compose.service"]
    imgl = {}
    ip = os.path.join(root, "inspect", "image-" + c["Image"].split(":")[-1] + ".json")
    if os.path.exists(ip):
        imgl = (json.load(open(ip))[0].get("Config") or {}).get("Labels") or {}
    s = {"image": cfg["Image"], "container_name": name}
    if cfg.get("Hostname") and cfg["Hostname"] != c["Id"][:12]:
        s["hostname"] = cfg["Hostname"]
    for k, ck in (("user", "User"), ("working_dir", "WorkingDir"), ("domainname", "Domainname"), ("stop_signal", "StopSignal")):
        if cfg.get(ck):
            s[k] = cfg[ck]
    if cfg.get("StopTimeout") is not None:
        s["stop_grace_period"] = f"{cfg['StopTimeout']}s"
    if cfg.get("Tty"):
        s["tty"] = True
    if cfg.get("OpenStdin"):
        s["stdin_open"] = True
    if cfg.get("Entrypoint") is not None:
        s["entrypoint"] = cfg["Entrypoint"]
    if cfg.get("Cmd") is not None:
        s["command"] = cfg["Cmd"]
    s["env_file"] = [{"path": f"../../run/{name}.env", "format": "raw"}]
    own = {k: v for k, v in lab.items() if not k.startswith("com.docker.compose.") and imgl.get(k) != v}
    if own:
        s["labels"] = own
    h = cfg.get("Healthcheck")
    if h and h.get("Test"):
        hh = {"test": h["Test"]} if h["Test"] != ["NONE"] else {"disable": True}
        for k, ck in (("interval", "Interval"), ("timeout", "Timeout"), ("start_period", "StartPeriod"), ("start_interval", "StartInterval")):
            if h.get(ck):
                hh[k] = dur(h[ck])
        if h.get("Retries"):
            hh["retries"] = h["Retries"]
        s["healthcheck"] = hh
    rp = (hc.get("RestartPolicy") or {}).get("Name")
    if rp and rp != "no":
        s["restart"] = rp
    if hc.get("Memory"):
        s["mem_limit"] = hc["Memory"]
    if hc.get("MemorySwap"):
        s["memswap_limit"] = hc["MemorySwap"]
    if hc.get("MemoryReservation"):
        s["mem_reservation"] = hc["MemoryReservation"]
    if hc.get("NanoCpus"):
        s["cpus"] = hc["NanoCpus"] / 1e9
    if hc.get("PidsLimit"):
        s["pids_limit"] = hc["PidsLimit"]
    if hc.get("ShmSize") and hc["ShmSize"] != 67108864:
        s["shm_size"] = hc["ShmSize"]
    for k, ck in (("privileged", "Privileged"), ("init", "Init"), ("read_only", "ReadonlyRootfs")):
        if hc.get(ck):
            s[k] = True
    for k, ck in (("cap_add", "CapAdd"), ("cap_drop", "CapDrop"), ("security_opt", "SecurityOpt"),
                  ("extra_hosts", "ExtraHosts"), ("dns", "Dns")):
        if hc.get(ck):
            s[k] = hc[ck]
    if hc.get("Devices"):
        s["devices"] = [f"{d['PathOnHost']}:{d['PathInContainer']}:{d['CgroupPermissions']}" for d in hc["Devices"]]
    if hc.get("Sysctls"):
        s["sysctls"] = hc["Sysctls"]
    if hc.get("Ulimits"):
        s["ulimits"] = {u["Name"]: {"soft": u["Soft"], "hard": u["Hard"]} for u in hc["Ulimits"]}
    if hc.get("Tmpfs"):
        s["tmpfs"] = [f"{k}:{v}" if v else k for k, v in hc["Tmpfs"].items()]
    lc = hc.get("LogConfig") or {}
    if lc.get("Type"):
        s["logging"] = {"driver": lc["Type"], **({"options": lc["Config"]} if lc.get("Config") else {})}
    plat = c.get("ImageManifestDescriptor", {}).get("platform", {})
    if plat.get("architecture") and plat["architecture"] != "arm64":
        s["platform"] = f"{plat.get('os', 'linux')}/{plat['architecture']}"
    p = projects.setdefault(proj, {"services": {}, "volumes": {}, "networks": {}})
    vols = []
    for m in c.get("Mounts") or []:
        ro = not m.get("RW", True)
        if m["Type"] == "volume":
            vi = json.load(open(os.path.join(root, "inspect", f"volume-{m['Name']}.json")))[0]
            vl = vi.get("Labels") or {}
            if vl.get("com.docker.compose.project") == proj:
                key = vl["com.docker.compose.volume"]
                p["volumes"][key] = {"name": m["Name"]}
            else:
                key = m["Name"]
                p["volumes"][key] = {"name": m["Name"], "external": True}
            v = {"type": "volume", "source": key, "target": m["Destination"]}
        elif m["Type"] == "bind":
            src = m["Source"][len("/host_mnt"):] if m["Source"].startswith("/host_mnt") else m["Source"]
            v = {"type": "bind", "source": src, "target": m["Destination"], "bind": {"create_host_path": False}}
        else:
            v = {"type": m["Type"], "target": m["Destination"]}
        if ro:
            v["read_only"] = True
        vols.append(v)
    if vols:
        s["volumes"] = vols
    ports = []
    for cport, binds in (hc.get("PortBindings") or {}).items():
        num, proto = cport.split("/")
        for b in binds or []:
            pp = {"target": int(num), "protocol": proto}
            if b.get("HostPort"):
                pp["published"] = b["HostPort"]
            if b.get("HostIp"):
                pp["host_ip"] = b["HostIp"]
            ports.append(pp)
    if ports:
        s["ports"] = ports
    nets = {}
    for n, nv in (c["NetworkSettings"]["Networks"] or {}).items():
        key = n[len(proj) + 1:] if n.startswith(proj + "_") else n
        p["networks"][key] = {"name": n} if key != n else {"name": n, "external": True}
        al = [x for x in (nv.get("Aliases") or []) if x not in (name, c["Id"][:12], svc)]
        nets[key] = {"aliases": al} if al else None
    s["networks"] = nets
    dep = lab.get("com.docker.compose.depends_on") or ""
    if dep:
        d = {}
        for item in dep.split(","):
            parts = item.split(":")
            d[parts[0]] = {"condition": parts[1], "restart": parts[2] == "true"} if len(parts) > 2 else {"condition": "service_started"}
        s["depends_on"] = d
    p["services"][svc] = s

for proj, p in projects.items():
    d = os.path.join(root, "compose", proj)
    os.makedirs(d, exist_ok=True)
    doc = {"name": proj, "services": p["services"]}
    if p["networks"]:
        doc["networks"] = p["networks"]
    if p["volumes"]:
        doc["volumes"] = p["volumes"]
    f = os.path.join(d, "compose.yaml")
    with open(f, "w") as fh:
        fh.write(f"# Durable compose file for project {proj}, generated from docker inspect by gen-compose.py.\n")
        fh.write("# Env (secrets included) lives in ../../run/<container>.env, mode 600. JSON is valid YAML.\n")
        json.dump(doc, fh, indent=2)
        fh.write("\n")
    print("wrote", f, "services:", ", ".join(sorted(p["services"])))
