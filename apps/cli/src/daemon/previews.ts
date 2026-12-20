import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname } from "node:path";
import { PlanspleaseError } from "../protocol.ts";
import { reference } from "../shared/reference.ts";
import { report } from "./log.ts";
import type { Store } from "./store.ts";

// Text is declared as UTF-8, because a page without its own charset would otherwise be garbled.
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function serve(store: Store, req: IncomingMessage, res: ServerResponse) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Any port is fine, since editors forward this one. Another host name means DNS rebinding.
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? ""))
    return res.writeHead(403).end();
  if (req.method !== "GET" && req.method !== "HEAD")
    return res.writeHead(405, { Allow: "GET, HEAD" }).end();
  const url = req.url ?? "";
  const [target = ""] = url.split("?", 1);
  if (!target.startsWith("/")) return res.writeHead(404).end();
  const { id, path } = reference(target.slice(1));
  const root = target === `/${id}`;
  const { folder, body } = store.file(id, path);
  if (folder && root)
    return res.writeHead(308, { Location: `/${id}/${url.slice(target.length)}` }).end();
  if (!folder && !root) return res.writeHead(404).end();
  const name = path ?? "index.html";
  const page = name === "index.html";
  if (page && req.method === "GET") {
    // A full disk must not stop someone from reading a saved page.
    try {
      store.opened(id);
    } catch (error) {
      report(error);
    }
  }
  res
    .writeHead(200, {
      "Content-Type": types[extname(name).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": body.length,
      // Expiry counts openings, so a browser has to ask for the page each time.
      "Cache-Control": page ? "no-cache" : "private, max-age=31536000, immutable",
    })
    .end(body);
}

export async function previews(store: Store) {
  const server = createServer((req, res) => {
    try {
      serve(store, req, res);
    } catch (error) {
      const known = error instanceof PlanspleaseError;
      if (!known) report(error);
      res.writeHead(known ? 404 : 500).end();
    }
  });
  const ports = new Set([store.port ?? 4777, ...Array.from({ length: 50 }, (_, i) => 4777 + i)]);
  for (const port of ports) {
    server.listen(port, "127.0.0.1");
    try {
      await once(server, "listening");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") continue;
      throw error;
    }
    store.remember(port);
    return { server, origin: `http://127.0.0.1:${port}` };
  }
  throw new Error("Ports 4777 to 4826 are all in use.");
}
