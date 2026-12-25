// Types of delta-fill.js, which is plain JavaScript so a FleetView window can run it.
export const PATH: string;
export function idOfKey(key: string): string;
export function typeOf(bucket: string, key: string): string;
export function bucketOf(type: string, key: string): string;
export function flatten(type: string, value: unknown): Record<string, unknown>;
export function compose(fields: Record<string, unknown>): unknown;
export function partName(gen: number, i: number): string;
export function segName(gen: number, i: number): string;
export function effectOf(
  line: unknown,
):
  | [
      type: string,
      key: string,
      set: Record<string, unknown>,
      unset: string[],
      removed: boolean,
    ]
  | null;

/** What stage 2's LiveValues (mods/fleet-view/livestore.js) offers a source. */
export interface FillValues {
  complete?: boolean;
  set(bucket: string, key: string, value: unknown, at?: number): void;
}
/** One source of stage 2's fill (mods/fleet-view/localcopy.js createFill). */
export interface FillSource {
  name: string;
  everyMs: number;
  downMs: number;
  limitMs: number;
  read(): Promise<boolean>;
}
export function createDeltaSource(o: {
  values: FillValues;
  readText: (name: string) => Promise<string | null>;
  now?: () => number;
  onEvent?: (bucket: string, key: string) => void;
  everyMs?: number;
  downMs?: number;
  limitMs?: number;
}): FillSource;
