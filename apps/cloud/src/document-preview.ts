import { createHmac, timingSafeEqual } from "node:crypto";
import type { Sql } from "postgres";
import type { CloudAuth } from "./auth.ts";
import { getDocument, getDocumentFileForPreview } from "./documents.ts";

const PREVIEW_HEADERS = {
  "content-security-policy": "sandbox allow-scripts; frame-ancestors 'none'",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-type": "text/plain; charset=utf-8",
};

const DOCUMENT_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const DOCUMENT_ROOT = new RegExp(`^(?:/d/(${DOCUMENT_ID})/|/api/documents/(${DOCUMENT_ID}))$`);
const PREVIEW_PATH = /^\/p\/([A-Za-z0-9_-]{1,130})\/(.*)$/;
const TOKEN_PAYLOAD = new RegExp(`^(${DOCUMENT_ID}\\.[1-9][0-9]{0,15})\\.([A-Za-z0-9_-]{43})$`);
const DOT_SEGMENT = /\/(?:\.|%2e){1,2}(?=\/|$)/i;
const PREVIEW_TTL_SECONDS = 60 * 60;

export function derivePreviewSigningKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("plansplease-preview").digest();
}

function nowUnix(): number {
  return Math.floor(Date.now() / 1000);
}

function sign(key: Buffer, claims: string): string {
  return createHmac("sha256", key).update(claims).digest("base64url");
}

function createToken(key: Buffer, id: string): string {
  const claims = `${id}.${nowUnix() + PREVIEW_TTL_SECONDS}`;
  return Buffer.from(`${claims}.${sign(key, claims)}`).toString("base64url");
}

function verifyToken(key: Buffer, token: string): string | null {
  const bytes = Buffer.from(token, "base64url");
  if (bytes.toString("base64url") !== token) return null;

  const [, claims, signature] = TOKEN_PAYLOAD.exec(bytes.toString("utf8")) ?? [];
  if (!claims || !signature) return null;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(key, claims)))) return null;

  const [id, expiry] = claims.split(".");
  const expiresAt = Number(expiry);
  return id && Number.isSafeInteger(expiresAt) && expiresAt > nowUnix() ? id : null;
}

function rawPath(target: string): string {
  return target.replace(/^https?:\/\/[^/]+/, "").split(/[?#]/, 1)[0] ?? "";
}

export function hasPreviewTraversal(target: string): boolean {
  const path = rawPath(target);
  return (path.startsWith("/d/") || path.startsWith("/p/")) && DOT_SEGMENT.test(path);
}

export function previewNotFound(): Response {
  return new Response("Not found", { status: 404, headers: PREVIEW_HEADERS });
}

export async function openDocumentPreview(
  sql: Sql,
  auth: CloudAuth,
  key: Buffer,
  request: Request
): Promise<Response> {
  const [, workspaceId, cliLinkId] = DOCUMENT_ROOT.exec(rawPath(request.url)) ?? [];
  const id = workspaceId ?? cliLinkId;
  if (!id) return previewNotFound();

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || !(await getDocument(sql, session.user.id, id))) return previewNotFound();

  return new Response(null, {
    status: 303,
    headers: { ...PREVIEW_HEADERS, location: `/p/${createToken(key, id)}/` },
  });
}

export async function serveDocumentPreview(
  sql: Sql,
  key: Buffer,
  request: Request
): Promise<Response> {
  // Slice the request target before URL parsing can normalize dot segments.
  const path = rawPath(request.url);
  const [, token, asset] = PREVIEW_PATH.exec(path) ?? [];
  if (!token || hasPreviewTraversal(path)) return previewNotFound();

  const id = verifyToken(key, token);
  if (!id) return previewNotFound();

  let relativePath: string;
  try {
    const segments = (asset || "index.html").split("/").map(decodeURIComponent);
    if (segments.some((segment) => segment.includes("/"))) return previewNotFound();
    relativePath = segments.join("/");
  } catch {
    return previewNotFound();
  }

  const file = await getDocumentFileForPreview(sql, id, relativePath);
  if (!file) return previewNotFound();

  return new Response(file.bytes, {
    headers: { ...PREVIEW_HEADERS, "content-type": file.contentType },
  });
}
