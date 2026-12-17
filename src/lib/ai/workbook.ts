import { ApiError } from "../errors";
import { maxImportColumns, maxImportRows } from "./config";
import { assertWorkbookZipLimits } from "./zip";
import type { ImportField, ImportSpec } from "./import-specs";

export type SheetRow = { rowNumber: number; raw: Record<string, unknown> };

export type SheetData = {
  name: string;
  headers: string[];
  rows: SheetRow[];
  truncated: boolean;
};

export type WorkbookInspection = {
  sheets: Array<{
    name: string;
    headers: string[];
    rowCount: number;
    sampleRows: SheetRow[];
    hidden: boolean;
  }>;
};

const FORBIDDEN_HEADERS = new Set(["__proto__", "constructor", "prototype"]);

type CellLike = { value?: unknown } | null | undefined;
type RowLike = { getCell: (index: number) => CellLike; cellCount?: number } | null | undefined;
type SheetLike = {
  name: string;
  state?: string;
  actualRowCount?: number;
  rowCount: number;
  columnCount?: number;
  getRow: (index: number) => RowLike;
};

function cellValue(cell: CellLike): unknown {
  const value = cell?.value;
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("error" in record) return undefined;
    if ("result" in record) return record.result ?? undefined;
    if ("richText" in record && Array.isArray(record.richText)) {
      return record.richText
        .map((part) => (part && typeof part === "object" ? String((part as { text?: unknown }).text ?? "") : ""))
        .join("");
    }
    if ("text" in record) return record.text;
    return undefined;
  }
  return value;
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

async function loadWorkbook(buffer: Buffer) {
  assertWorkbookZipLimits(buffer);
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as never);
  } catch {
    throw new ApiError(400, "The file is not a readable .xlsx workbook.");
  }
  if (!workbook.worksheets || workbook.worksheets.length === 0) {
    throw new ApiError(400, "The workbook has no worksheets.");
  }
  return workbook;
}

function headerNames(sheet: SheetLike): string[] {
  const row = sheet.getRow(1);
  const count = Math.max(sheet.columnCount ?? 0, row?.cellCount ?? 0);
  if (count > maxImportColumns()) {
    throw new ApiError(413, `The sheet has more than ${maxImportColumns()} columns.`);
  }
  const headers: string[] = [];
  const seen = new Set<string>();
  for (let column = 1; column <= count; column += 1) {
    const value = cellValue(row?.getCell(column));
    const header = value === undefined || value === null ? "" : String(value).trim();
    if (!header) {
      headers.push("");
      continue;
    }
    if (FORBIDDEN_HEADERS.has(header.toLowerCase())) {
      throw new ApiError(400, `The column heading "${header}" is not allowed.`);
    }
    const key = header.toLowerCase();
    if (seen.has(key)) throw new ApiError(400, `The workbook repeats the column heading "${header}".`);
    seen.add(key);
    headers.push(header);
  }
  return headers;
}

function readSheet(sheet: SheetLike, limit: number): SheetData {
  const headers = headerNames(sheet);
  if (headers.every((header) => header === "")) {
    throw new ApiError(400, `Sheet "${sheet.name}" has no column headings in row 1.`);
  }
  const rows: SheetRow[] = [];
  let truncated = false;
  const lastRow = sheet.actualRowCount ?? sheet.rowCount;
  const maxRows = maxImportRows() + 1;
  if (lastRow > maxRows) {
    throw new ApiError(413, `The sheet has more than ${maxImportRows()} data rows. Split the file into smaller imports.`);
  }
  for (let rowNumber = 2; rowNumber <= lastRow; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    const raw: Record<string, unknown> = Object.create(null);
    let hasValue = false;
    headers.forEach((header, index) => {
      if (!header) return;
      const value = cellValue(row?.getCell(index + 1));
      if (isEmpty(value)) return;
      raw[header] = value;
      hasValue = true;
    });
    if (!hasValue) continue;
    if (rows.length >= limit) {
      truncated = true;
      break;
    }
    rows.push({ rowNumber, raw });
  }
  return { name: sheet.name, headers, rows, truncated };
}

export async function inspectWorkbook(buffer: Buffer): Promise<WorkbookInspection> {
  const workbook = await loadWorkbook(buffer);
  return {
    sheets: workbook.worksheets.map((sheet) => {
      const data = readSheet(sheet as unknown as SheetLike, 5);
      return {
        name: data.name,
        headers: data.headers.filter(Boolean),
        rowCount: (sheet as unknown as SheetLike).actualRowCount ?? sheet.rowCount - 1,
        sampleRows: data.rows,
        hidden: (sheet as unknown as { state?: string }).state === "hidden" || (sheet as unknown as { state?: string }).state === "veryHidden"
      };
    })
  };
}

export async function readSheetRows(buffer: Buffer, sheetName: string): Promise<SheetData> {
  const workbook = await loadWorkbook(buffer);
  const sheet = workbook.getWorksheet(sheetName);
  if (!sheet) throw new ApiError(400, `Sheet "${sheetName}" was not found in the workbook.`);
  const data = readSheet(sheet as unknown as SheetLike, maxImportRows());
  if (data.truncated) {
    throw new ApiError(413, `The sheet has more than ${maxImportRows()} data rows. Split the file into smaller imports.`);
  }
  return data;
}

export type MappingResult = {
  indexByField: Map<string, number>;
  headers: string[];
};

export function resolveMapping(spec: ImportSpec, headers: string[], mapping: unknown): MappingResult {
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    throw new ApiError(400, "A column mapping object is required.");
  }
  const map = mapping as Record<string, unknown>;
  const headerIndex = new Map<string, number>();
  headers.forEach((header, index) => {
    if (header) headerIndex.set(header.toLowerCase(), index);
  });
  const known = new Set(spec.fields.map((field) => field.field));
  const usedHeaders = new Set<string>();
  const indexByField = new Map<string, number>();

  for (const [field, source] of Object.entries(map)) {
    if (!known.has(field)) throw new ApiError(400, `The mapping targets an unknown field "${field}".`);
    if (typeof source !== "string" || !source.trim()) {
      throw new ApiError(400, `The mapping for "${field}" must name a column heading.`);
    }
    const index = headerIndex.get(source.trim().toLowerCase());
    if (index === undefined) throw new ApiError(400, `The column "${source}" was not found in the sheet.`);
    if (usedHeaders.has(source.trim().toLowerCase())) {
      throw new ApiError(400, `The column "${source}" is mapped to more than one field.`);
    }
    usedHeaders.add(source.trim().toLowerCase());
    indexByField.set(field, index);
  }

  const missing = spec.fields.filter((field) => field.required && !indexByField.has(field.field));
  if (missing.length > 0) {
    throw new ApiError(400, `The mapping must include: ${missing.map((field) => field.field).join(", ")}.`);
  }
  return { indexByField, headers };
}

function normalizeValue(field: ImportField, value: unknown): unknown {
  if (isEmpty(value)) return undefined;
  switch (field.type) {
    case "string": {
      const text = String(value).trim();
      if (!text) return undefined;
      if (field.max && text.length > field.max) throw new Error(`${field.field} is longer than ${field.max} characters.`);
      return text;
    }
    case "number": {
      const text = typeof value === "string" ? value.trim() : value;
      const number =
        typeof text === "number"
          ? text
          : /^-?[\d,]+(\.\d+)?$/.test(String(text))
            ? Number(String(text).replace(/,/g, ""))
            : Number.NaN;
      if (!Number.isFinite(number)) throw new Error(`${field.field} must be a number.`);
      return number;
    }
    case "int": {
      const number = normalizeValue({ ...field, type: "number" }, value);
      if (!Number.isInteger(number)) throw new Error(`${field.field} must be a whole number.`);
      return number;
    }
    case "boolean": {
      if (typeof value === "boolean") return value;
      const text = String(value).trim().toLowerCase();
      if (["true", "yes", "y", "1"].includes(text)) return true;
      if (["false", "no", "n", "0"].includes(text)) return false;
      throw new Error(`${field.field} must be true or false.`);
    }
    case "date": {
      if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) throw new Error(`${field.field} is not a valid date.`);
        return value.toISOString();
      }
      const text = String(value).trim();
      if (/^\d+(\.\d+)?$/.test(text)) {
        throw new Error(`${field.field} must be a date-formatted cell, not a serial number.`);
      }
      const date = new Date(text);
      if (Number.isNaN(date.getTime())) throw new Error(`${field.field} must be a valid date.`);
      return date.toISOString();
    }
    case "enum": {
      const text = String(value).trim().toUpperCase().replace(/\s+/g, "_");
      if (!field.values?.includes(text)) {
        throw new Error(`${field.field} must be one of ${field.values?.join(", ")}.`);
      }
      return text;
    }
    default:
      throw new Error(`${field.field} has an unsupported type.`);
  }
}

export type NormalizedRow = {
  rowNumber: number;
  raw: Record<string, unknown>;
  values: Record<string, unknown>;
  errors: string[];
};

export function normalizeRow(
  spec: ImportSpec,
  headers: string[],
  row: SheetRow,
  mapping: MappingResult
): NormalizedRow {
  const values: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const field of spec.fields) {
    const index = mapping.indexByField.get(field.field);
    if (index === undefined) {
      if (field.required) errors.push(`${field.field} is required but was not mapped.`);
      continue;
    }
    const header = headers[index];
    try {
      const normalized = normalizeValue(field, row.raw[header]);
      if (normalized === undefined) {
        if (field.required) errors.push(`${field.field} is required.`);
        continue;
      }
      values[field.field] = normalized;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : `${field.field} is invalid.`);
    }
  }
  return { rowNumber: row.rowNumber, raw: { ...row.raw }, values, errors };
}
