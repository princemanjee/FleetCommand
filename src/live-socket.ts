// Bun's WebSocket shaped like the mod runtime's `websocket` module (read() / write() / close()): the headless
// host's stand-in for the window's WebSocket (task P26.SS3.SH1.T2). It reaches the real store.
export interface LiveSock {
  read(): Promise<string | Uint8Array>;
  write(d: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export function bunSocket(url: string): Promise<LiveSock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const q: (string | Uint8Array)[] = [];
    const waiters: {
      resolve: (v: string | Uint8Array) => void;
      reject: (e: Error) => void;
    }[] = [];
    let opened = false;
    let closed: Error | null = null;
    const end = (e: Error) => {
      closed ??= e;
      for (const w of waiters.splice(0)) w.reject(closed);
    };
    const sock: LiveSock = {
      read: () =>
        q.length
          ? Promise.resolve(q.shift() as string | Uint8Array)
          : closed
            ? Promise.reject(closed)
            : new Promise((res, rej) =>
                waiters.push({ resolve: res, reject: rej }),
              ),
      write: async (d) => {
        if (closed) throw closed;
        ws.send(d);
      },
      close: async () => {
        ws.close();
        end(new Error("closed"));
      },
    };
    ws.onopen = () => {
      opened = true;
      resolve(sock);
    };
    ws.onmessage = (e) => {
      const d =
        typeof e.data === "string"
          ? e.data
          : new Uint8Array(e.data as ArrayBuffer);
      const w = waiters.shift();
      if (w) w.resolve(d);
      else q.push(d);
    };
    ws.onerror = () => {
      if (!opened) reject(new Error(`could not connect to ${url}`));
      end(new Error("socket error"));
    };
    ws.onclose = () => {
      if (!opened) reject(new Error(`could not connect to ${url}`));
      end(new Error("closed"));
    };
  });
}
