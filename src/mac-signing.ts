// A stable code signature for the Mac fleetctl (task P10.SS1.SH1.T5). `bun build --compile`
// signs ad hoc (Identifier=a.out, Signature=adhoc), so the keychain's designated requirement for
// it is the code hash, and every rebuild is a stranger: the "Always Allow" the owner gave the old
// binary no longer matches and the keychain asks for the login password again. Signing every
// build with one local, self-signed code-signing certificate and one identifier makes the
// designated requirement `identifier "local.fleetcommand.fleetctl" and certificate leaf = H"…"`,
// which every later build meets. The certificate is made once, its key usable by codesign only
// (the secret items' own access lists are never touched).
// It lives in its own keychain with no password (owner-only file), not in the login keychain: an
// SSH session sees the login keychain locked even while the owner is logged in at the Mac, and
// codesign then fails with errSecInternalComponent (proved on the Mac; a key partition list does
// not change that).
// The signing keychain is unlocked with the empty password by every upgrade, from Terminal or SSH.
// Its key guards nothing a process running as the owner could not already reach by running the
// Always-Allowed fleetctl itself.
// Programs start from argument lists; every outside effect goes through a runner tests replace.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { releaseUpgradeCommand } from "./release-install.ts";

/** The common name of the local signing certificate. */
export const SIGNING_IDENTITY = "FleetCommand Local Signing";
/** The code identifier every signed fleetctl carries. */
export const FLEETCTL_IDENTIFIER = "local.fleetcommand.fleetctl";

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
export type SignRunner = (cmd: string, args: string[]) => RunResult;

export const realSignRunner: SignRunner = (cmd, args) => {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? String(r.error) : ""),
  };
};

export interface CodeSignature {
  identifier?: string;
  adhoc: boolean;
}

/** Read `codesign -dv` output (it writes to stderr): the identifier and whether it is ad hoc. */
export function parseCodesignInfo(text: string): CodeSignature {
  const identifier = /^Identifier=(.+)$/m.exec(text)?.[1]?.trim();
  const adhoc =
    /^Signature=adhoc$/m.test(text) ||
    /flags=0x[0-9a-f]+\([^)]*adhoc/.test(text);
  return identifier === undefined ? { adhoc } : { identifier, adhoc };
}

/** The signature of `program`; undefined when codesign cannot read one. */
export function readSignature(
  program: string,
  run: SignRunner = realSignRunner,
): CodeSignature | undefined {
  const r = run("codesign", ["-dv", program]);
  if (r.status !== 0) return undefined;
  return parseCodesignInfo(`${r.stderr}\n${r.stdout}`);
}

/**
 * The SHA-1 of the signing certificate in `security find-identity` output; undefined when absent.
 * Untrusted identities count: codesign signs with a self-signed certificate that is not trusted,
 * and the designated requirement names the certificate itself, so no trust setting is needed.
 */
export function parseIdentityHash(text: string): string | undefined {
  for (const line of text.split("\n")) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/.exec(line);
    if (m !== null && m[2] === SIGNING_IDENTITY) return m[1];
  }
  return undefined;
}

/** The keychain that holds the signing identity. */
export function signingKeychain(home: string = homedir()): string {
  // Not under ~/Library/Keychains: a keychain there is locked to an SSH session's codesign
  // (errSecInternalComponent) even once unlocked; the same keychain elsewhere signs (proved on
  // the Mac).
  return join(
    home,
    "Library",
    "Application Support",
    "FleetCommand",
    "signing.keychain-db",
  );
}

/** The command that unlocks the signing keychain (its password is empty). */
export function unlockCommand(keychain: string): string {
  return `security unlock-keychain -p "" "${keychain}"`;
}

/**
 * Unlock the signing keychain, making it first when it does not exist (empty password, no
 * auto-lock). Throws with the reason when neither works.
 */
export function openSigningKeychain(
  keychain: string,
  run: SignRunner = realSignRunner,
): void {
  if (run("security", ["unlock-keychain", "-p", "", keychain]).status === 0)
    return;
  run("mkdir", ["-p", "-m", "700", dirname(keychain)]);
  const made = run("security", ["create-keychain", "-p", "", keychain]);
  if (made.status !== 0)
    throw new Error(
      `could not open or make the signing keychain ${keychain}: ${(made.stderr || made.stdout).trim()}`,
    );
  run("security", ["set-keychain-settings", keychain]);
  // No password guards it, so only the owner may read it.
  run("chmod", ["600", keychain]);
  const opened = run("security", ["unlock-keychain", "-p", "", keychain]);
  if (opened.status !== 0)
    throw new Error(
      `made the signing keychain ${keychain} but cannot unlock it: ${(opened.stderr || opened.stdout).trim()}`,
    );
}

export function findSigningIdentity(
  run: SignRunner = realSignRunner,
  keychain: string = signingKeychain(),
): string | undefined {
  const r = run("security", ["find-identity", "-p", "codesigning", keychain]);
  return r.status === 0 ? parseIdentityHash(r.stdout) : undefined;
}

const CERT_CONFIG = `[req]
distinguished_name=dn
x509_extensions=ext
prompt=no
[dn]
CN=${SIGNING_IDENTITY}
[ext]
basicConstraints=critical,CA:false
keyUsage=critical,digitalSignature
extendedKeyUsage=critical,codeSigning
`;

/**
 * Make the signing certificate once in the (unlocked) signing keychain: a self-signed
 * code-signing certificate whose key only codesign may use. The key never leaves the keychain
 * afterwards; the temporary folder that held it is removed either way.
 */
export function createSigningIdentity(
  run: SignRunner = realSignRunner,
  keychain: string = signingKeychain(),
): string {
  const dir = mkdtempSync(join(tmpdir(), "fleetctl-signing-"));
  try {
    const cnf = join(dir, "cert.cnf");
    const key = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
    const p12 = join(dir, "identity.p12");
    writeFileSync(cnf, CERT_CONFIG);
    const made = run("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "7300",
      "-config",
      cnf,
    ]);
    if (made.status !== 0)
      throw new Error(`openssl req failed: ${made.stderr.trim()}`);
    // A one-time password for the file that carries the identity into the keychain.
    const pass = randomBytes(16).toString("hex");
    const packed = run("openssl", [
      "pkcs12",
      "-export",
      "-inkey",
      key,
      "-in",
      cert,
      "-out",
      p12,
      "-name",
      SIGNING_IDENTITY,
      "-passout",
      `pass:${pass}`,
      // macOS security imports only the legacy SHA1/3DES form; OpenSSL 3+ (Homebrew) defaults
      // to AES-256 with a SHA-256 MAC and the import fails "MAC verification failed". These
      // flags work on both LibreSSL (/usr/bin/openssl) and OpenSSL 3+.
      "-keypbe",
      "PBE-SHA1-3DES",
      "-certpbe",
      "PBE-SHA1-3DES",
      "-macalg",
      "sha1",
    ]);
    if (packed.status !== 0)
      throw new Error(`openssl pkcs12 failed: ${packed.stderr.trim()}`);
    const imported = run("security", [
      "import",
      p12,
      "-k",
      keychain,
      "-P",
      pass,
      "-T",
      "/usr/bin/codesign",
    ]);
    if (imported.status !== 0)
      throw new Error(
        `security import failed: ${(imported.stderr || imported.stdout).trim()}`,
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const hash = findSigningIdentity(run, keychain);
  if (hash === undefined)
    throw new Error(
      `the certificate "${SIGNING_IDENTITY}" was imported but codesign cannot find it`,
    );
  return hash;
}

export type SignOutcome =
  | { kind: "signed"; created: boolean; identity: string }
  | { kind: "failed"; reason: string };

/** Sign `program` with the local identity (made first when absent) and the fleetctl identifier. */
export function signFleetctl(
  program: string,
  run: SignRunner = realSignRunner,
  keychain: string = signingKeychain(),
): SignOutcome {
  let created = false;
  try {
    openSigningKeychain(keychain, run);
    let identity = findSigningIdentity(run, keychain);
    if (identity === undefined) {
      identity = createSigningIdentity(run, keychain);
      created = true;
    }
    const signed = run("codesign", [
      "--force",
      "--keychain",
      keychain,
      "--sign",
      identity,
      "--identifier",
      FLEETCTL_IDENTIFIER,
      program,
    ]);
    if (signed.status !== 0) {
      const said = (signed.stderr || signed.stdout).trim();
      // codesign says errSecInternalComponent when the key's keychain is locked.
      throw new Error(
        said.includes("errSecInternalComponent")
          ? `codesign failed: the signing keychain ${keychain} is locked (${said}); unlock it with: ${unlockCommand(keychain)}`
          : `codesign failed: ${said}`,
      );
    }
    const sig = readSignature(program, run);
    if (
      sig === undefined ||
      sig.adhoc ||
      sig.identifier !== FLEETCTL_IDENTIFIER
    )
      throw new Error(
        `codesign left ${program} as ${sig === undefined ? "unreadable" : `Identifier=${sig.identifier ?? "?"}${sig.adhoc ? ", ad hoc" : ""}`}`,
      );
    return { kind: "signed", created, identity };
  } catch (e) {
    return {
      kind: "failed",
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * The doctor line for an ad-hoc signed fleetctl; null when its signature is stable. On a release
 * install (`release`) there is no checkout for `bun run upgrade`, so the line says what to do
 * there instead (D24).
 */
export function adhocLine(
  program: string,
  sig: CodeSignature | undefined,
  keychain: string = signingKeychain(),
  release = false,
): string | null {
  if (sig === undefined || !sig.adhoc) return null;
  if (release)
    return `fleetctl ${program} is ad-hoc signed (Identifier=${sig.identifier ?? "?"}), as every release download is, so the keychain may ask for your password after each upgrade: answer Always Allow at the Mac. To upgrade, run ${releaseUpgradeCommand("darwin")} again. To stop the prompts for good, install from a clone instead (zsh new-machine.sh --clone), which signs fleetctl on this Mac as ${FLEETCTL_IDENTIFIER}`;
  return `fleetctl ${program} is ad-hoc signed (Identifier=${sig.identifier ?? "?"}), so the keychain asks for your password after every upgrade; run bun run upgrade on this Mac (Terminal or SSH) to sign it as ${FLEETCTL_IDENTIFIER}; if signing says the signing keychain is locked, run: ${unlockCommand(keychain)}`;
}
