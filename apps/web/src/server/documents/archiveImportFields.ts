import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import busboy from "busboy";
import { anySignal } from "@weaver/config/abortSignals";
import { isIconAssetPath } from "@weaver/core/appearance/icons";
import {
  parseFolderMetadata,
  type FolderMetadata,
} from "@weaver/core/documents/folderMetadata";
import type { DocumentKind } from "@weaver/core/documents/kinds";
import { decodeUtf8Strict } from "@weaver/core/documents/text";
import {
  MAX_ICON_BYTES,
  validateAppearanceAssets,
  type AppearanceAsset,
} from "@weaver/core/services/appearanceAssets";
import { z } from "zod";
import {
  MAX_IMPORTED_IMAGES,
  MAX_IMPORT_IMAGE_BYTES,
  MAX_MARKDOWN_CHARS,
} from "@weaver/core/documents/limits";
import { MAX_FOLDER_DEPTH, SEGMENT_RE } from "@weaver/core/documents/paths";
import { zUuid } from "@weaver/core/security/uuid";
import type {
  ArchiveImportImage,
  ArchiveImportTarget,
} from "@weaver/core/services/documentImport";
import {
  byteLimitTransform,
  UploadProblem,
} from "~/server/ingestion/multipartUpload";

const MAX_MARKDOWN_BYTES = MAX_MARKDOWN_CHARS * 4;
const MAX_METADATA_BYTES = 1024 ** 2;
const MAX_ICONS = 100;
const FIELD_NAMES = new Set([
  "folderPath",
  "folderNames",
  "folderMetadata",
  "mode",
  "targetDocumentId",
  "expectedHeadCommitSha",
]);

/** Document text, images and multipart framing of one document. */
export const MAX_ARCHIVE_IMPORT_BODY_BYTES =
  MAX_MARKDOWN_BYTES + MAX_IMPORT_IMAGE_BYTES + MAX_METADATA_BYTES;

export type ParsedArchiveImport = {
  folderPath: string[];
  folderNames: Record<string, string>;
  target: ArchiveImportTarget | { mode: "folders" };
  folderMetadata: Record<string, FolderMetadata>;
  iconAssets: AppearanceAsset[];
  kind: DocumentKind;
  fileName: string;
  text: string;
  images: ArchiveImportImage[];
};

const fieldsSchema = z.object({
  folderPath: z.array(z.string().regex(SEGMENT_RE)).max(MAX_FOLDER_DEPTH),
  folderNames: z.record(z.string().max(1_000), z.string().max(200)),
  mode: z.enum(["create", "replace", "folders"]),
  targetDocumentId: zUuid().optional(),
  expectedHeadCommitSha: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
});

function json(form: Map<string, string>, name: string): unknown {
  const value = form.get(name);
  if (typeof value !== "string")
    throw new UploadProblem(400, `${name} is required`);
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new UploadProblem(400, `${name} is not valid JSON`);
  }
}

function decodedText(buffer: Uint8Array): string {
  const text = decodeUtf8Strict(buffer);
  if (text === null) throw new UploadProblem(400, "the file is not UTF-8 text");
  return text;
}

/** Bound the stream before retaining file payloads for the atomic document write. */
export async function parseArchiveImportForm(
  req: Request,
  declaredBytes: number,
  maxImageBytes: number,
): Promise<ParsedArchiveImport> {
  if (!req.body) throw new UploadProblem(400, "multipart body is required");
  if (!/^multipart\/form-data\s*;/i.test(req.headers.get("content-type") ?? ""))
    throw new UploadProblem(400, "invalid multipart content type");
  const maxFiles = 1 + MAX_IMPORTED_IMAGES + MAX_ICONS;
  let parser: ReturnType<typeof busboy>;
  try {
    parser = busboy({
      headers: Object.fromEntries(req.headers),
      defParamCharset: "utf8",
      limits: {
        fields: FIELD_NAMES.size,
        fieldSize: MAX_METADATA_BYTES + 1,
        files: maxFiles,
        parts: maxFiles + FIELD_NAMES.size + 1,
      },
    });
  } catch {
    throw new UploadProblem(400, "invalid multipart content type");
  }
  const source = Readable.fromWeb(
    req.body as unknown as NodeReadableStream<Uint8Array>,
  );
  const form = new Map<string, string>();
  const documents: { kind: DocumentKind; part: ArchiveImportImage }[] = [];
  const images: ArchiveImportImage[] = [];
  const icons: ArchiveImportImage[] = [];
  let imageBytes = 0;
  let failure: UploadProblem | undefined;
  function fail(status: number, message: string) {
    failure ??= new UploadProblem(status, message);
    source.destroy(failure);
  }
  parser.on("field", (name, value, info) => {
    if (
      info.nameTruncated ||
      info.valueTruncated ||
      Buffer.byteLength(value) > MAX_METADATA_BYTES
    )
      return fail(413, "multipart field is too large");
    if (!FIELD_NAMES.has(name) || form.has(name))
      return fail(400, "unexpected or repeated multipart field");
    form.set(name, value);
  });
  parser.on("file", (name, stream, { filename }) => {
    stream.on("error", () => undefined);
    const part: ArchiveImportImage = {
      name: filename,
      bytes: new Uint8Array(),
    };
    const isDocument = name === "markdown" || name === "python";
    if (!filename) fail(400, "file name is required");
    else if (isDocument && !documents.length)
      documents.push({ kind: name, part });
    else if (name === "image") images.push(part);
    else if (name === "icon") icons.push(part);
    else fail(400, "unexpected or repeated document file");
    if (images.length > MAX_IMPORTED_IMAGES || icons.length > MAX_ICONS)
      fail(413, "too many images or icons");
    const limit = isDocument
      ? MAX_MARKDOWN_BYTES
      : name === "icon"
        ? MAX_ICON_BYTES
        : maxImageBytes;
    let size = 0;
    stream.on("data", (chunk: Buffer) => {
      if (failure) return;
      size += chunk.length;
      if (!isDocument) imageBytes += chunk.length;
      if (size > limit || imageBytes > MAX_IMPORT_IMAGE_BYTES)
        return fail(413, "file or combined image size limit exceeded");
      // Avoid retaining one buffer per fragment on a slow, fragmented upload.
      if (size > part.bytes.length) {
        const capacity = Math.min(
          limit,
          Math.max(4096, size, part.bytes.length * 2),
        );
        const next = new Uint8Array(capacity);
        next.set(part.bytes);
        part.bytes = next;
      }
      part.bytes.set(chunk, size - chunk.length);
    });
    stream.on("end", () => {
      part.bytes = part.bytes.subarray(0, size);
    });
  });
  for (const event of ["fieldsLimit", "filesLimit", "partsLimit"])
    parser.on(event, () => fail(413, "too many multipart parts"));
  try {
    await pipeline(
      source,
      byteLimitTransform(
        Math.min(declaredBytes, MAX_ARCHIVE_IMPORT_BODY_BYTES),
      ),
      parser,
      {
        signal: anySignal([req.signal, AbortSignal.timeout(120_000)]),
      },
    );
  } catch (error) {
    if (failure) throw failure;
    if (error instanceof UploadProblem) throw error;
    throw new UploadProblem(400, "malformed or interrupted multipart body");
  }
  if (failure) throw failure;
  const fields = fieldsSchema.safeParse({
    folderPath: json(form, "folderPath"),
    folderNames: json(form, "folderNames"),
    mode: form.get("mode"),
    targetDocumentId: form.get("targetDocumentId") ?? undefined,
    expectedHeadCommitSha: form.get("expectedHeadCommitSha") ?? undefined,
  });
  if (!fields.success) throw new UploadProblem(400, "invalid import fields");
  const {
    folderPath,
    folderNames,
    mode,
    targetDocumentId,
    expectedHeadCommitSha,
  } = fields.data;
  if (
    (mode === "replace") !== (targetDocumentId !== undefined) ||
    (mode === "replace") !== (expectedHeadCommitSha !== undefined)
  )
    throw new UploadProblem(
      400,
      "targetDocumentId belongs to replace and only to replace",
    );
  const folderMetadata: Record<string, FolderMetadata> = {};
  if (form.has("folderMetadata")) {
    const raw = json(form, "folderMetadata");
    if (
      !raw ||
      typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.keys(raw).length > 1000
    )
      throw new UploadProblem(400, "invalid folder metadata");
    for (const [path, value] of Object.entries(raw)) {
      if (
        !path ||
        path.split("/").length > MAX_FOLDER_DEPTH ||
        path.split("/").some((segment) => !SEGMENT_RE.test(segment)) ||
        path.split("/")[0] === "tables"
      )
        throw new UploadProblem(400, "invalid folder metadata path");
      const parsed = parseFolderMetadata(JSON.stringify(value));
      if (!parsed) throw new UploadProblem(400, "invalid folder metadata");
      folderMetadata[path] = parsed;
    }
  }
  const document = documents[0];
  if (mode !== "folders" && !document)
    throw new UploadProblem(
      400,
      "exactly one markdown or python file is required",
    );
  if (
    mode === "folders" &&
    (document || images.length || !Object.keys(folderMetadata).length)
  )
    throw new UploadProblem(
      400,
      "folder imports require metadata and no document files",
    );
  const iconAssets: AppearanceAsset[] = [];
  for (const part of icons) {
    if (!isIconAssetPath(`.weaver-icons/${part.name}`))
      throw new UploadProblem(400, "invalid icon part");
    const [digest, extension] = part.name.split(".");
    iconAssets.push({
      digest: digest!,
      extension: extension as AppearanceAsset["extension"],
      bytes: part.bytes,
    });
  }
  validateAppearanceAssets(iconAssets);
  return {
    folderPath,
    folderNames,
    folderMetadata,
    iconAssets,
    target:
      mode === "replace"
        ? {
            mode,
            documentId: targetDocumentId!,
            expectedHeadCommitSha: expectedHeadCommitSha!,
          }
        : { mode },
    kind: document?.kind ?? "markdown",
    fileName: document?.part.name ?? "",
    text: document ? decodedText(document.part.bytes) : "",
    images,
  };
}
