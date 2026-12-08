import { McpServer } from "@modelcontextprotocol/server";
import type { Sql } from "postgres";
import { z } from "zod";
import { prepareMcpBundleUpload, prepareMcpHtmlUpload } from "./document-upload.ts";
import {
  createDocument,
  DOCUMENT_MAX_FILES,
  DOCUMENT_MAX_TITLE_LENGTH,
  DocumentQuotaExceededError,
  DocumentSizeLimitError,
  type DocumentSummary,
  DocumentValidationError,
  deleteDocument,
  getDocument,
  getDocumentFile,
  listDocumentFiles,
  listDocumentPage,
} from "./documents.ts";

const MAX_READ_CHARACTERS = 32_768;
const MAX_PAGE_SIZE = 50;
const cursorSchema = z.object({ createdAt: z.iso.datetime(), id: z.uuid() });
const titleSchema = z.string().min(1).max(DOCUMENT_MAX_TITLE_LENGTH);
const idSchema = z.string().min(1);
const pathSchema = z.string().min(1).max(1024);
const offsetSchema = z.number().int().min(0).optional();
const pageSizeSchema = z.number().int().min(1).max(MAX_PAGE_SIZE).optional();

function presentDocument(document: DocumentSummary) {
  return {
    id: document.id,
    title: document.title,
    sizeBytes: document.mcpBundleSizeBytes ?? document.totalSizeBytes,
    createdAt: document.createdAt.getTime(),
    ...(document.kind === "folder" ? { kind: "bundle" } : {}),
  };
}

function runTool(operation: () => Promise<unknown>) {
  return operation().then(
    (value) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] }),
    (error: unknown) => {
      if (
        error instanceof DocumentValidationError ||
        error instanceof DocumentSizeLimitError ||
        error instanceof DocumentQuotaExceededError
      ) {
        return { isError: true, content: [{ type: "text" as const, text: error.message }] };
      }
      // biome-ignore lint/suspicious/noConsole: Record internal errors without sending details to clients.
      console.error("mcp.tool_failed", {
        type: error instanceof Error ? error.name : "UnknownError",
      });
      return {
        isError: true,
        content: [{ type: "text" as const, text: "Document operation failed" }],
      };
    }
  );
}

function parseCursor(cursor: string | null) {
  if (cursor === null) return null;
  try {
    if (cursor.length > 256) throw new Error("Cursor too long");
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new DocumentValidationError("Invalid document cursor");
  }
}

export function createMcpDocumentTools(sql: Sql, ownerId: string, origin: string) {
  const server = new McpServer(
    { name: "plansplease-cloud", version: "0.1.0" },
    // The largest valid bundle has 1,538 input elements and object members.
    { maxToolInputElements: 2048 }
  );

  function presentUpload(id: string) {
    return { id, url: new URL(`/api/documents/${encodeURIComponent(id)}`, origin).href };
  }

  server.registerTool(
    "list_documents",
    {
      description: "List your cloud documents, newest first. Use nextCursor to continue.",
      inputSchema: z.object({ cursor: z.string().nullable().optional(), limit: pageSizeSchema }),
      annotations: { readOnlyHint: true },
    },
    async ({ cursor = null, limit = 25 }) =>
      runTool(async () => {
        const { documents, next } = await listDocumentPage(
          sql,
          ownerId,
          parseCursor(cursor),
          limit
        );
        return {
          documents: documents.map(presentDocument),
          nextCursor: next ? Buffer.from(JSON.stringify(next)).toString("base64url") : null,
        };
      })
  );

  server.registerTool(
    "read_document",
    {
      description:
        "Read your cloud document in chunks of up to 32768 characters. Bundle reads default to index.html; set path to read a CSS, JavaScript, or other text asset.",
      inputSchema: z.object({
        id: idSchema,
        offset: offsetSchema,
        maxCharacters: z.number().int().min(1).max(MAX_READ_CHARACTERS).optional(),
        path: pathSchema.optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id, offset = 0, maxCharacters = MAX_READ_CHARACTERS, path = "index.html" }) =>
      runTool(async () => {
        const document = await getDocument(sql, ownerId, id);
        if (!document) return null;
        const isBundle = document.kind === "folder";
        if (!isBundle && path !== "index.html") {
          throw new DocumentValidationError("Standalone HTML documents do not contain asset files");
        }
        const file = await getDocumentFile(sql, ownerId, id, path);
        if (!file) throw new DocumentValidationError(`Bundle entry was not found: ${path}.`);
        if (!file.contentType.endsWith("; charset=utf-8")) {
          throw new DocumentValidationError("read_document supports UTF-8 text files only");
        }
        const html = new TextDecoder().decode(file.bytes);
        const end = offset + maxCharacters;
        return {
          ...presentDocument(document),
          ...(isBundle ? { path } : {}),
          offset,
          totalCharacters: html.length,
          html: html.slice(offset, end),
          nextOffset: end < html.length ? end : null,
        };
      })
  );

  server.registerTool(
    "upload_document",
    {
      description:
        "Upload an HTML document to your cloud workspace. Maximum encoded size is 8 MiB.",
      inputSchema: z.object({ title: titleSchema, html: z.string() }),
      annotations: { readOnlyHint: false },
    },
    async ({ title, html }) =>
      runTool(async () => {
        const document = await createDocument(sql, prepareMcpHtmlUpload(ownerId, title, html));
        return presentUpload(document.id);
      })
  );

  server.registerTool(
    "list_bundle_files",
    {
      description:
        "List files in your uploaded artifact bundle, up to 50 files per page. Use nextOffset to continue.",
      inputSchema: z.object({ id: idSchema, offset: offsetSchema, limit: pageSizeSchema }),
      annotations: { readOnlyHint: true },
    },
    async ({ id, offset = 0, limit = MAX_PAGE_SIZE }) =>
      runTool(async () => {
        const document = await getDocument(sql, ownerId, id);
        if (!document) return null;
        if (document.kind !== "folder")
          throw new DocumentValidationError("Document is not a bundle");
        const files = await listDocumentFiles(sql, ownerId, id, offset, limit + 1);
        return {
          id,
          kind: "bundle",
          files: files.slice(0, limit),
          nextOffset: files.length > limit ? offset + limit : null,
        };
      })
  );

  server.registerTool(
    "upload_bundle",
    {
      description:
        "Upload an HTML/CSS/JavaScript artifact as one document. Requires root index.html. File paths are relative and URL-safe. Files contain UTF-8 text; at most 512 files and 8 MiB including the manifest. read_document reads its index.html. Each upload creates a new document.",
      inputSchema: z.object({
        title: titleSchema,
        files: z
          .array(z.object({ path: pathSchema, content: z.string() }))
          .min(1)
          .max(DOCUMENT_MAX_FILES),
      }),
      annotations: { readOnlyHint: false, idempotentHint: false },
    },
    async ({ title, files }) =>
      runTool(async () => {
        const document = await createDocument(sql, prepareMcpBundleUpload(ownerId, title, files));
        return { ...presentUpload(document.id), kind: "bundle", fileCount: files.length };
      })
  );

  server.registerTool(
    "delete_document",
    {
      description: "Delete one of your cloud documents.",
      inputSchema: z.object({ id: idSchema }),
      annotations: { destructiveHint: true },
    },
    async ({ id }) =>
      runTool(async () => ((await deleteDocument(sql, ownerId, id)) ? "accepted" : "not_found"))
  );

  return server;
}
