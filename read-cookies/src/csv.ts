/**
 * RFC 4180 CSV reader/writer — dependency-free and strict where it matters.
 *
 * Used by audit query --export (write side) and by tooling that re-reads
 * exported incident files (parse side). Deliberately conservative:
 *   - parser accepts CRLF and LF, quoted fields with embedded commas,
 *     quotes and newlines, and BOM-prefixed files;
 *   - parser rejects (as an error) rows whose field count differs from the
 *     header — silent column drift is how spreadsheets corrupt exports;
 *   - writer quotes any field containing comma, quote, CR or LF and doubles
 *     embedded quotes.
 */

export interface ParseOptions {
  /** field separator (default ","); must be a single ASCII char */
  separator?: string;
  /** treat the first row as a header and yield objects (default false) */
  headers?: boolean;
}

export class CsvError extends Error {
  readonly line: number;
  constructor(message: string, line: number) {
    super(`csv: line ${line}: ${message}`);
    this.name = "CsvError";
    this.line = line;
  }
}

interface Char {
  ch: string;
  /** 1-based line number, for error messages */
  line: number;
}

/**
 * Character-stream with 1-based line tracking. Only the characters the parser
 * actually consumes are pulled, so line numbers stay exact even across
 * quoted newlines.
 */
class Scanner {
  private pos = 0;
  /** 1-based line of the next char (parse errors report it) */
  line = 1;
  private readonly src: string;
  constructor(src: string) {
    this.src = src;
  }

  peek(): Char | null {
    if (this.pos >= this.src.length) return null;
    return { ch: this.src[this.pos] as string, line: this.line };
  }

  next(): Char | null {
    const c = this.peek();
    if (c === null) return null;
    this.pos += 1;
    if (c.ch === "\n") this.line += 1;
    return c;
  }

  /** Consume "\r\n" or "\n"; returns true when a record separator was eaten. */
  readRecordSeparator(): boolean {
    const c = this.peek();
    if (c === null) return false;
    if (c.ch === "\r") {
      this.next();
      const n = this.peek();
      if (n !== null && n.ch === "\n") this.next();
      return true;
    }
    if (c.ch === "\n") {
      this.next();
      return true;
    }
    return false;
  }

  /**
   * Skip blank lines (CRLF-only lines) between records. Forward-only: the
   * previous record's terminator was already consumed, so any separator seen
   * here starts a blank line and must be eaten, never rewound (rewinding
   * would corrupt both position and line accounting).
   */
  skipBlankLines(): void {
    for (;;) {
      const c = this.peek();
      if (c === null) return;
      if (c.ch === "\r" || c.ch === "\n") {
        this.readRecordSeparator();
        continue;
      }
      return;
    }
  }
}

/**
 * Parse CSV text into rows of fields. With `headers: true`, returns one
 * object per data row (duplicate header names get `_2`, `_3` suffixes).
 * Throws CsvError on ragged rows or a quote that never closes.
 */
export function parseCsv(text: string, options: ParseOptions = {}): Record<string, string>[] | string[][] {
  const sep = options.separator ?? ",";
  if (sep.length !== 1 || /["\r\n]/.test(sep)) throw new CsvError(`invalid separator ${JSON.stringify(sep)}`, 1);
  const scanner = new Scanner(stripBom(text));
  const rows: string[][] = [];

  for (;;) {
    scanner.skipBlankLines();
    const c = scanner.peek();
    if (c === null) break;
    rows.push(parseRecord(scanner, sep));
  }

  if (options.headers !== true) return rows;
  const [head, ...data] = rows;
  if (head === undefined) return [];
  const names = dedupe(head);
  return data.map((row, ordinal) => {
    if (row.length !== head.length) {
      throw new CsvError(`expected ${head.length} fields, got ${row.length}`, ordinal + 2);
    }
    const obj: Record<string, string> = {};
    names.forEach((name, i) => {
      obj[name] = row[i] ?? "";
    });
    return obj;
  });
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function dedupe(header: string[]): string[] {
  const seen = new Map<string, number>();
  return header.map((raw) => {
    const name = raw === "" ? "(unnamed)" : raw;
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return n === 0 ? name : `${name}_${n + 1}`;
  });
}

function parseRecord(scanner: Scanner, sep: string): string[] {
  const fields: string[] = [];
  for (;;) {
    fields.push(parseField(scanner, sep));
    const c = scanner.peek();
    if (c !== null && c.ch === sep) {
      scanner.next();
      continue;
    }
    // record ends at CRLF/LF or EOF
    scanner.readRecordSeparator();
    return fields;
  }
}

function parseField(scanner: Scanner, sep: string): string {
  const c = scanner.peek();
  if (c !== null && c.ch === '"') {
    scanner.next();
    return parseQuotedBody(scanner);
  }
  // unquoted: consume until separator or record end
  let out = "";
  for (;;) {
    const cur = scanner.peek();
    if (cur === null || cur.ch === sep || cur.ch === "\r" || cur.ch === "\n") return out;
    scanner.next();
    out += cur.ch;
  }
}

function parseQuotedBody(scanner: Scanner): string {
  let out = "";
  for (;;) {
    const c = scanner.next();
    if (c === null) throw new CsvError("unterminated quoted field", scanner.line);
    if (c.ch !== '"') {
      out += c.ch;
      continue;
    }
    // "" inside quotes is an escaped quote
    const n = scanner.peek();
    if (n !== null && n.ch === '"') {
      scanner.next();
      out += '"';
      continue;
    }
    return out;
  }
}

/** Serialize rows into RFC 4180 CSV. CRLF line endings, per the RFC. */
export function toCsv(rows: (readonly string[])[], options: { separator?: string } = {}): string {
  const sep = options.separator ?? ",";
  if (sep.length !== 1 || /["\r\n]/.test(sep)) throw new Error(`invalid separator ${JSON.stringify(sep)}`);
  return rows.map((row) => row.map((f) => csvEscape(f ?? "", sep)).join(sep)).join("\r\n") + "\r\n";
}

export function csvEscape(field: string, sep = ","): string {
  const str = field === undefined || field === null ? "" : String(field);
  if (str.includes('"')) return `"${str.replace(/"/g, '""')}"`;
  if (str.includes(sep) || /[\r\n]/.test(str)) return `"${str}"`;
  return str;
}
