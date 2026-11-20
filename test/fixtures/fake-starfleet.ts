// A stand-in for StarFleet Command: answers /api/health on the port in argv[2].
// Like the real service it reads `.env` in its data folder (DATA_DIR) and obeys
// REQUIRE_API_KEY (every other request needs a key listed in API_KEYS, a stand-in
// for its key store), INITIAL_PASSWORD (the dashboard password) and HOSTNAME (the
// address it binds, default the loopback address).
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const env: Record<string, string | undefined> = { ...process.env };
const dir = process.env.DATA_DIR;
if (dir !== undefined && existsSync(join(dir, ".env")))
  for (const line of readFileSync(join(dir, ".env"), "utf8").split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0 && !line.startsWith("#"))
      env[line.slice(0, eq).trim()] ??= line.slice(eq + 1).trim();
  }
const keys = (env.API_KEYS ?? "").split(",").filter((k) => k !== "");
const password = env.INITIAL_PASSWORD ?? "123456";

createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url === "/api/health") {
    res.statusCode = 200;
    res.end('{"status":"ok"}');
    return;
  }
  if (req.url === "/api/auth/login" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      let given = "";
      try {
        given = JSON.parse(body).password;
      } catch {}
      res.statusCode = given === password ? 200 : 401;
      res.end("{}");
    });
    return;
  }
  if (req.url === "/v1/models") {
    const auth = req.headers.authorization ?? "";
    const ok =
      !keys.length && env.REQUIRE_API_KEY !== "true"
        ? true
        : keys.some((k) => auth === `Bearer ${k}`);
    res.statusCode = ok ? 200 : 401;
    res.end('{"data":[]}');
    return;
  }
  res.statusCode = 404;
  res.end("{}");
}).listen(Number(process.argv[2]), env.HOSTNAME ?? "127.0.0.1");
