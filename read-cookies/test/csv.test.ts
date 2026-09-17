import test from "node:test";
import assert from "node:assert/strict";
import { parseCsv, toCsv, csvEscape, CsvError } from "../src/csv.ts";

test("csv parse: basic rows, CRLF and LF, trailing newline optional", () => {
  assert.deepEqual(parseCsv("a,b,c\nd,e,f"), [["a", "b", "c"], ["d", "e", "f"]]);
  assert.deepEqual(parseCsv("a,b\r\nc,d\r\n"), [["a", "b"], ["c", "d"]]);
  assert.deepEqual(parseCsv(""), []);
  assert.deepEqual(parseCsv("\r\n\r\n"), []);
});

test("csv parse: quoted fields with commas, doubled quotes and embedded newlines", () => {
  const rows = parseCsv('x,"has,comma","has ""quote""","line\nbreak"') as string[][];
  assert.deepEqual(rows, [["x", "has,comma", 'has "quote"', "line\nbreak"]]);
});

test("csv parse: BOM stripped, blank lines tolerated between records", () => {
  const text = "\uFEFFa,b\n\nc,d\n";
  assert.deepEqual(parseCsv(text), [["a", "b"], ["c", "d"]]);
});

test("csv parse: headers mode yields objects, duplicate names get suffixes", () => {
  const rows = parseCsv("host,status,host\na.com,200,b.com\n", { headers: true }) as Record<string, string>[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.host, "a.com");
  assert.equal(rows[0]?.status, "200");
  assert.equal(rows[0]?.host_2, "b.com");
});

test("csv parse: ragged rows throw with the data-row number", () => {
  assert.throws(() => parseCsv("h1,h2\nonly-one\n", { headers: true }), (err: unknown) => {
    return err instanceof CsvError && err.line === 2 && /expected 2 fields, got 1/.test(err.message);
  });
  // extra fields are ragged too — silent column drift is rejected, not padded
  assert.throws(() => parseCsv("h1\nv1,v2\n", { headers: true }), CsvError);
});

test("csv parse: unterminated quote reports the error", () => {
  assert.throws(() => parseCsv('a,"never closed'), CsvError);
});

test("csv parse: custom separator, rejected when ambiguous", () => {
  assert.deepEqual(parseCsv("a;b\nc;d", { separator: ";" }), [["a", "b"], ["c", "d"]]);
  assert.throws(() => parseCsv("a\"b", { separator: '"' }), CsvError);
  assert.throws(() => parseCsv("a\nb", { separator: "\n" }), CsvError);
  assert.throws(() => parseCsv("ab", { separator: "ab" }), CsvError);
});

test("csv write: quotes only when needed, doubles embedded quotes, CRLF endings", () => {
  assert.equal(toCsv([["plain", "with,comma", 'with"quote', "with\nnewline", ""]]),
    'plain,"with,comma","with""quote","with\nnewline",\r\n');
  assert.equal(toCsv([]), "\r\n");
});

test("csv write: custom separator escapes separator but not commas", () => {
  // comma is not the active separator here, so no quoting is needed
  assert.equal(toCsv([["a,b"]], { separator: ";" }), "a,b\r\n");
  // but the active separator itself, a quote, CR or LF always quotes
  assert.equal(toCsv([["a;b"]], { separator: ";" }), '"a;b"\r\n');
  assert.equal(toCsv([["a,b;c"]], { separator: ";" }), '"a,b;c"\r\n');
  assert.throws(() => toCsv([["x"]], { separator: '"' }));
});

test("csv escape: round-trips through the parser", () => {
  const nasty = ['plain', "comma,inside", 'quote"inside', "newline\ninside", 'all three,",\n"', "", "unicode ✓ 中文"];
  const single = csvEscape(nasty[3] ?? "");
  assert.equal(single, '"newline\ninside"');
  const csv = toCsv([nasty]);
  const parsed = parseCsv(csv) as string[][];
  assert.deepEqual(parsed, [nasty]);
});

test("csv parse: field-level escapes keep empty vs quoted-empty equal (RFC 4180)", () => {
  // "a","" and a, are both [a, ""] — quoted empty is still an empty field
  assert.deepEqual(parseCsv('a,""\nb,'), [["a", ""], ["b", ""]]);
});
