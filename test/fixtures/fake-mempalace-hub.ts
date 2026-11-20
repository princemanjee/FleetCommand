// A stand-in for the Memory Alpha hub (`mempalace serve`): serves `/healthz` and `/mcp`
// (JSON-RPC `mempalace_status`, `mempalace_add_drawer`, `mempalace_search`) on argv[2],
// backed directly by `chroma.sqlite3` inside `MEMPALACE_PALACE_PATH` (or `argv[3]`).
// Checks `MEMPALACE_MCP_HTTP_TOKEN` when set, and refuses index reads when a
// `.index-needs-repair` marker is present in the archive folder.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const port = Number(process.argv[2]);
const archiveDir = process.argv[3] ?? process.env.MEMPALACE_PALACE_PATH ?? "";
const token = process.env.MEMPALACE_MCP_HTTP_TOKEN;

if (!archiveDir) {
  console.error("fake-mempalace-hub: archive directory required");
  process.exit(2);
}

mkdirSync(archiveDir, { recursive: true });
const dbPath = join(archiveDir, "chroma.sqlite3");

function openDb(): Database {
  const db = new Database(dbPath);
  db.run(
    "CREATE TABLE IF NOT EXISTS drawers (id INTEGER PRIMARY KEY AUTOINCREMENT, wing TEXT NOT NULL, room TEXT NOT NULL, content TEXT NOT NULL, source_file TEXT, added_by TEXT)",
  );
  return db;
}

const db = openDb();

const server = createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  if (req.url === "/healthz") {
    res.statusCode = 200;
    res.end('{"status":"ok"}\n');
    return;
  }
  if (token !== undefined && token !== "") {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.statusCode = 401;
      res.end('{"error":"unauthorized"}');
      return;
    }
  }
  if (req.url !== "/mcp" || req.method !== "POST") {
    res.statusCode = 404;
    res.end("{}");
    return;
  }
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    let msg: {
      id: unknown;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    try {
      msg = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      res.statusCode = 400;
      res.end("{}");
      return;
    }
    const name = msg.params?.name ?? "";
    const a = msg.params?.arguments ?? {};
    if (existsSync(join(archiveDir, ".index-needs-repair"))) {
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          error: {
            code: -32000,
            message: "chroma index corrupt: run mempalace repair",
          },
        }),
      );
      return;
    }
    const reply = (payload: unknown) =>
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            content: [{ type: "text", text: JSON.stringify(payload) }],
          },
        }),
      );
    if (name === "mempalace_status") {
      const row = db.query("SELECT COUNT(*) AS n FROM drawers").get() as {
        n: number;
      };
      reply({ total_drawers: row.n, palace_path: archiveDir });
      return;
    }
    if (name === "mempalace_add_drawer") {
      db.query(
        "INSERT INTO drawers (wing, room, content, source_file, added_by) VALUES (?, ?, ?, ?, ?)",
      ).run(
        String(a.wing ?? ""),
        String(a.room ?? ""),
        String(a.content ?? ""),
        a.source_file === undefined ? null : String(a.source_file),
        a.added_by === undefined ? null : String(a.added_by),
      );
      reply({ success: true });
      return;
    }
    if (name === "mempalace_search") {
      const q = String(a.query ?? "").toLowerCase();
      const wing = a.wing === undefined ? null : String(a.wing);
      const room = a.room === undefined ? null : String(a.room);
      const limit = Number(a.limit ?? 20);
      const all = db
        .query(
          "SELECT id, wing, room, content, source_file FROM drawers ORDER BY id ASC",
        )
        .all() as {
        id: number;
        wing: string;
        room: string;
        content: string;
        source_file: string | null;
      }[];
      const matches = all
        .filter(
          (d) =>
            d.content.toLowerCase().includes(q) &&
            (wing === null || d.wing === wing) &&
            (room === null || d.room === room),
        )
        .slice(0, limit)
        .map((d) => ({
          wing: d.wing,
          room: d.room,
          text: d.content,
          ...(d.source_file ? { source_file: d.source_file } : {}),
        }));
      reply({ results: matches });
      return;
    }
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Unknown tool: ${name}` },
      }),
    );
  });
});

process.on("SIGTERM", () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
});
process.on("SIGINT", () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
});

server.listen(port, "127.0.0.1");
