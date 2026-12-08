import { V1_MAX_BUNDLE_MANIFEST_BYTES } from "@plansplease/core";
import { BUNDLE_HEADER_BYTES } from "@plansplease/core/bundle-format";
import {
  cloudBundleContentType,
  packCloudBundle,
  parseCloudBundle,
} from "@plansplease/core/cloud-bundle";
import { cloudDocumentTitleMinLength } from "@plansplease/core/cloud-policy";
import type { Sql } from "postgres";
import {
  ACCOUNT_QUOTA_BYTES,
  type CreateDocumentInput,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MAX_FILES,
  DOCUMENT_MAX_TITLE_LENGTH,
  DocumentQuotaExceededError,
  DocumentSizeLimitError,
  DocumentValidationError,
  getOwnerUsedBytes,
  normalizeDocumentTitle,
  validateRelativePath,
} from "./documents.ts";

const BROWSER_MAX_PATH_BYTES = 512;
const CLI_MULTIPART_OVERHEAD_BYTES = 64 * 1024;

export async function checkUploadQuota(sql: Sql, userId: string, bytes: number) {
  if ((await getOwnerUsedBytes(sql, userId)) + bytes > ACCOUNT_QUOTA_BYTES) {
    throw new DocumentQuotaExceededError();
  }
}

export function prepareMcpHtmlUpload(
  userId: string,
  title: string,
  html: string
): CreateDocumentInput {
  return {
    userId,
    title,
    kind: "file",
    files: [{ relativePath: "index.html", bytes: new TextEncoder().encode(html) }],
  };
}

export function prepareMcpBundleUpload(
  userId: string,
  title: string,
  files: readonly { path: string; content: string }[]
): CreateDocumentInput {
  // Keep the MCP bundle format's manifest, path and text checks while storing individual files.
  let bundle: ReturnType<typeof parseCloudBundle>;
  try {
    bundle = parseCloudBundle(packCloudBundle(files));
  } catch (error) {
    throw new DocumentValidationError(error instanceof Error ? error.message : "Invalid bundle.");
  }
  return {
    ...prepareBundleUpload(userId, title, bundle),
    mcpBundleSizeBytes: bundle.bytes.length,
  };
}

function prepareBundleUpload(
  userId: string,
  title: string,
  { manifest, bytes }: ReturnType<typeof parseCloudBundle>
): CreateDocumentInput {
  return {
    userId,
    title,
    kind: "folder",
    files: manifest.entries.map(({ path, offset, size }) => {
      const start = manifest.dataOffset + offset;
      return { relativePath: path, bytes: bytes.subarray(start, start + size) };
    }),
  };
}

export async function readUploadForm(request: Request, length: number): Promise<FormData> {
  const contentType = request.headers.get("content-type");
  if (!contentType || !/^multipart\/form-data\s*;/i.test(contentType)) {
    throw new DocumentValidationError("Use the document upload form to choose files.");
  }

  // Bound the stream even if a Fetch adapter does not enforce Content-Length.
  const body = new Uint8Array(length);
  let offset = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      if (offset + chunk.byteLength > length) {
        throw new DocumentSizeLimitError("Upload exceeds its declared Content-Length.");
      }
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }
  if (offset !== length) {
    throw new DocumentValidationError("Upload does not match its declared Content-Length.");
  }

  try {
    return await new Response(body, { headers: { "content-type": contentType } }).formData();
  } catch {
    throw new DocumentValidationError("The multipart upload could not be read.");
  }
}

export async function prepareDocumentUpload(
  userId: string,
  form: FormData
): Promise<CreateDocumentInput> {
  const uploads = form.getAll("files");
  const first = uploads[0];
  if (!(first instanceof File) || first.name === "") {
    throw new DocumentValidationError("Choose an HTML file or folder to upload.");
  }
  if (uploads.length > DOCUMENT_MAX_FILES) {
    throw new DocumentValidationError(`Folders may contain at most ${DOCUMENT_MAX_FILES} files.`);
  }

  const firstPath = validateRelativePath(first.name, BROWSER_MAX_PATH_BYTES);
  const slash = firstPath.indexOf("/");
  const kind = slash === -1 ? "file" : "folder";
  const folderPrefix = firstPath.slice(0, slash + 1);
  if (kind === "file" && (uploads.length !== 1 || !/\.html$/i.test(firstPath))) {
    throw new DocumentValidationError("Choose a single .html file.");
  }

  const selected: { file: File; relativePath: string }[] = [];
  let totalSize = 0;
  for (const file of uploads) {
    if (!(file instanceof File) || !file.name.startsWith(folderPrefix)) {
      throw new DocumentValidationError("Choose files from one folder.");
    }
    const path = validateRelativePath(file.name, BROWSER_MAX_PATH_BYTES);
    const relativePath = kind === "file" ? "index.html" : path.slice(folderPrefix.length);
    totalSize += file.size;
    if (totalSize > DOCUMENT_MAX_BYTES) {
      throw new DocumentSizeLimitError();
    }
    selected.push({ file, relativePath });
  }

  const title = form.get("title");
  return {
    userId,
    title: normalizeDocumentTitle(
      typeof title === "string" ? title : "",
      folderPrefix.slice(0, -1) || firstPath
    ),
    kind,
    files: await Promise.all(
      selected.map(async ({ file, relativePath }) => ({
        relativePath,
        bytes: new Uint8Array(await file.arrayBuffer()),
      }))
    ),
  };
}

export async function readCliUpload(
  sql: Sql,
  userId: string,
  request: Request,
  length: number
): Promise<CreateDocumentInput> {
  if (length > DOCUMENT_MAX_BYTES + CLI_MULTIPART_OVERHEAD_BYTES) {
    throw new DocumentSizeLimitError("The upload request exceeds the 8 MiB limit");
  }

  // The CLI sends an envelope and, for folders, a bundle manifest. Preflight with
  // the minimum file bytes and let createDocument check the exact size under lock.
  await checkUploadQuota(
    sql,
    userId,
    Math.max(
      1,
      length - CLI_MULTIPART_OVERHEAD_BYTES - BUNDLE_HEADER_BYTES - V1_MAX_BUNDLE_MANIFEST_BYTES
    )
  );

  const form = await readUploadForm(request, length).catch((error: unknown) => {
    if (error instanceof DocumentSizeLimitError) throw error;
    throw new DocumentValidationError("The upload form could not be read");
  });
  const files = form.getAll("file");
  const file = files[0];
  const titleField = form.get("title");
  const title = typeof titleField === "string" ? titleField.trim() : "";
  const isBundle =
    file instanceof File &&
    file.type === cloudBundleContentType &&
    file.name.toLowerCase().endsWith(".plansplease");

  if (
    files.length !== 1 ||
    !(file instanceof File) ||
    (!isBundle && (file.type !== "text/html" || !/\.html$/i.test(file.name))) ||
    file.size > DOCUMENT_MAX_BYTES ||
    title.length < cloudDocumentTitleMinLength ||
    title.length > DOCUMENT_MAX_TITLE_LENGTH
  ) {
    throw new DocumentValidationError(
      "Upload one HTML file or artifact bundle up to 8 MiB with a title of 1 to 200 characters"
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isBundle)
    return { userId, title, kind: "file", files: [{ relativePath: "index.html", bytes }] };

  let bundle: ReturnType<typeof parseCloudBundle>;
  try {
    bundle = parseCloudBundle(bytes);
  } catch {
    throw new DocumentValidationError("Invalid HTML/CSS/JS bundle");
  }

  return prepareBundleUpload(userId, title, bundle);
}
