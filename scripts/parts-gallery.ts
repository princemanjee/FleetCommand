// `bun run parts:gallery [--port <n>]`: the parts gallery (docs/parts/index.html) on this machine only, without
// building the site. Here its button writes the clone into parts/; on the published site, which cannot write files, the
// same page hands over a .zip and the command instead (task P24.SS2.SH1.T10).
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { makeClone } from "./parts-clone.ts";
import { buildParts } from "./parts-lib.ts";

const say = (status: number, body: object) => Response.json(body, { status });

function page(root: string): Response {
  const body = readFileSync(
    join(root, "docs", "parts", "index.html"),
    "utf8",
  ).replace(/^---\r?\n[\s\S]*?\n---\r?\n/, "");
  return new Response(
    `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Section parts</title><link rel="stylesheet" href="/assets/css/fleet.css"></head>\n<body><main id="content" class="page">\n<script>window.FLEET_PARTS_LOCAL = true;</script>\n${body}\n</main></body></html>\n`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/** Answer one request. Only a page this server gave may write, and only assets/ is served beside the page. */
export async function handleGallery(
  root: string,
  req: Request,
): Promise<Response> {
  const url = new URL(req.url);
  // Another site's page, or a name pointed at this machine, must not reach the parts folder.
  const host = req.headers.get("host") ?? "";
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host))
    return say(403, { error: "this gallery answers on this machine only" });
  if (req.method === "POST" && url.pathname === "/clone") {
    if (
      req.headers.get("origin") !== `http://${host}` ||
      !req.headers.get("content-type")?.startsWith("application/json")
    )
      return say(403, { error: "only the gallery page may write a part" });
    try {
      const { from, name, options } = (await req.json()) as {
        from: string;
        name: string;
        options: object;
      };
      const part = makeClone(root, from, name, options ?? {});
      return say(200, { name: part.name, folder: `parts/${part.name}` });
    } catch (e) {
      return say(400, { error: (e as Error).message });
    }
  }
  if (req.method !== "GET") return say(405, { error: "not a page" });
  if (url.pathname === "/")
    return new Response(null, {
      status: 302,
      headers: { location: "/docs/parts/" },
    });
  if (/^\/docs\/parts\/(index\.html)?$/.test(url.pathname)) return page(root);
  let file = "";
  try {
    file = resolve(root, `.${decodeURIComponent(url.pathname)}`);
  } catch {
    return say(404, { error: "no such file" });
  }
  if (
    !file.startsWith(join(resolve(root), "assets") + sep) ||
    !existsSync(file) ||
    !statSync(file).isFile()
  )
    return say(404, { error: "no such file" });
  return new Response(Bun.file(file), {
    headers: { "cache-control": "no-store" },
  });
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const at = process.argv.indexOf("--port");
  const port = at > 0 ? Number(process.argv[at + 1]) : 4600;
  try {
    buildParts(root);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port,
      fetch: (req) => handleGallery(root, req),
    });
    console.log(
      `parts gallery: http://127.0.0.1:${server.port}/docs/parts/ (Ctrl+C ends it)`,
    );
  } catch (e) {
    console.error(`parts:gallery: ${(e as Error).message}`);
    process.exit(1);
  }
}
