import { randomUUID } from "node:crypto";
import { V1_MAX_BUNDLE_FILES, V1_MAX_BUNDLE_PATH_BYTES } from "@plansplease/core";
import { cloudDocumentMaxBytes, cloudDocumentTitleMaxLength } from "@plansplease/core/cloud-policy";
import type { Sql, TransactionSql } from "postgres";

export const DOCUMENT_MAX_BYTES = cloudDocumentMaxBytes;
export const ACCOUNT_QUOTA_BYTES = 500_000_000;
export const DOCUMENT_MAX_FILES = V1_MAX_BUNDLE_FILES;
export const DOCUMENT_MAX_TITLE_LENGTH = cloudDocumentTitleMaxLength;

export type DocumentKind = "file" | "folder";

export interface DocumentSummary {
  readonly id: string;
  readonly userId: string;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly totalSizeBytes: number;
  readonly mcpBundleSizeBytes: number | null;
  readonly createdAt: Date;
}

export interface DocumentFileInput {
  readonly relativePath: string;
  readonly bytes: Uint8Array;
}

export interface DocumentFileRecord {
  readonly documentId: string;
  readonly relativePath: string;
  readonly contentType: string;
  readonly bytes: Buffer<ArrayBuffer>;
}

export interface CreateDocumentInput {
  readonly userId: string;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly files: readonly DocumentFileInput[];
  readonly mcpBundleSizeBytes?: number;
}

export interface DocumentListResult {
  readonly documents: readonly DocumentSummary[];
  readonly usedBytes: number;
}

export class DocumentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentValidationError";
  }
}

export class DocumentSizeLimitError extends Error {
  constructor(message = "Document exceeds the 8 MiB per-document limit.") {
    super(message);
    this.name = "DocumentSizeLimitError";
  }
}

export class DocumentQuotaExceededError extends Error {
  constructor(message = "Upload exceeds the 500 MB account storage quota.") {
    super(message);
    this.name = "DocumentQuotaExceededError";
  }
}

const MIME_TYPES = new Map<string, string>([
  ["html", "text/html"],
  ["htm", "text/html"],
  ["css", "text/css"],
  ["js", "text/javascript"],
  ["mjs", "text/javascript"],
  ["json", "application/json"],
  ["map", "application/json"],
  ["txt", "text/plain"],
  ["md", "text/markdown"],
  ["svg", "image/svg+xml"],
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
  ["avif", "image/avif"],
  ["ico", "image/x-icon"],
  ["woff", "font/woff"],
  ["woff2", "font/woff2"],
  ["ttf", "font/ttf"],
  ["otf", "font/otf"],
  ["mp4", "video/mp4"],
  ["webm", "video/webm"],
  ["wasm", "application/wasm"],
]);

const UTF8_TEXT_TYPES = new Set([
  "text/html",
  "text/css",
  "text/javascript",
  "application/json",
  "text/plain",
  "text/markdown",
  "image/svg+xml",
]);

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function validateRelativePath(path: string, maxBytes = V1_MAX_BUNDLE_PATH_BYTES): string {
  if (!path || Buffer.byteLength(path, "utf8") > maxBytes) {
    throw new DocumentValidationError("File path is missing or too long.");
  }
  if (path.includes("\\") || path.startsWith("/") || path.endsWith("/") || hasControlChars(path)) {
    throw new DocumentValidationError(`Unsafe file path: ${JSON.stringify(path)}.`);
  }
  const segments = path.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new DocumentValidationError(`Unsafe file path: ${JSON.stringify(path)}.`);
    }
  }
  return path;
}

function mimeTypeForPath(relativePath: string): string {
  const filename = relativePath.split("/").at(-1) ?? "";
  const dotIndex = filename.lastIndexOf(".");
  if (dotIndex < 0 || dotIndex === filename.length - 1) {
    return "application/octet-stream";
  }
  const extension = filename.slice(dotIndex + 1).toLowerCase();
  return MIME_TYPES.get(extension) ?? "application/octet-stream";
}

function formatContentTypeHeader(contentType: string): string {
  return UTF8_TEXT_TYPES.has(contentType) ? `${contentType}; charset=utf-8` : contentType;
}

export function normalizeDocumentTitle(rawTitle: string, fallback: string): string {
  const candidate = (rawTitle.trim() || fallback.trim()).slice(0, DOCUMENT_MAX_TITLE_LENGTH).trim();
  if (!candidate || hasControlChars(candidate)) {
    throw new DocumentValidationError("Use a non-empty title without control characters.");
  }
  return candidate;
}

interface DocumentRow {
  readonly id: string;
  readonly user_id: string;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly total_size_bytes: number;
  readonly mcp_bundle_size_bytes: number | null;
  readonly created_at: Date;
}

function toDocumentSummary(row: DocumentRow): DocumentSummary {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    kind: row.kind,
    totalSizeBytes: Number(row.total_size_bytes),
    mcpBundleSizeBytes: row.mcp_bundle_size_bytes,
    createdAt: row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
  };
}

export async function getOwnerUsedBytes(
  sql: Sql | TransactionSql,
  userId: string
): Promise<number> {
  const rows = await sql<{ used: string }[]>`
    select coalesce(sum("total_size_bytes"), 0)::bigint as "used"
    from "documents"
    where "user_id" = ${userId}
  `;
  return Number(rows[0]?.used ?? 0);
}

export async function listDocumentSummaries(
  sql: Sql,
  userId: string,
  limit: number | null = null
): Promise<readonly DocumentSummary[]> {
  const rows = await sql<DocumentRow[]>`
    select "id", "user_id", "title", "kind", "total_size_bytes", "mcp_bundle_size_bytes", "created_at"
    from "documents"
    where "user_id" = ${userId}
    order by "created_at" desc, "id" desc
    limit ${limit}
  `;
  return rows.map(toDocumentSummary);
}

export async function listDocuments(sql: Sql, userId: string): Promise<DocumentListResult> {
  const documents = await listDocumentSummaries(sql, userId);
  const usedBytes = documents.reduce((sum, doc) => sum + doc.totalSizeBytes, 0);
  return { documents, usedBytes };
}

export interface DocumentPageCursor {
  readonly createdAt: string;
  readonly id: string;
}

export async function listDocumentPage(
  sql: Sql,
  userId: string,
  after: DocumentPageCursor | null,
  limit: number
) {
  const rows = await sql<(DocumentRow & { cursor_time: string })[]>`
    select "id", "user_id", "title", "kind", "total_size_bytes", "mcp_bundle_size_bytes", "created_at",
      to_char("created_at" at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "cursor_time"
    from "documents"
    where "user_id" = ${userId}
      ${after ? sql`and ("created_at", "id") < (${after.createdAt}::timestamptz, ${after.id})` : sql``}
    order by "created_at" desc, "id" desc
    limit ${limit + 1}
  `;
  const last = rows[limit - 1];
  return {
    documents: rows.slice(0, limit).map(toDocumentSummary),
    next: rows.length > limit && last ? { createdAt: last.cursor_time, id: last.id } : null,
  };
}

export async function getDocument(
  sql: Sql,
  userId: string,
  documentId: string
): Promise<DocumentSummary | null> {
  const rows = await sql<DocumentRow[]>`
    select "id", "user_id", "title", "kind", "total_size_bytes", "mcp_bundle_size_bytes", "created_at"
    from "documents"
    where "id" = ${documentId} and "user_id" = ${userId}
    limit 1
  `;
  const row = rows[0];
  return row ? toDocumentSummary(row) : null;
}

export async function listDocumentFiles(
  sql: Sql,
  userId: string,
  documentId: string,
  offset: number,
  limit: number
) {
  return sql<{ path: string; sizeBytes: number }[]>`
    select df."relative_path" as "path", octet_length(df."bytes") as "sizeBytes"
    from "document_files" df
    inner join "documents" d on d."id" = df."document_id"
    where df."document_id" = ${documentId} and d."user_id" = ${userId}
    order by df."position", df."relative_path"
    offset ${offset} limit ${limit}
  `;
}

export function getDocumentFile(
  sql: Sql,
  userId: string,
  documentId: string,
  relativePath: string
): Promise<DocumentFileRecord | null> {
  return readDocumentFile(sql, documentId, relativePath, userId);
}

// The preview route verifies the signed document ID before calling this.
export function getDocumentFileForPreview(
  sql: Sql,
  documentId: string,
  relativePath: string
): Promise<DocumentFileRecord | null> {
  return readDocumentFile(sql, documentId, relativePath, null);
}

async function readDocumentFile(
  sql: Sql,
  documentId: string,
  relativePath: string,
  userId: string | null
): Promise<DocumentFileRecord | null> {
  let safePath: string;
  try {
    safePath = validateRelativePath(relativePath);
  } catch {
    return null;
  }

  const rows = await sql<
    {
      document_id: string;
      relative_path: string;
      content_type: string;
      bytes: Buffer<ArrayBuffer>;
    }[]
  >`
    select df."document_id", df."relative_path", df."content_type", df."bytes"
    from "document_files" df
    inner join "documents" d on d."id" = df."document_id"
    where df."document_id" = ${documentId}
      ${userId === null ? sql`` : sql`and d."user_id" = ${userId}`}
      and df."relative_path" = ${safePath}
    limit 1
  `;
  const row = rows[0];
  if (!row) return null;

  return {
    documentId: row.document_id,
    relativePath: row.relative_path,
    contentType: row.content_type,
    bytes: row.bytes,
  };
}

export async function createDocument(
  sql: Sql,
  input: CreateDocumentInput
): Promise<DocumentSummary> {
  const title = normalizeDocumentTitle(input.title, "");
  if (input.files.length === 0) {
    throw new DocumentValidationError("Document must contain at least one file.");
  }
  if (input.files.length > DOCUMENT_MAX_FILES) {
    throw new DocumentValidationError(`Folders may contain at most ${DOCUMENT_MAX_FILES} files.`);
  }

  const seenPaths = new Set<string>();
  let totalSizeBytes = 0;

  for (const file of input.files) {
    const safePath = validateRelativePath(file.relativePath);
    if (seenPaths.has(safePath)) {
      throw new DocumentValidationError(`Duplicate file path: ${safePath}.`);
    }
    seenPaths.add(safePath);
    totalSizeBytes += file.bytes.byteLength;
    if (totalSizeBytes > DOCUMENT_MAX_BYTES) {
      throw new DocumentSizeLimitError();
    }
  }

  if (totalSizeBytes === 0) {
    throw new DocumentValidationError("Document must contain file content.");
  }

  if (input.kind === "file") {
    if (input.files.length !== 1 || !seenPaths.has("index.html")) {
      throw new DocumentValidationError("Single-file documents must store index.html.");
    }
  } else if (!seenPaths.has("index.html")) {
    throw new DocumentValidationError(
      "Folder documents must include an index.html file at the folder root."
    );
  }

  const documentId = randomUUID();

  return sql.begin("isolation level read committed", async (transaction) => {
    await transaction`
      select pg_advisory_xact_lock(
        hashtext('plansplease.cloud.user_quota'),
        hashtext(${input.userId})
      )
    `;

    const usedBytes = await getOwnerUsedBytes(transaction, input.userId);
    if (usedBytes + totalSizeBytes > ACCOUNT_QUOTA_BYTES) {
      throw new DocumentQuotaExceededError();
    }

    const docRows = await transaction<DocumentRow[]>`
      insert into "documents" ("id", "user_id", "title", "kind", "total_size_bytes", "mcp_bundle_size_bytes")
      values (${documentId}, ${input.userId}, ${title}, ${input.kind}, ${totalSizeBytes}, ${input.mcpBundleSizeBytes ?? null})
      returning "id", "user_id", "title", "kind", "total_size_bytes", "mcp_bundle_size_bytes", "created_at"
    `;
    const created = docRows[0];
    if (!created) {
      throw new Error("Failed to insert document row.");
    }

    const fileRows = input.files.map((file, position) => ({
      document_id: documentId,
      relative_path: file.relativePath,
      content_type: formatContentTypeHeader(mimeTypeForPath(file.relativePath)),
      bytes: Buffer.from(file.bytes),
      position,
    }));
    await transaction`
      insert into "document_files" ${transaction(
        fileRows,
        "document_id",
        "relative_path",
        "content_type",
        "bytes",
        "position"
      )}
    `;

    return toDocumentSummary(created);
  });
}

export async function deleteDocument(
  sql: Sql,
  userId: string,
  documentId: string
): Promise<boolean> {
  const deleted = await sql<{ id: string }[]>`
    delete from "documents"
    where "id" = ${documentId} and "user_id" = ${userId}
    returning "id"
  `;
  return deleted.length > 0;
}
