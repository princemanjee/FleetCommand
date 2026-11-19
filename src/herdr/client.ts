// The typed herdr-core client (plan task 28): JSON-RPC 2.0, one message per line,
// protocol generation 1. The request and result types are the generated
// src/herdr/types.ts, derived from the committed `hc schema` snapshot; the
// transport is a parameter, so tests run against a fake and never need a running
// core (the real one is openHcSession in transport.ts). Standard library only.
import {
  HC_METHODS,
  HC_METHOD_NAMES,
  PROTOCOL_GENERATION,
  type HelloRequest,
  type HelloResult,
  type HcMethodMeta,
  type HcMethodRequest,
  type HcMethodResult,
  type HcMethodName,
} from "./types.ts";

/** Every error the client raises. */
export class HcError extends Error {}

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
  ): Promise<HcMethodResult[M]>;
}

function metaOf(method: HcMethodName): HcMethodMeta {
  const meta = HC_METHODS.find((m) => m.name === method);
  if (meta === undefined)
    throw new HcError(`unknown method ${method}: not in the generated table`);
  return meta;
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
export function createHcClient(transport: HcTransport): HcClient {
  return {
    methodNames: () => HC_METHOD_NAMES,
    hello: async (params: HelloRequest = {}) => {
      const request: HelloRequest = {
        ...params,
        generation: params.generation ?? PROTOCOL_GENERATION,
      };
      let reply: unknown;
      try {
        reply = await transport.request("hello", request);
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
    ) => {
      const meta = metaOf(method);
      const request = params as Record<string, unknown>;
      for (const name of meta.required)
        if (!(name in request) || request[name] === undefined)
          throw new HcError(
            `missing required parameter "${name}" for method ${method}`,
          );
      const reply = await transport.request(method, { ...request });
      return reply as HcMethodResult[M];
    },
  };
}
