import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ApiError } from "./errors";

const ALLOWED = new Map<string, string>([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["application/pdf", "pdf"]
]);

function mediaRoot(): string {
  return process.env.MEDIA_ROOT || path.join(process.cwd(), "storage", "media");
}

function maxBytes(): number {
  const configured = Number(process.env.MEDIA_MAX_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : 10 * 1024 * 1024;
}

export type StoredMedia = {
  storageKey: string;
  mimeType: string;
  size: number;
  filename: string;
};

export async function saveUpload(file: File): Promise<StoredMedia> {
  const extension = ALLOWED.get(file.type);
  if (!extension) {
    throw new ApiError(400, "Only JPEG, PNG, WebP images and PDF documents are accepted.");
  }
  if (file.size > maxBytes()) {
    throw new ApiError(413, "The file is larger than the allowed size.");
  }
  if (file.size === 0) {
    throw new ApiError(400, "The file is empty.");
  }
  const key = `${randomUUID()}.${extension}`;
  const root = mediaRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const bytes = Buffer.from(await file.arrayBuffer());
  await writeFile(path.join(root, key), bytes, { mode: 0o600 });
  return {
    storageKey: key,
    mimeType: file.type,
    size: file.size,
    filename: path.basename(file.name || `upload.${extension}`).slice(0, 120)
  };
}

export async function deleteStored(key: string): Promise<void> {
  await rm(path.join(mediaRoot(), key), { force: true });
}

export async function readStored(key: string): Promise<Buffer> {
  if (!/^[a-f0-9-]+\.(jpg|png|webp|pdf)$/i.test(key)) {
    throw new ApiError(400, "Invalid media key.");
  }
  const full = path.join(mediaRoot(), key);
  if (!full.startsWith(mediaRoot() + path.sep)) {
    throw new ApiError(400, "Invalid media path.");
  }
  try {
    return await readFile(full);
  } catch {
    throw new ApiError(404, "Media not found.");
  }
}
