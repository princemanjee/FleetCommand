// Copies the Hyperreal 3D and Terminal design systems into the site (P24.SS1.SH1.T1).
// Run: bun scripts/vendor-design-systems.ts --zips "<folder holding Hyperreal 3D.zip and Terminal.zip>"
// Writes assets/ds/{hyperreal,terminal,vendor}/ and assets/ds/SOURCE.md. Rerunnable: the same zips give the same
// files byte for byte. The zips are read in memory and never unzipped onto disk. The site loads nothing from a CDN.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, inflateRawSync } from "node:zlib";

export interface SystemSpec {
  /** Folder name under assets/ds/. */
  slug: "hyperreal" | "terminal";
  zip: string;
  /** Top folder inside the zip. */
  root: string;
  /** Wrapper class the rescoped tokens live under. */
  wrapper: string;
}

export const SYSTEMS: SystemSpec[] = [
  {
    slug: "hyperreal",
    zip: "Hyperreal 3D.zip",
    root: "Hyperreal 3D",
    wrapper: "ds-hyperreal",
  },
  {
    slug: "terminal",
    zip: "Terminal.zip",
    root: "Terminal",
    wrapper: "ds-terminal",
  },
];

/** Files taken from each zip (path inside the system's folder) and where they land under assets/ds/<slug>/. */
export const EXPECTED_FILES: { from: string; to: string }[] = [
  { from: "tokens.css", to: "tokens.css" },
  { from: "components/bundle.css", to: "bundle.css" },
  { from: "components/bundle.js", to: "bundle.js" },
];

const REACT_VERSION = "18.3.1";
/** React 18 UMD, from the npm tarballs, checked against npm's published integrity before use. */
export const REACT_PACKAGES = [
  {
    name: "react",
    integrity:
      "sha512-wS+hAgJShR0KhEvPJArfuPVN1+Hz1t0Y6n5jLrGQbkb4urgPE/0Rve+1kMB1v/oWgHgm4WIcV+i7F2pTVj+2iQ==",
    file: "umd/react.production.min.js",
    to: "react.production.min.js",
  },
  {
    name: "react-dom",
    integrity:
      "sha512-5m4nQKp+rZRb09LNH59GM4BxTh9251/ylbKIbpe7TpGxfJ+9kv6BLkLBXIjjspbgbnIBNqlI23tRnTWT0snUIw==",
    file: "umd/react-dom.production.min.js",
    to: "react-dom.production.min.js",
  },
];

export function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// ---- reading a zip in memory ----

export interface ZipEntry {
  name: string;
  /** Date of the entry as YYYY-MM-DD, from the zip's own record. */
  date: string;
  read(): Buffer;
}

export function readZip(bytes: Buffer): Map<string, ZipEntry> {
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip file (no end-of-archive record)");
  const count = bytes.readUInt16LE(eocd + 10);
  let p = bytes.readUInt32LE(eocd + 16);
  const entries = new Map<string, ZipEntry>();
  for (let n = 0; n < count; n++) {
    if (bytes.readUInt32LE(p) !== 0x02014b50)
      throw new Error("bad zip central directory");
    const method = bytes.readUInt16LE(p + 10);
    const dosTime = bytes.readUInt16LE(p + 12);
    const dosDate = bytes.readUInt16LE(p + 14);
    const csize = bytes.readUInt32LE(p + 20);
    const nameLen = bytes.readUInt16LE(p + 28);
    const extraLen = bytes.readUInt16LE(p + 30);
    const commentLen = bytes.readUInt16LE(p + 32);
    const local = bytes.readUInt32LE(p + 42);
    const name = bytes.toString("utf8", p + 46, p + 46 + nameLen);
    void dosTime;
    const date = `${1980 + (dosDate >> 9)}-${String((dosDate >> 5) & 15).padStart(2, "0")}-${String(dosDate & 31).padStart(2, "0")}`;
    entries.set(name, {
      name,
      date,
      read() {
        const start =
          local +
          30 +
          bytes.readUInt16LE(local + 26) +
          bytes.readUInt16LE(local + 28);
        const raw = bytes.subarray(start, start + csize);
        if (method === 0) return Buffer.from(raw);
        if (method === 8) return inflateRawSync(raw);
        throw new Error(`zip entry ${name} uses unsupported method ${method}`);
      },
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// ---- rescoping tokens ----

/**
 * Rewrites a tokens.css so every rule sits under a wrapper class and nothing is set on :root. `:root` becomes the
 * wrapper; `[data-theme="x"]` becomes the wrapper carrying that attribute; any other selector (type classes) becomes a
 * descendant of the wrapper.
 */
export function rescopeTokens(css: string, wrapper: string): string {
  const dot = `.${wrapper}`;
  let out = "";
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) {
      out += css.slice(i);
      break;
    }
    // Keep leading comments out of the selector text.
    let head = css.slice(i, open);
    let lead = "";
    for (;;) {
      const m = /^\s*\/\*[\s\S]*?\*\//.exec(head);
      if (!m) break;
      lead += m[0];
      head = head.slice(m[0].length);
    }
    const selector = head.trim();
    if (selector.startsWith("@"))
      throw new Error(
        `tokens.css has an at-rule (${selector}); cannot rescope`,
      );
    let depth = 1;
    let j = open + 1;
    let inComment = false;
    while (j < css.length && depth > 0) {
      if (inComment) {
        if (css.startsWith("*/", j)) {
          inComment = false;
          j++;
        }
      } else if (css.startsWith("/*", j)) {
        inComment = true;
        j++;
      } else if (css[j] === "{") depth++;
      else if (css[j] === "}") depth--;
      j++;
    }
    const body = css.slice(open + 1, j - 1);
    const scoped = selector
      .split(",")
      .map((s) => s.trim())
      .map((s) => {
        if (s === ":root") return dot;
        if (/^\[data-theme="[^"]*"\]$/.test(s)) return `${dot}${s}`;
        if (s.includes(":root"))
          throw new Error(`cannot rescope selector ${s}`);
        return `${dot} ${s}`;
      });
    out += `${lead.trim() ? `${lead.trim()}\n` : ""}${[...new Set(scoped)].join(", ")} {${body}}`;
    i = j;
  }
  return out.endsWith("\n") ? out : `${out}\n`;
}

// ---- the angle check ----

export interface AngleCheck {
  extrusionDeg: number | null;
  shadowDeg: number | null;
  gradientDegs: number[];
  differences: string[];
  notes: string[];
}

/**
 * Angles are read on the screen, in degrees clockwise from the right-hand direction (right 0, down 90, left 180,
 * up 270). Extrusion is the way a slab's visible sides run from its face; the owner's 225 is up and to the left. The
 * cast shadow runs the other way, so it is checked as the same axis. Gradients are CSS angles (135deg runs top left to
 * bottom right), the owner's 135.
 */
export function checkHyperrealAngles(
  bundleCss: string,
  bundleJs: string,
  tokensCss: string,
): AngleCheck {
  const differences: string[] = [];
  const notes: string[] = [];
  const screenAngle = (dx: number, dy: number) =>
    ((Math.round((Math.atan2(dy, dx) * 180) / Math.PI) % 360) + 360) % 360;

  // Extrusion: the ::before slab is pulled by --d up (top) and left (left).
  const slab =
    /::before\{[^}]*top:calc\(var\(--d\) \* -1\);left:calc\(var\(--d\) \* -1\)/.test(
      bundleCss,
    );
  let extrusionDeg: number | null = null;
  if (slab) extrusionDeg = screenAngle(-1, -1);
  else differences.push("could not find the slab extrusion rule in bundle.css");
  if (extrusionDeg !== null && extrusionDeg !== 225)
    differences.push(`extrusion runs ${extrusionDeg}°, the owner's is 225°`);

  // Shadow: the offsets of the layered material shadows.
  const offsets: [number, number][] = [];
  for (const m of tokensCss.matchAll(
    /--(?:panel|overlay|section|card|titlebar|control)-shadow:\s*([^;]+);/g,
  )) {
    for (const layer of (m[1] ?? "").split(/,(?![^(]*\))/)) {
      const nums = /^\s*(-?\d+)px\s+(-?\d+)px/.exec(layer);
      if (nums) offsets.push([Number(nums[1]), Number(nums[2])]);
    }
  }
  let shadowDeg: number | null = null;
  if (offsets.length === 0)
    differences.push("found no shadow offsets in tokens.css");
  else {
    const sx = offsets.reduce((a, o) => a + o[0], 0);
    const sy = offsets.reduce((a, o) => a + o[1], 0);
    shadowDeg = screenAngle(sx, sy);
    notes.push(
      `cast shadows fall ${shadowDeg}° on screen (down and to the right, averaged over ${offsets.length} layers), the far side of the 225° extrusion axis, as light from the upper left gives`,
    );
    const quadrantOk = offsets.every(([x, y]) => x >= 0 && y >= 0);
    if (!quadrantOk) differences.push("a shadow layer falls up or to the left");
  }

  // Gradients: every CSS angle on a linear-gradient other than the straight 90 and 180 ones.
  const gradientDegs: number[] = [];
  for (const src of [bundleCss, bundleJs]) {
    for (const m of src.matchAll(/linear-gradient\(\s*(-?\d+(?:\.\d+)?)deg/g)) {
      const d = Number(m[1]);
      if (d !== 90 && d !== 180) gradientDegs.push(d);
    }
  }
  if (gradientDegs.length === 0)
    differences.push("found no diagonal gradient in the shipped files");
  for (const d of gradientDegs)
    if (d !== 135)
      differences.push(`gradient angle ${d}°, the owner's is 135°`);
  return { extrusionDeg, shadowDeg, gradientDegs, differences, notes };
}

// ---- the vendoring ----

export interface VendorResult {
  files: string[];
  angle: AngleCheck;
}

export type ReactFetcher = (
  pkg: (typeof REACT_PACKAGES)[number],
) => Promise<Buffer>;

/** Fetches a React npm tarball, checks its integrity and returns the UMD file inside it. */
export const fetchReactUmd: ReactFetcher = async (pkg) => {
  const url = `https://registry.npmjs.org/${pkg.name}/-/${pkg.name}-${REACT_VERSION}.tgz`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not fetch ${url}: ${res.status}`);
  const tgz = Buffer.from(await res.arrayBuffer());
  const digest = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
  if (digest !== pkg.integrity)
    throw new Error(`${pkg.name}@${REACT_VERSION} failed its integrity check`);
  const tar = gunzipSync(tgz);
  for (let p = 0; p + 512 <= tar.length; ) {
    const name = tar.toString("utf8", p, p + 100).replace(/\0.*$/s, "");
    if (!name) break;
    const size = Number.parseInt(
      tar.toString("ascii", p + 124, p + 136).trim(),
      8,
    );
    if (name === `package/${pkg.file}`)
      return Buffer.from(tar.subarray(p + 512, p + 512 + size));
    p += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${pkg.name} tarball has no ${pkg.file}`);
};

export async function vendorDesignSystems(opts: {
  zipsDir: string;
  outDir: string;
  fetchReact?: ReactFetcher;
}): Promise<VendorResult> {
  const { zipsDir, outDir } = opts;
  // Read and check everything before writing anything, so a refused zip leaves the site files as they were.
  const loaded = SYSTEMS.map((sys) => {
    const zipPath = join(zipsDir, sys.zip);
    if (!existsSync(zipPath)) throw new Error(`zip not found: ${zipPath}`);
    const zipBytes = readFileSync(zipPath);
    const entries = readZip(zipBytes);
    const files = EXPECTED_FILES.map((f) => {
      const name = `${sys.root}/${f.from}`;
      const entry = entries.get(name);
      if (!entry) throw new Error(`${sys.zip} is missing ${name}`);
      return { ...f, bytes: entry.read() };
    });
    const date = [...entries.values()]
      .map((e) => e.date)
      .sort()
      .at(-1) as string;
    return { sys, zipBytes, files, date };
  });

  // React: reuse what is already vendored when it is still the pinned build, else fetch it.
  const fetchReact = opts.fetchReact ?? fetchReactUmd;
  const vendor: { to: string; bytes: Buffer }[] = [];
  for (const pkg of REACT_PACKAGES) {
    const existing = join(outDir, "vendor", pkg.to);
    vendor.push({
      to: pkg.to,
      bytes: existsSync(existing)
        ? readFileSync(existing)
        : await fetchReact(pkg),
    });
  }

  const hyper = loaded.find((l) => l.sys.slug === "hyperreal");
  if (!hyper) throw new Error("Hyperreal system missing");
  const text = (l: typeof hyper, to: string) =>
    (l.files.find((f) => f.to === to)?.bytes ?? Buffer.alloc(0)).toString(
      "utf8",
    );
  const angle = checkHyperrealAngles(
    text(hyper, "bundle.css"),
    text(hyper, "bundle.js"),
    text(hyper, "tokens.css"),
  );

  const written: string[] = [];
  const put = (rel: string, bytes: Buffer | string) => {
    const full = join(outDir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, bytes);
    written.push(rel);
  };
  for (const l of loaded) {
    for (const f of l.files) put(`${l.sys.slug}/${f.to}`, f.bytes);
    put(
      `${l.sys.slug}/tokens.scoped.css`,
      `/* ${l.sys.slug} tokens rescoped under .${l.sys.wrapper}: sets nothing on the page root. Generated by scripts/vendor-design-systems.ts. */\n${rescopeTokens(text(l as typeof hyper, "tokens.css"), l.sys.wrapper)}`,
    );
  }
  for (const v of vendor) put(`vendor/${v.to}`, v.bytes);

  const lines = [
    "# Design systems copied into the site",
    "",
    "Generated by `scripts/vendor-design-systems.ts`: do not edit. Rerun it to refresh.",
    "",
  ];
  for (const l of loaded) {
    lines.push(
      `## ${l.sys.slug}`,
      "",
      `- zip: \`${l.sys.zip}\` (sha256 \`${sha256(l.zipBytes)}\`)`,
      `- zip dated: ${l.date}`,
      "",
      "| file | sha256 |",
      "| --- | --- |",
    );
    for (const f of l.files)
      lines.push(
        `| \`${l.sys.slug}/${f.to}\` (from \`${l.sys.root}/${f.from}\`) | \`${sha256(f.bytes)}\` |`,
      );
    const scoped = readFileSync(
      join(outDir, `${l.sys.slug}/tokens.scoped.css`),
    );
    lines.push(
      `| \`${l.sys.slug}/tokens.scoped.css\` (tokens under \`.${l.sys.wrapper}\`) | \`${sha256(scoped)}\` |`,
      "",
    );
  }
  lines.push(
    `## vendor (React ${REACT_VERSION} UMD, from npm, integrity checked)`,
    "",
    "| file | sha256 |",
    "| --- | --- |",
  );
  for (const v of vendor)
    lines.push(`| \`vendor/${v.to}\` | \`${sha256(v.bytes)}\` |`);
  lines.push("");
  put("SOURCE.md", lines.join("\n"));
  return { files: written, angle };
}

export function parseArgs(argv: string[]): { zips: string; out: string } {
  let zips = "";
  let out = "assets/ds";
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--zips") zips = argv[++i] ?? "";
    else if (argv[i] === "--out") out = argv[++i] ?? out;
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!zips)
    throw new Error(
      'usage: bun scripts/vendor-design-systems.ts --zips "<folder with the two zips>"',
    );
  // Returned as given: no resolve, so a Windows path stays the path the user typed.
  return { zips, out };
}

if (import.meta.main) {
  try {
    const { zips, out } = parseArgs(process.argv.slice(2));
    const r = await vendorDesignSystems({ zipsDir: zips, outDir: out });
    for (const f of r.files) console.log(`wrote ${join(out, f)}`);
    const a = r.angle;
    console.log(
      `angle check: extrusion ${a.extrusionDeg}° (owner 225°), shadow ${a.shadowDeg}°, gradients ${[...new Set(a.gradientDegs)].join(", ")}° (owner 135°)`,
    );
    for (const n of a.notes) console.log(`  note: ${n}`);
    if (a.differences.length > 0) {
      console.log("DIFFERENCE: hold a decision, nothing was changed:");
      for (const d of a.differences) console.log(`  - ${d}`);
      process.exitCode = 2;
    } else console.log("angle check: no difference");
  } catch (e) {
    console.error(`vendor-design-systems: ${(e as Error).message}`);
    process.exit(1);
  }
}
