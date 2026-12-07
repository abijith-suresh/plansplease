import {
  type CreateDocumentInput,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_MAX_FILES,
  DocumentSizeLimitError,
  DocumentValidationError,
  normalizeDocumentTitle,
  validateRelativePath,
} from "./documents.ts";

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

  const firstPath = validateRelativePath(first.name);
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
    const path = validateRelativePath(file.name);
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
