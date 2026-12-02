// One round trip: set, get, show the entry in the system's own tool, remove.
// Usage: bun spikes/secret-store/roundtrip.ts
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { getSecret, removeSecret, setSecret } from "./secret-store.ts";

/** The operating system's own view of the entry. Never prints the secret. */
export function systemToolView(
  platform: string,
  key: { service: string; name: string },
  /** On a Mac, the keychain file to look in; the default search list when absent. */
  keychain?: string,
): { command: string; output: string } {
  if (platform === "win32") {
    const output = execFileSync("cmdkey", ["/list"], { encoding: "utf8" })
      .split(/\r?\n/)
      .filter((line) => line.includes(`${key.service}/${key.name}`))
      .join("\n");
    return { command: "cmdkey /list", output };
  }
  if (platform === "darwin") {
    const args = ["find-generic-password", "-s", key.service, "-a", key.name];
    if (keychain !== undefined) args.push(keychain);
    const output = execFileSync("security", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { command: `security ${args.join(" ")}`, output };
  }
  throw new Error(`no system tool wired for ${platform}`);
}

async function timed<T>(fn: () => Promise<T> | T): Promise<[T, number]> {
  const start = performance.now();
  const result = await fn();
  return [result, Math.round((performance.now() - start) * 100) / 100];
}

if (import.meta.main) {
  const suffix = randomBytes(4).toString("hex");
  const key = { service: "fleetctl-spike", name: `throwaway-${suffix}` };
  const value = `value-${randomBytes(8).toString("hex")}`;
  let ok = false;
  try {
    const [, setMs] = await timed(() => setSecret(key, value));
    const [got, getMs] = await timed(() => getSecret(key));
    if (got !== value) throw new Error("get returned a different value");
    const view = systemToolView(process.platform, key);
    console.log(`$ ${view.command}\n${view.output}`);
    if (!view.output.includes(key.name)) {
      throw new Error("entry not visible in the system tool");
    }
    const [removed, removeMs] = await timed(() => removeSecret(key));
    if (!removed) throw new Error("remove reported nothing removed");
    if ((await getSecret(key)) !== null) throw new Error("entry still present");
    console.log(
      `RESULT ${process.platform} set=${setMs}ms get=${getMs}ms remove=${removeMs}ms OK`,
    );
    ok = true;
  } finally {
    if (!ok) {
      await removeSecret(key).catch(() => {});
      console.log(`RESULT ${process.platform} FAILED`);
      process.exitCode = 1;
    }
  }
}
