import { cloudBundleContentType } from "@plansplease/core/cloud-bundle";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { Sql } from "postgres";
import { getCliUserId } from "./cli-credentials.ts";
import { readCliUpload } from "./document-upload.ts";
import {
  createDocument,
  deleteDocument,
  DocumentQuotaExceededError,
  DocumentSizeLimitError,
  DocumentValidationError,
  listDocumentSummaries,
} from "./documents.ts";

type CliDocumentEnv = { Variables: { userId: string } };

export function createCliDocumentRoutes(sql: Sql) {
  const routes = new Hono<CliDocumentEnv>();

  routes.onError((error, context) => {
    if (error instanceof DocumentValidationError)
      return context.json({ error: error.message }, 400);
    if (error instanceof DocumentSizeLimitError) return context.json({ error: error.message }, 413);
    if (error instanceof DocumentQuotaExceededError) {
      return context.json(
        {
          error:
            "Your account storage limit has been reached. Delete documents before uploading more.",
          code: "STORAGE_QUOTA_EXCEEDED",
        },
        409
      );
    }
    // biome-ignore lint/suspicious/noConsole: Log unexpected failures without returning details to the CLI.
    console.error(error);
    return context.json({ error: "Unexpected server error" }, 500);
  });

  const authenticate = createMiddleware<CliDocumentEnv>(async (context, next) => {
    context.header("Cache-Control", "private, no-store");
    const userId = await getCliUserId(sql, context.req.raw);
    if (!userId) return context.json({ error: "Authentication required" }, 401);
    context.set("userId", userId);
    await next();
  });

  routes.post("/upload", authenticate, async (context) => {
    const rawLength = context.req.header("content-length");
    if (rawLength === undefined)
      return context.json({ error: "Upload requires Content-Length." }, 411);
    const length = Number(rawLength);
    if (!/^\d+$/.test(rawLength) || !Number.isSafeInteger(length) || length <= 0) {
      return context.json({ error: "Content-Length must be a positive integer" }, 400);
    }

    const input = await readCliUpload(sql, context.var.userId, context.req.raw, length);
    const { id } = await createDocument(sql, input);
    return context.json({ id }, 201);
  });

  routes.get("/", authenticate, async (context) => {
    const documents = await listDocumentSummaries(sql, context.var.userId, 100);
    return context.json(
      documents.map(({ id, title, kind, totalSizeBytes, createdAt }) => ({
        _id: id,
        title,
        contentType: kind === "folder" ? cloudBundleContentType : "text/html",
        sizeBytes: totalSizeBytes,
        createdAt: createdAt.getTime(),
      }))
    );
  });

  routes.delete("/:id", authenticate, async (context) => {
    const deleted = await deleteDocument(sql, context.var.userId, context.req.param("id"));
    return deleted ? context.body(null, 204) : context.json({ error: "Document not found" }, 404);
  });

  return routes;
}
