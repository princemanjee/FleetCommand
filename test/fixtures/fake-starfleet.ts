// A stand-in for StarFleet Command: answers /api/health on the port in argv[2].
import { createServer } from "node:http";

createServer((req, res) => {
  res.statusCode = req.url === "/api/health" ? 200 : 404;
  res.setHeader("content-type", "application/json");
  res.end('{"status":"ok"}');
}).listen(Number(process.argv[2]), "127.0.0.1");
