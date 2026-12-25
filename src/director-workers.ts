// The real screen-read and close for the Director's local time-out check (task P10.SS1.SH1.T178):
// each call opens its own short session to herdr-core, so the Director holds none between passes.
import { closeAgent } from "./adapters.ts";
import { createHcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { type ConnectOptions, connectHc } from "./herdr/transport.ts";

async function withCore<T>(
  connect: ConnectOptions | undefined,
  fn: (client: ReturnType<typeof createHcClient>) => Promise<T>,
): Promise<T> {
  const session = await connectHc({ timeoutMs: 10_000, ...connect });
  try {
    const client = createHcClient(session);
    await client.hello();
    return await fn(client);
  } finally {
    session.close();
  }
}

export function workerOps(connect?: ConnectOptions): {
  readScreen: (address: string) => Promise<string>;
  closeWorker: (address: string) => Promise<void>;
} {
  return {
    readScreen: (address) =>
      withCore(
        connect,
        async (c) => (await createTerminalOps(c).read(address, 200)).text,
      ),
    closeWorker: (address) =>
      withCore(connect, async (c) => {
        await closeAgent(c, address);
      }),
  };
}
