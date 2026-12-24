export type CsvTable = { header: string[]; records: Array<Record<string, string>> };

/** Parses RFC 4180-style CSV, including quoted commas, escaped quotes and CRLF. */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((candidate) => !(candidate.length === 1 && candidate[0] === ""));
}

export function parseCsvRecords(text: string): CsvTable {
  const [rawHeader, ...rawRows] = parseCsv(text);
  const header = (rawHeader ?? []).map((value) => value.trim());
  if (header.some((value) => !value)) throw new Error("CSV header contains an empty column name.");
  if (new Set(header).size !== header.length) throw new Error("CSV header contains duplicate column names.");
  return {
    header,
    records: rawRows.map((values) =>
      Object.fromEntries(header.map((name, index) => [name, values[index] ?? ""]))
    )
  };
}

function escape(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(rows: Array<Record<string, unknown>>, columns: string[]): string {
  const lines = [columns.join(",")];
  for (const row of rows) lines.push(columns.map((column) => escape(row[column])).join(","));
  return `${lines.join("\n")}\n`;
}
