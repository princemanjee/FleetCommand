// The only module that touches the operating system secret store.
// Bun.secrets is Bun-only: it uses Windows Credential Manager on Windows and
// the Keychain on macOS. If Node is ever needed, replace the three bodies
// below with a small maintained package; callers do not change.

export type SecretKey = { service: string; name: string };

export async function setSecret(key: SecretKey, value: string): Promise<void> {
  await Bun.secrets.set({ ...key, value });
}

export async function getSecret(key: SecretKey): Promise<string | null> {
  return await Bun.secrets.get(key);
}

/** Resolves true if an entry was removed, false if there was none. */
export async function removeSecret(key: SecretKey): Promise<boolean> {
  return await Bun.secrets.delete(key);
}
