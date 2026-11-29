// P10.SS1.SH1.T5: the Mac fleetctl is signed with one local identity and identifier, so the
// keychain's "Always Allow" survives upgrades; doctor names an ad-hoc signed fleetctl.
import { describe, expect, it } from "bun:test";
import { runDoctorCommand } from "../src/doctor.ts";
import {
  adhocLine,
  FLEETCTL_IDENTIFIER,
  parseCodesignInfo,
  parseIdentityHash,
  type RunResult,
  SIGNING_IDENTITY,
  signFleetctl,
} from "../src/mac-signing.ts";

const HASH = "8924758FB1E5BA61A2CDBC7130B24FD58772847C";
const ok = (stdout = "", stderr = ""): RunResult => ({
  status: 0,
  stdout,
  stderr,
});
const ADHOC = `Executable=/x/fleetctl
Identifier=a.out
CodeDirectory v=20400 size=495166 flags=0x20002(adhoc,linker-signed) hashes=15471+0 location=embedded
Signature=adhoc
`;
const SIGNED = `Executable=/x/fleetctl
Identifier=${FLEETCTL_IDENTIFIER}
CodeDirectory v=20500 size=495166 flags=0x0(none) hashes=15471+0 location=embedded
Signature size=1727
TeamIdentifier=not set
`;
const IDENTITIES = `
Policy: Code Signing
  Matching identities
  1) ${HASH} "${SIGNING_IDENTITY}" (CSSMERR_TP_NOT_TRUSTED)
     1 identities found
`;

/** A stand-in for security, openssl and codesign that records each call. */
function fakeMac(opts: { hasIdentity: boolean; importFails?: boolean }) {
  const calls: string[][] = [];
  let identity = opts.hasIdentity;
  let signed = false;
  const run = (cmd: string, args: string[]): RunResult => {
    calls.push([cmd, ...args]);
    if (cmd === "security" && args[0] === "find-identity")
      return ok(identity ? IDENTITIES : "0 identities found\n");
    if (cmd === "security" && args[0] === "import") {
      if (opts.importFails)
        return {
          status: 1,
          stdout: "",
          stderr: "User interaction is not allowed.",
        };
      identity = true;
      return ok("1 identity imported.");
    }
    if (cmd === "openssl") return ok();
    if (cmd === "codesign" && args[0] === "--force") {
      signed = true;
      return ok();
    }
    if (cmd === "codesign" && args[0] === "-dv")
      return ok("", signed ? SIGNED : ADHOC);
    return { status: 1, stdout: "", stderr: `unexpected ${cmd}` };
  };
  return { run, calls };
}

describe("reading signatures", () => {
  it("reads an ad-hoc build as Identifier=a.out, ad hoc", () => {
    expect(parseCodesignInfo(ADHOC)).toEqual({
      identifier: "a.out",
      adhoc: true,
    });
  });
  it("reads a signed build as the fleetctl identifier, not ad hoc", () => {
    expect(parseCodesignInfo(SIGNED)).toEqual({
      identifier: FLEETCTL_IDENTIFIER,
      adhoc: false,
    });
  });
  it("finds the local identity even when it is not trusted", () => {
    expect(parseIdentityHash(IDENTITIES)).toBe(HASH);
    expect(parseIdentityHash('  1) ABCDEF "Someone Else"\n')).toBeUndefined();
  });
});

describe("signing fleetctl", () => {
  it("signs with the existing identity and the fleetctl identifier", () => {
    const mac = fakeMac({ hasIdentity: true });
    const r = signFleetctl("/d/fleetctl", mac.run);
    expect(r).toEqual({ kind: "signed", created: false, identity: HASH });
    expect(mac.calls).toContainEqual([
      "codesign",
      "--force",
      "--sign",
      HASH,
      "--identifier",
      FLEETCTL_IDENTIFIER,
      "/d/fleetctl",
    ]);
    expect(mac.calls.some((c) => c[0] === "openssl")).toBe(false);
  });

  it("makes the identity once in the login keychain, usable by codesign only", () => {
    const mac = fakeMac({ hasIdentity: false });
    const r = signFleetctl("/d/fleetctl", mac.run);
    expect(r).toEqual({ kind: "signed", created: true, identity: HASH });
    const imp = mac.calls.find((c) => c[0] === "security" && c[1] === "import");
    expect(imp).toBeDefined();
    expect(imp).toContain("login.keychain");
    expect(imp?.[imp.indexOf("-T") + 1]).toBe("/usr/bin/codesign");
    // Never opened to every program.
    expect(imp).not.toContain("-A");
    // A second upgrade finds it and makes nothing.
    const again = signFleetctl("/d/fleetctl", mac.run);
    expect(again).toEqual({ kind: "signed", created: false, identity: HASH });
  });

  it("packs the identity in a form macOS security can import, whichever openssl is on PATH", () => {
    // Homebrew OpenSSL 3+ defaults to AES-256 and a SHA-256 MAC, which SecKeychainItemImport
    // rejects as "MAC verification failed"; the legacy SHA1/3DES form imports on both.
    const mac = fakeMac({ hasIdentity: false });
    signFleetctl("/d/fleetctl", mac.run);
    const pack = mac.calls.find((c) => c[0] === "openssl" && c[1] === "pkcs12");
    expect(pack).toBeDefined();
    expect(pack?.[pack.indexOf("-keypbe") + 1]).toBe("PBE-SHA1-3DES");
    expect(pack?.[pack.indexOf("-certpbe") + 1]).toBe("PBE-SHA1-3DES");
    expect(pack?.[pack.indexOf("-macalg") + 1]).toBe("sha1");
  });

  it("reports a locked keychain instead of failing silently", () => {
    const mac = fakeMac({ hasIdentity: false, importFails: true });
    const r = signFleetctl("/d/fleetctl", mac.run);
    expect(r.kind).toBe("failed");
    if (r.kind === "failed")
      expect(r.reason).toContain("User interaction is not allowed");
    expect(
      mac.calls.some((c) => c[0] === "codesign" && c[1] === "--force"),
    ).toBe(false);
  });
});

describe("doctor names an ad-hoc signed fleetctl", () => {
  it("has a line naming the program, Identifier=a.out and the fix", () => {
    const line = adhocLine("/u/.local/bin/fleetctl", parseCodesignInfo(ADHOC));
    expect(line).toContain("/u/.local/bin/fleetctl is ad-hoc signed");
    expect(line).toContain("Identifier=a.out");
    expect(line).toContain("bun run upgrade");
    expect(adhocLine("/x", parseCodesignInfo(SIGNED))).toBeNull();
  });

  it("fleetctl doctor reports it and exits 1; a signed one passes", () => {
    const repo = process.cwd();
    for (const [text, code] of [
      [ADHOC, 1],
      [SIGNED, 0],
    ] as const) {
      const out: string[] = [];
      const exit = runDoctorCommand([repo], {
        out: (l) => out.push(l),
        err: (l) => out.push(l),
        rea: () => null,
        signing: {
          programs: ["/u/.local/bin/fleetctl"],
          read: () => parseCodesignInfo(text),
        },
      });
      const named = out.some((l) => l.includes("is ad-hoc signed"));
      expect(named).toBe(code === 1);
      if (code === 1) expect(exit).toBe(1);
    }
  });
});
