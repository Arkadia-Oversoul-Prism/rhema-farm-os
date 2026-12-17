import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ApiError } from "../errors";

function importRoot(): string {
  return process.env.IMPORT_ROOT || path.join(process.cwd(), "storage", "imports");
}

export function importFilePath(storageKey: string): string {
  const root = path.resolve(importRoot());
  const full = path.resolve(root, storageKey);
  if (!full.startsWith(root + path.sep)) throw new ApiError(400, "Invalid import path.");
  return full;
}

export async function saveImportFile(buffer: Buffer, originalFilename: string) {
  const key = `${randomUUID()}.xlsx`;
  const root = importRoot();
  await mkdir(root, { recursive: true, mode: 0o700 });
  await writeFile(importFilePath(key), buffer, { mode: 0o600 });
  return {
    storageKey: key,
    filename: path.basename(originalFilename || "import.xlsx").slice(0, 160)
  };
}

export async function readImportFile(storageKey: string): Promise<Buffer> {
  if (!/^[a-f0-9-]+\.xlsx$/i.test(storageKey)) throw new ApiError(400, "Invalid import key.");
  try {
    return await readFile(importFilePath(storageKey));
  } catch {
    throw new ApiError(404, "The stored workbook could not be found.");
  }
}

export async function deleteImportFile(storageKey: string): Promise<void> {
  if (!/^[a-f0-9-]+\.xlsx$/i.test(storageKey)) return;
  await rm(importFilePath(storageKey), { force: true });
}
