import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCsv, parseCsvRecords, toCsv } from "../../src/lib/csv";

test("CSV parser handles quoted commas, escaped quotes and CRLF", () => {
  const table = parseCsvRecords('\uFEFFname,note\r\n"Ada, A.","said ""hello"""\r\nBob,plain\r\n');
  assert.deepEqual(table.header, ["name", "note"]);
  assert.deepEqual(table.records, [
    { name: "Ada, A.", note: 'said "hello"' },
    { name: "Bob", note: "plain" }
  ]);
});

test("CSV parser preserves newlines inside quoted fields", () => {
  const rows = parseCsv('id,text\r\n1,"line one\nline two"\r\n');
  assert.deepEqual(rows, [
    ["id", "text"],
    ["1", "line one\nline two"]
  ]);
});

test("CSV parser rejects duplicate or empty headers", () => {
  assert.throws(() => parseCsvRecords("a,a\n1,2\n"), /duplicate/);
  assert.throws(() => parseCsvRecords("a,\n1,2\n"), /empty/);
});

test("CSV writer escapes commas, quotes and newlines", () => {
  const text = toCsv([{ a: 'x,y', b: 'say "hi"', c: "line\nbreak" }], ["a", "b", "c"]);
  assert.equal(text, 'a,b,c\n"x,y","say ""hi""","line\nbreak"\n');
});
