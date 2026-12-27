// Whole files to and from a Sector, whatever their size (task P30.SS1.SH1.T108).
//
// herdr-core's file calls are bounded. One `file.read` gives a few MB of whole lines (measured: 4.8 to 6.1 MB, by
// what the text holds) and says which lines it gave and how many there are; one `file.write` over 8 MB is refused.
// A caller that wants a file, not a page of it, uses these two; `readSectorFile` and `writeSectorFile`
// (src/sector.ts) stay the single calls.
import { randomUUID } from "node:crypto";
import { type HcClient, HcError, HcRpcError } from "./herdr/client.ts";
import {
  execOnSector,
  readSectorFile,
  type SectorTarget,
  writeSectorFile,
} from "./sector.ts";
import { psQuote, windowsShellArgv } from "./windows-path.ts";

/** How often a read starts again when the file changed under it. */
export const WHOLE_READ_TRIES = 4;
const RETRY_AFTER_MS = 100;
/** The most sent in one write, or as one command's input; the core refuses more than 8 MB of either. */
export const ONE_WRITE_BYTES = 8_000_000;
const PART_BYTES = 4_000_000;
/** Seconds the other machine has to join the parts. */
const JOIN_TIMEOUT = 120;

/** The text of a whole file, or undefined when the file changed between two calls. `parts` counts the calls. */
async function readOnce(
  client: HcClient,
  path: string,
  o: SectorTarget,
): Promise<{ text: string; parts: number } | undefined> {
  const texts: string[] = [];
  let lines: number | undefined;
  let next = 1;
  do {
    let r: Awaited<ReturnType<typeof readSectorFile>>;
    try {
      r = await readSectorFile(
        client,
        path,
        next === 1 ? o : { ...o, offset: next },
      );
    } catch (e) {
      // Later calls only: the file is now shorter than what was read of it, or is gone for a moment.
      if (
        next > 1 &&
        e instanceof HcRpcError &&
        (e.kind === "invalid_params" || e.kind === "not_found")
      )
        return undefined;
      throw e;
    }
    if (lines !== undefined && r.lines !== lines) return undefined;
    lines = r.lines;
    if (lines > 0 && (r.first !== next || r.last < next))
      throw new HcError(
        `${path}: asked for line ${next} of ${lines}, got lines ${r.first} to ${r.last}`,
      );
    texts.push(r.text);
    next = r.last + 1;
  } while (next <= lines);
  return { text: texts.join(""), parts: texts.length };
}

/**
 * Read a whole text file on a Sector, in as many calls as it takes, joined exactly. When the file changed between
 * two calls (another count of lines, or `parses` refuses the joined text) it starts again; after
 * WHOLE_READ_TRIES it throws. A file that came in one call is one state of the file and is returned as it is, also
 * when `parses` refuses it: what is wrong with it is then the file's own.
 */
export async function readWholeSectorFile(
  client: HcClient,
  path: string,
  o: SectorTarget & { parses?: (text: string) => boolean } = {},
): Promise<string> {
  const { parses, ...target } = o;
  for (let i = 1; ; i++) {
    const r = await readOnce(client, path, target);
    if (
      r !== undefined &&
      (r.parts === 1 || parses === undefined || parses(r.text))
    )
      return r.text;
    if (i === WHOLE_READ_TRIES)
      throw new HcError(
        r === undefined
          ? `${path} changed while it was read, on each of ${WHOLE_READ_TRIES} tries`
          : `${path} came in ${r.parts} parts that do not fit together, on each of ${WHOLE_READ_TRIES} tries`,
      );
    await new Promise((done) => setTimeout(done, RETRY_AFTER_MS));
  }
}

// $1 the file, $2 the joined copy, $3 its size, then the parts. The copy starts as the old file to keep its mode.
const POSIX_JOIN = `set -e
file=$1; whole=$2; size=$3; shift 3
trap 'rm -f -- "$whole" "$@"' EXIT
if [ -f "$file" ]; then cp -p -- "$file" "$whole"; fi
cat -- "$@" > "$whole"
[ "$(wc -c < "$whole")" -eq "$size" ] || { echo "the joined file has another size" >&2; exit 1; }
mv -f -- "$whole" "$file"`;

function joinArgv(
  os: string,
  file: string,
  whole: string,
  size: number,
  parts: string[],
): string[] {
  if (os !== "Windows")
    return ["sh", "-c", POSIX_JOIN, "sh", file, whole, String(size), ...parts];
  // .NET resolves a relative path from the process's folder, which is where the core's file calls start too. The
  // swap is tried again while another program has the file open.
  return windowsShellArgv(
    [
      "$ErrorActionPreference = 'Stop'",
      `$file = [IO.Path]::GetFullPath(${psQuote(file)})`,
      `$whole = [IO.Path]::GetFullPath(${psQuote(whole)})`,
      `$parts = @(${parts.map(psQuote).join(", ")}) | ForEach-Object { [IO.Path]::GetFullPath($_) }`,
      `try { $out = [IO.File]::Create($whole); try { foreach ($p in $parts) { $in = [IO.File]::OpenRead($p); try { $in.CopyTo($out) } finally { $in.Dispose() } } } finally { $out.Dispose() }; if ((New-Object IO.FileInfo $whole).Length -ne ${size}) { throw 'the joined file has another size' }; for ($i = 1; ; $i++) { try { if ([IO.File]::Exists($file)) { [IO.File]::Replace($whole, $file, [NullString]::Value) } else { [IO.File]::Move($whole, $file) }; break } catch { if ($i -ge 20) { throw }; Start-Sleep -Milliseconds 100 } } } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 } finally { foreach ($p in @($whole) + $parts) { [IO.File]::Delete($p) } }`,
      "exit 0",
    ].join("; "),
  );
}

function removeArgv(os: string, files: string[]): string[] {
  if (os !== "Windows") return ["rm", "-f", "--", ...files];
  return windowsShellArgv(
    `foreach ($p in @(${files.map(psQuote).join(", ")})) { [IO.File]::Delete([IO.Path]::GetFullPath($p)) }; exit 0`,
  );
}

/** Remove a file this machine sent to a Sector, as well as it can: a failure is not told. */
export async function removeSentFile(
  client: HcClient,
  path: string,
  o: SectorTarget & { os: string },
): Promise<void> {
  const { os, ...target } = o;
  await execOnSector(client, removeArgv(os, [path]), {
    ...target,
    timeout: JOIN_TIMEOUT,
  }).catch(() => {});
}

/**
 * Write a whole file on a Sector whose system is `os` ("Windows", else a POSIX shell). Up to 8 MB it is one
 * `file.write`. A larger one goes as parts beside the file, which that machine joins and swaps in whole: a reader
 * sees the old file or the new one, never half. When it fails the old file stays and the parts are removed.
 */
export async function writeWholeSectorFile(
  client: HcClient,
  path: string,
  data: Uint8Array | string,
  o: SectorTarget & { os: string },
): Promise<void> {
  const { os, ...target } = o;
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  if (bytes.length <= ONE_WRITE_BYTES) {
    await writeSectorFile(client, path, bytes, target);
    return;
  }
  const id = randomUUID();
  const parts: string[] = [];
  try {
    for (let at = 0; at < bytes.length; at += PART_BYTES) {
      const part = `${path}.part-${id}-${parts.length + 1}`;
      parts.push(part);
      await writeSectorFile(
        client,
        part,
        bytes.subarray(at, at + PART_BYTES),
        target,
      );
    }
    const r = await execOnSector(
      client,
      joinArgv(os, path, `${path}.whole-${id}`, bytes.length, parts),
      { ...target, timeout: JOIN_TIMEOUT },
    );
    if (r.code !== 0)
      throw new HcError(
        `${path}: its ${parts.length} parts could not be joined (${r.timedOut ? "timed out" : `exit ${r.code}`}): ${Buffer.from(r.stderr).toString("utf8").trim()}`,
      );
  } catch (e) {
    // Best effort: the failure itself is what the caller must hear.
    await execOnSector(
      client,
      removeArgv(os, [...parts, `${path}.whole-${id}`]),
      { ...target, timeout: JOIN_TIMEOUT },
    ).catch(() => {});
    throw e;
  }
}
