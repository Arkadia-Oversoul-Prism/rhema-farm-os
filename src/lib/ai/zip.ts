import { ApiError } from "../errors";
import {
  maxWorkbookEntryUncompressedBytes,
  maxWorkbookUncompressedBytes,
  maxWorkbookZipEntries
} from "./config";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;

export type ZipLimits = {
  maxEntries: number;
  maxUncompressedBytes: number;
  maxEntryUncompressedBytes: number;
};

/**
 * Inspects the ZIP central directory before ExcelJS is allowed to inflate the
 * workbook. This rejects ZIP64, encrypted entries, path traversal, excessive
 * entry counts and decompression bombs without trusting file-size alone.
 */
export function assertWorkbookZipLimits(
  buffer: Buffer,
  limits: ZipLimits = {
    maxEntries: maxWorkbookZipEntries(),
    maxUncompressedBytes: maxWorkbookUncompressedBytes(),
    maxEntryUncompressedBytes: maxWorkbookEntryUncompressedBytes()
  }
): void {
  if (buffer.length < 22) throw new ApiError(400, "The file is not a readable .xlsx workbook.");

  let eocd = -1;
  const start = Math.max(0, buffer.length - 65_557);
  for (let offset = buffer.length - 22; offset >= start; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new ApiError(400, "The file is not a readable .xlsx workbook.");

  const disk = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const entriesTotal = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  if (disk !== 0 || centralDisk !== 0 || entriesOnDisk !== entriesTotal) {
    throw new ApiError(400, "Multi-disk workbooks are not accepted.");
  }
  if (
    entriesTotal === 0xffff ||
    entriesOnDisk === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    throw new ApiError(413, "ZIP64 workbooks are larger than the accepted workbook format.");
  }
  if (entriesTotal === 0) throw new ApiError(400, "The workbook archive is empty.");
  if (entriesTotal > limits.maxEntries) {
    throw new ApiError(413, `The workbook has more than ${limits.maxEntries} archive entries.`);
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new ApiError(400, "The workbook archive directory is truncated.");
  }

  let offset = centralOffset;
  let totalUncompressed = 0;
  for (let index = 0; index < entriesTotal; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new ApiError(400, "The workbook archive directory is malformed.");
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const diskStart = buffer.readUInt16LE(offset + 34);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const next = offset + 46 + nameLength + extraLength + commentLength;

    if (next > buffer.length) throw new ApiError(400, "The workbook archive directory is truncated.");
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new ApiError(413, "ZIP64 workbooks are larger than the accepted workbook format.");
    }
    if (diskStart !== 0) throw new ApiError(400, "Multi-disk workbooks are not accepted.");
    if (flags & 0x1) throw new ApiError(400, "Encrypted workbook entries are not accepted.");
    if (method !== 0 && method !== 8) {
      throw new ApiError(400, "The workbook uses an unsupported compression method.");
    }
    if (compressedSize > buffer.length || localHeaderOffset + 30 > buffer.length) {
      throw new ApiError(400, "The workbook archive entry is malformed.");
    }
    if (uncompressedSize > limits.maxEntryUncompressedBytes) {
      throw new ApiError(413, "A workbook archive entry exceeds the uncompressed-size limit.");
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > limits.maxUncompressedBytes) {
      throw new ApiError(413, "The workbook expands beyond the allowed uncompressed-size limit.");
    }

    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").some((part) => part === "..")) {
      throw new ApiError(400, "The workbook archive contains an unsafe path.");
    }
    offset = next;
  }
}
