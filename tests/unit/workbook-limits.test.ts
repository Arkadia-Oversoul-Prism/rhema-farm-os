import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { ApiError } from "../../src/lib/errors";
import { assertWorkbookZipLimits } from "../../src/lib/ai/zip";

async function workbookBuffer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Sheet1");
  sheet.addRow(["name"]);
  sheet.addRow(["value"]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("valid workbooks pass the ZIP preflight", async () => {
  const buffer = await workbookBuffer();
  assert.doesNotThrow(() => assertWorkbookZipLimits(buffer));
});

test("declared decompression bombs are rejected before inflation", async () => {
  const buffer = await workbookBuffer();
  const central = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(central >= 0, "central directory must exist");
  const bomb = Buffer.from(buffer);
  bomb.writeUInt32LE(0x7fffffff, central + 24);
  assert.throws(
    () => assertWorkbookZipLimits(bomb),
    (error: unknown) => error instanceof ApiError && error.status === 413
  );
});

test("non-ZIP input is rejected", () => {
  assert.throws(
    () => assertWorkbookZipLimits(Buffer.from("not a zip")),
    (error: unknown) => error instanceof ApiError && error.status === 400
  );
});
