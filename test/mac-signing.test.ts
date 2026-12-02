// P10.SS1.SH1.T5: the Mac fleetctl is signed with one local identity and identifier, so the
// keychain's "Always Allow" survives upgrades; doctor names an ad-hoc signed fleetctl.
import { describe, expect, it } from "bun:test";
import { sep } from "node:path";
import { runDoctorCommand } from "../src/doctor.ts";
import {
  adhocLine,
  FLEETCTL_IDENTIFIER,
  parseCodesignInfo,
  parseIdentityHash,
  type RunResult,
  SIGNING_IDENTITY,
  signFleetctl,
  signingKeychain,
  unlockCommand,
} from "../src/mac-signing.ts";
import { keepSignedFleetctl } from "../src/upgrade.ts";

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
function fakeMac(opts: {
  hasIdentity: boolean;
  importFails?: boolean;
  hasKeychain?: boolean;
  keychainLocked?: boolean;
}) {
  const calls: string[][] = [];
  let identity = opts.hasIdentity;
  let keychain = opts.hasKeychain ?? opts.hasIdentity;
  let signed = false;
  const run = (cmd: string, args: string[]): RunResult => {
    calls.push([cmd, ...args]);
    if (cmd === "security" && args[0] === "unlock-keychain")
      return keychain
        ? ok()
        : {
            status: 1,
            stdout: "",
            stderr: "The specified keychain could not be found.",
          };
    if (cmd === "security" && args[0] === "create-keychain") {
      keychain = true;
      return ok();
    }
    if (cmd === "security" && args[0] === "set-keychain-settings") return ok();
    if (cmd === "mkdir" || cmd === "chmod") return ok();
    if (cmd === "codesign" && args[0] === "--force" && opts.keychainLocked)
      return {
        status: 1,
        stdout: "",
        stderr:
          "/d/fleetctl: replacing existing signature\n/d/fleetctl: errSecInternalComponent",
      };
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
      "--keychain",
      signingKeychain(),
      "--sign",
      HASH,
      "--identifier",
      FLEETCTL_IDENTIFIER,
      "/d/fleetctl",
    ]);
    expect(mac.calls.some((c) => c[0] === "openssl")).toBe(false);
  });

  it("makes the identity once in its own keychain, usable by codesign only", () => {
    const mac = fakeMac({ hasIdentity: false });
    const r = signFleetctl("/d/fleetctl", mac.run);
    expect(r).toEqual({ kind: "signed", created: true, identity: HASH });
    const imp = mac.calls.find((c) => c[0] === "security" && c[1] === "import");
    expect(imp).toBeDefined();
    expect(imp?.[imp.indexOf("-k") + 1]).toBe(signingKeychain());
    expect(imp).not.toContain("login.keychain");
    // The signing keychain was made with the empty password, so SSH can unlock it, outside
    // ~/Library/Keychains (locked to SSH there), and readable by the owner only.
    expect(signingKeychain("/u")).toBe(
      "/u/Library/Application Support/FleetCommand/signing.keychain-db".replaceAll(
        "/",
        sep,
      ),
    );
    expect(mac.calls).toContainEqual(["chmod", "600", signingKeychain()]);
    expect(mac.calls).toContainEqual([
      "security",
      "create-keychain",
      "-p",
      "",
      signingKeychain(),
    ]);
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

  it("unlocks the signing keychain before every signing, so it signs over SSH", () => {
    const mac = fakeMac({ hasIdentity: true });
    signFleetctl("/d/fleetctl", mac.run);
    const unlock = mac.calls.findIndex(
      (c) => c[0] === "security" && c[1] === "unlock-keychain",
    );
    const sign = mac.calls.findIndex(
      (c) => c[0] === "codesign" && c[1] === "--force",
    );
    expect(unlock).toBeGreaterThanOrEqual(0);
    expect(unlock).toBeLessThan(sign);
    expect(mac.calls[unlock]).toEqual([
      "security",
      "unlock-keychain",
      "-p",
      "",
      signingKeychain(),
    ]);
    expect(mac.calls.some((c) => c[1] === "create-keychain")).toBe(false);
  });

  it("names the exact unlock command when codesign finds the keychain locked", () => {
    const mac = fakeMac({ hasIdentity: true, keychainLocked: true });
    const r = signFleetctl("/d/fleetctl", mac.run);
    expect(r.kind).toBe("failed");
    if (r.kind === "failed") {
      expect(r.reason).toContain("errSecInternalComponent");
      expect(r.reason).toContain(unlockCommand(signingKeychain()));
    }
    expect(unlockCommand("/k/s.keychain-db")).toBe(
      'security unlock-keychain -p "" "/k/s.keychain-db"',
    );
  });

  it("reports a failed import instead of failing silently", () => {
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

describe("upgrade keeps a signed fleetctl", () => {
  const sigs: Record<string, string> = {
    "/d/adhoc": ADHOC,
    "/d/signed": SIGNED,
    "/u/signed": SIGNED,
    "/u/adhoc": ADHOC,
  };
  const read = (p: string) =>
    sigs[p] === undefined ? undefined : parseCodesignInfo(sigs[p] as string);

  it("never replaces a signed fleetctl with an ad-hoc build, and says why", () => {
    const why = keepSignedFleetctl("/d/adhoc", "/u/signed", read);
    expect(why).toContain("kept /u/signed");
    expect(why).toContain(`signed as ${FLEETCTL_IDENTIFIER}`);
    expect(why).toContain("ad hoc (Identifier=a.out)");
    expect(why).toContain("ask for your password again");
  });

  it("places a signed build over anything, and an ad-hoc build over an ad-hoc one", () => {
    expect(keepSignedFleetctl("/d/signed", "/u/signed", read)).toBeNull();
    expect(keepSignedFleetctl("/d/signed", "/u/adhoc", read)).toBeNull();
    expect(keepSignedFleetctl("/d/adhoc", "/u/adhoc", read)).toBeNull();
  });
});

describe("doctor names an ad-hoc signed fleetctl", () => {
  it("has a line naming the program, Identifier=a.out and the fix", () => {
    const line = adhocLine("/u/.local/bin/fleetctl", parseCodesignInfo(ADHOC));
    expect(line).toContain("/u/.local/bin/fleetctl is ad-hoc signed");
    expect(line).toContain("Identifier=a.out");
    expect(line).toContain("bun run upgrade");
    expect(line).toContain(unlockCommand(signingKeychain()));
    expect(adhocLine("/x", parseCodesignInfo(SIGNED))).toBeNull();
  });

  it("on a release install says what to do with no source checkout, not bun run upgrade", () => {
    const line = adhocLine(
      "/u/.local/bin/fleetctl",
      parseCodesignInfo(ADHOC),
      undefined,
      true,
    );
    expect(line).toContain("/u/.local/bin/fleetctl is ad-hoc signed");
    expect(line).not.toContain("bun run upgrade");
    expect(line).toContain("Always Allow");
    expect(line).toContain("zsh new-machine.sh --download");
    expect(line).toContain("zsh new-machine.sh --clone");
    expect(
      adhocLine("/x", parseCodesignInfo(SIGNED), undefined, true),
    ).toBeNull();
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
