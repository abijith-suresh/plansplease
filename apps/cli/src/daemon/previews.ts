import { once } from "node:events";
import { createServer } from "node:http";
import { reference } from "../shared/runtime.ts";
import type { Store } from "./store.ts";

const contentTypeForPath = (path: string) => {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  return (
    {
      ".html": "text/html",
      ".htm": "text/html",
      ".css": "text/css",
      ".js": "text/javascript",
      ".mjs": "text/javascript",
      ".json": "application/json",
      ".svg": "image/svg+xml",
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
    }[extension] ?? "application/octet-stream"
  );
};

export async function previews(store: Store) {
  const server = createServer((req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    const { host } = req.headersDistinct;
    if (
      host?.length !== 1 ||
      ![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host ?? "")
    )
      return res.writeHead(403).end();
    if (req.method !== "GET" && req.method !== "HEAD")
      return res.writeHead(405, { Allow: "GET, HEAD" }).end();
    try {
      const target = req.url?.split("?", 1)[0];
      if (!target?.startsWith("/")) return res.writeHead(404).end();
      const { id, path } = reference(target.slice(1));
      const { folder, body } = store.file(id, path);
      if (!folder && target.endsWith("/")) return res.writeHead(404).end();
      if (folder && !path && !target.endsWith("/"))
        return res
          .writeHead(308, { Location: `/${id}/${req.url?.slice(target.length) ?? ""}` })
          .end();
      if (req.method === "GET" && (!path || path === "index.html")) store.opened(id);
      res
        .writeHead(200, {
          "Content-Type": contentTypeForPath(path ?? "index.html"),
          "Content-Length": body.length,
          "Cache-Control": "public, max-age=31536000, immutable",
        })
        .end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.maxHeadersCount = 0;
  const ports = new Set([store.port, ...Array.from({ length: 50 }, (_, i) => 4777 + i)]);
  let port: number;
  for (const candidate of ports) {
    if (!candidate) continue;
    port = candidate;
    server.listen(port, "127.0.0.1");
    try {
      await once(server, "listening");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") continue;
      throw error;
    }
    store.remember(port);
    return { server, origin: `http://localhost:${port}` };
  }
  throw new Error("All preview ports are busy.");
}
