// containers/linux/entrypoint.sh runs again at every `docker restart`, over what its last run left in
// the container layer and the home volume. Run it twice here with its system folders moved into a
// throwaway root and stand-ins for the programs that need root or Linux. The dropbearconvert
// stand-in refuses a file that is already there, as the real one does. Not on Windows.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const entrypoint = resolve(
  import.meta.dir,
  "..",
  "containers",
  "linux",
  "entrypoint.sh",
);
const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const STUBS: Record<string, string> = {
  su: "exit 0",
  // `install` without -o/-g: there is no `fleet` user here.
  install: `n=$#
while [ "$n" -gt 0 ]; do
  a=$1; shift; n=$((n - 1))
  case $a in -o|-g) shift; n=$((n - 1)) ;; *) set -- "$@" "$a" ;; esac
done
exec /usr/bin/install "$@"`,
  dropbearconvert: `[ -e "$4" ] && { echo "Couldn't create new file $4: File exists" >&2; exit 1; }
cp "$3" "$4"`,
  dropbear: "exit 0",
  sshd: "exit 0",
};

function setup(hostKeyOnMac: boolean) {
  const root = mkdtempSync(join(tmpdir(), "fleet-entrypoint-"));
  made.push(root);
  for (const d of ["bin", "etc/ssh", "run/fleet/host-key", "home/fleet"])
    mkdirSync(join(root, d), { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(root, "bin", name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(root, "bin", name), 0o755);
  }
  if (hostKeyOnMac)
    writeFileSync(
      join(root, "run/fleet/host-key/ssh_host_ed25519_key"),
      "the Mac's key\n",
    );
  writeFileSync(join(root, "run/fleet/authorized_keys"), "ssh-ed25519 AAAA\n");

  const script = join(root, "entrypoint.sh");
  writeFileSync(
    script,
    readFileSync(entrypoint, "utf8")
      .replaceAll("/usr/bin/dropbear ", `${root}/bin/dropbear `)
      .replaceAll("/usr/sbin/sshd", `${root}/bin/sshd`)
      .replaceAll(/(?<![\w~.])\/(etc|run|home)\//g, `${root}/$1/`),
  );
  const start = (sshd: "openssh" | "dropbear") => {
    const r = spawnSync("sh", [script], {
      env: { PATH: `${root}/bin:/usr/bin:/bin`, FLEET_SSHD: sshd },
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { code: r.status, err: r.stderr };
  };
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  return { root, start, read };
}

describe.skipIf(process.platform === "win32")("linux entrypoint", () => {
  for (const sshd of ["dropbear", "openssh"] as const)
    for (const hostKeyOnMac of [true, false])
      test(`${sshd} starts again after a restart, ${hostKeyOnMac ? "with" : "without"} a host key from the Mac`, () => {
        const t = setup(hostKeyOnMac);
        expect(t.start(sshd)).toEqual({ code: 0, err: expect.any(String) });
        const key = t.read("etc/ssh/fleet_host_ed25519_key");
        const again = t.start(sshd);
        expect(again.err).not.toContain("exists");
        expect(again.code).toBe(0);
        expect(t.read("etc/ssh/fleet_host_ed25519_key")).toBe(key);
        if (sshd === "dropbear")
          expect(t.read("etc/dropbear/fleet_host_ed25519_key")).toBe(key);
      });

  test("a changed host key on the Mac reaches Dropbear at the next start", () => {
    const t = setup(true);
    t.start("dropbear");
    writeFileSync(
      join(t.root, "run/fleet/host-key/ssh_host_ed25519_key"),
      "a new key\n",
    );
    expect(t.start("dropbear").code).toBe(0);
    expect(t.read("etc/dropbear/fleet_host_ed25519_key")).toBe("a new key\n");
  });

  // The home folder is a volume, so a lock left by an install the restart cut off is still there,
  // and its process number may belong to another program by now.
  test("clears the install lock the last run left", () => {
    const t = setup(true);
    const lock = join(
      t.root,
      "home/fleet/.local/state/fleetcommand/install.lock",
    );
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "pid"), `${process.pid}\n`);
    expect(t.start("openssh").code).toBe(0);
    expect(existsSync(lock)).toBe(false);
  });
});
