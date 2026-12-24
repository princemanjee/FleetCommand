// The typed herdr-core client (plan task 28): JSON-RPC 2.0, one message per line,
// protocol generation 1. The request and result types are the generated
// src/herdr/types.ts, derived from the committed `hc schema` snapshot; the
// transport is a parameter, so tests run against a fake and never need a running
// core (the real one is openHcSession in transport.ts). Standard library only.
import {
  HC_METHOD_NAMES,
  HC_METHODS,
  type HcMethodMeta,
  type HcMethodName,
  type HcMethodRequest,
  type HcMethodResult,
  type HelloRequest,
  type HelloResult,
  PROTOCOL_GENERATION,
} from "./types.ts";

/** Every error the client raises. */
export class HcError extends Error {}

/**
 * No reply came within the request's time limit. The request may still be running in the
 * core (a `terminal.send` still waiting for a quiet screen), so a caller must not assume
 * it did nothing.
 */
export class HcTimeoutError extends HcError {
  readonly kind = "timeout";
}

/** The core answered with a JSON-RPC error; `kind` is the stable `data.kind`. */
export class HcRpcError extends HcError {
  readonly code: number;
  readonly kind: string | undefined;
  readonly data: unknown;

  constructor(error: { code: number; message?: string; data?: unknown }) {
    const data = error.data;
    let kind: string | undefined;
    if (typeof data === "object" && data !== null) {
      const k = (data as { kind?: unknown }).kind;
      if (typeof k === "string") kind = k;
    }
    const where = kind === undefined ? "" : ` (${kind})`;
    super(
      `JSON-RPC error ${error.code}${where}: ${
        error.message === undefined ? "no message" : error.message
      }`,
    );
    this.code = error.code;
    this.kind = kind;
    this.data = data;
  }
}

/** The core answered hello with a protocol generation this client does not speak. */
export class HcGenerationError extends HcError {
  readonly reported: number;

  constructor(reported: number) {
    super(
      `unsupported protocol generation ${reported} from the core ` +
        `(this client speaks ${PROTOCOL_GENERATION}); update fleetctl or the core so the generations match`,
    );
    this.reported = reported;
  }
}

/**
 * A JSON-RPC 2.0 connection to a herdr-core: send the method and its params,
 * resolve the reply's `result`, reject with HcError (an HcRpcError on an
 * error reply) otherwise.
 */
export interface HcTransport {
  request(method: string, params: object): Promise<unknown>;
  /**
   * Open one more connection to the same core. An idempotent call that has had no
   * answer after `HEDGE_AFTER_MS` is sent once more on that connection; the first
   * answer wins and the other is dropped. A transport without this is never hedged.
   */
  fresh?(): Promise<HcTransport>;
  /** Close a connection opened by `fresh()` once the hedge has settled. */
  close?(): void;
}

export interface HcClient {
  /** The method names this client knows, from the generated method table. */
  methodNames(): readonly string[];
  /**
   * The handshake. Sends the generation this client speaks and refuses, with a
   * clear error, a core that reports another.
   */
  hello(params?: HelloRequest): Promise<HelloResult>;
  /** Call one method of the API this client speaks. */
  call<M extends HcMethodName>(
    method: M,
    params: HcMethodRequest[M],
    options?: HcCallOptions,
  ): Promise<HcMethodResult[M]>;
}

/** How long an idempotent call waits for an answer before it is sent once more on a fresh connection. */
export const HEDGE_AFTER_MS = 4_000;

/**
 * The methods that only read: sending one twice changes nothing, so a stalled call may be sent
 * once more on a fresh connection (after HEDGE_AFTER_MS); the first answer wins. Writing methods
 * are never in this list, so a writing call is never duplicated. `machine.exec` can write and is
 * not marked here; a caller whose exec only reads marks that call with `{ idempotent: true }`.
 */
export const IDEMPOTENT_METHODS: readonly HcMethodName[] = [
  "hello",
  "server.status",
  "templates.list",
  "terminal.list",
  "terminal.get",
  "terminal.read",
  "file.read",
  "doc.get",
  "machine.list",
  "rpc.discover",
];

const IDEMPOTENT_SET: ReadonlySet<string> = new Set<string>(IDEMPOTENT_METHODS);

/** Whether a method is marked idempotent (read-only). */
export function isIdempotentMethod(method: string): boolean {
  return IDEMPOTENT_SET.has(method);
}

export interface HcCallOptions {
  /**
   * Mark a call idempotent when its method is not read-only by nature (for example a read-only
   * `machine.exec`), or `false` to stop one call of a read-only method from being hedged. Never
   * mark a call that writes anything: a stalled marked call is sent a second time.
   */
  idempotent?: boolean;
}

export interface HcClientOptions {
  /** Milliseconds without an answer before an idempotent call is hedged. Default HEDGE_AFTER_MS (4000). */
  hedgeAfterMs?: number;
}

function metaOf(method: HcMethodName): HcMethodMeta {
  const meta = HC_METHODS.find((m) => m.name === method);
  if (meta === undefined)
    throw new HcError(`unknown method ${method}: not in the generated table`);
  return meta;
}

/**
 * Send one request, and when it has had no answer after `hedgeAfterMs` send one duplicate of it
 * on a fresh connection. The first answer wins and the other request is dropped. A fresh
 * connection that cannot be opened, or whose request fails, does not stop the original request
 * from answering; if both fail, the original's error is thrown.
 */
function hedgedRequest(
  transport: HcTransport,
  method: string,
  params: object,
  hedgeAfterMs: number,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let freshConnection: HcTransport | undefined;
    let duplicateStarted = false;
    let duplicateFailed = false;
    let originalFailed = false;
    let originalError: unknown;

    const closeFresh = (): void => {
      const conn = freshConnection;
      freshConnection = undefined;
      if (conn !== undefined && conn !== transport) {
        try {
          conn.close?.();
        } catch {
          // the fresh connection may already be closed
        }
      }
    };
    const succeed = (value: unknown): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      closeFresh();
      resolve(value);
    };
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      closeFresh();
      reject(error);
    };

    const original = Promise.resolve().then(() =>
      transport.request(method, params),
    );
    original.then(
      (value) => succeed(value),
      (error) => {
        if (settled) return;
        originalFailed = true;
        originalError = error;
        // Before a duplicate is in flight the error is the answer. Once one is in flight, wait
        // for it to answer or fail; a failed fresh connection cannot answer.
        if (!duplicateStarted || duplicateFailed) fail(originalError);
      },
    );

    const startDuplicate = (): void => {
      if (settled || transport.fresh === undefined) return;
      const fresh = transport.fresh;
      Promise.resolve()
        .then(() => fresh.call(transport))
        .then(
          (conn) => {
            if (settled) {
              if (conn !== transport) {
                try {
                  conn.close?.();
                } catch {
                  // already closed
                }
              }
              return;
            }
            freshConnection = conn;
            duplicateStarted = true;
            let duplicate: Promise<unknown>;
            try {
              duplicate = Promise.resolve(conn.request(method, params));
            } catch (error) {
              duplicateFailed = true;
              closeFresh();
              if (originalFailed) fail(originalError ?? error);
              return;
            }
            duplicate.then(
              (value) => succeed(value),
              () => {
                duplicateFailed = true;
                closeFresh();
                if (originalFailed) fail(originalError);
              },
            );
          },
          () => {
            // The fresh connection did not open: the original request carries on alone.
          },
        );
    };

    timer = setTimeout(startDuplicate, hedgeAfterMs);
  });
}

/**
 * Refuse a hello result from a core that reports a protocol generation this
 * client does not speak; return it unchanged when the generations match.
 */
export function checkGeneration(raw: unknown): HelloResult {
  if (typeof raw !== "object" || raw === null)
    throw new HcError(
      `malformed hello result: expected an object, got ${JSON.stringify(raw)}`,
    );
  const result = raw as HelloResult;
  if (
    typeof result.generation !== "number" ||
    !Number.isInteger(result.generation)
  )
    throw new HcError(
      `malformed hello result: generation is ${JSON.stringify(
        result.generation,
      )}, expected an integer`,
    );
  if (result.generation !== PROTOCOL_GENERATION)
    throw new HcGenerationError(result.generation);
  return result;
}

/** A client over one transport. */
export function createHcClient(
  transport: HcTransport,
  options: HcClientOptions = {},
): HcClient {
  const hedgeAfterMs =
    typeof options.hedgeAfterMs === "number" &&
    Number.isFinite(options.hedgeAfterMs) &&
    options.hedgeAfterMs >= 0
      ? options.hedgeAfterMs
      : HEDGE_AFTER_MS;
  const send = (
    method: HcMethodName,
    request: object,
    idempotent: boolean,
  ): Promise<unknown> =>
    idempotent && transport.fresh !== undefined
      ? hedgedRequest(transport, method, request, hedgeAfterMs)
      : transport.request(method, request);
  return {
    methodNames: () => HC_METHOD_NAMES,
    hello: async (params: HelloRequest = {}) => {
      const request: HelloRequest = {
        ...params,
        generation: params.generation ?? PROTOCOL_GENERATION,
      };
      let reply: unknown;
      try {
        reply = await send("hello", request, isIdempotentMethod("hello"));
      } catch (e) {
        if (e instanceof HcRpcError && e.kind === "unsupported_generation")
          throw new HcError(
            `the core refused protocol generation ${PROTOCOL_GENERATION} ` +
              `(JSON-RPC error ${e.code}, kind unsupported_generation)`,
          );
        throw e;
      }
      return checkGeneration(reply);
    },
    call: async <M extends HcMethodName>(
      method: M,
      params: HcMethodRequest[M],
      callOptions?: HcCallOptions,
    ) => {
      const meta = metaOf(method);
      const request = params as Record<string, unknown>;
      for (const name of meta.required)
        if (!(name in request) || request[name] === undefined)
          throw new HcError(
            `missing required parameter "${name}" for method ${method}`,
          );
      const idempotent = callOptions?.idempotent ?? isIdempotentMethod(method);
      const reply = await send(method, { ...request }, idempotent);
      return reply as HcMethodResult[M];
    },
  };
}
