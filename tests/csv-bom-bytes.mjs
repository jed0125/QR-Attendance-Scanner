// tests/csv-bom-bytes.mjs
// Byte-level check of the CSV export path.
//
// tests/csv-tests.html asserts:
//   capturedBlob.text().then((text) => assert(text.startsWith("﻿"), "downloaded blob starts with UTF-8 BOM"))
//
// Blob.text() decodes UTF-8 and STRIPS a leading BOM (the encoding spec's
// "decode" removes BOM). So even a blob that genuinely starts with the bytes
// EF BB BF yields text WITHOUT ﻿, and the assertion fails regardless of
// the code. This script proves where the fault is by looking at the raw bytes.
//
// Run: node tests/csv-bom-bytes.mjs

import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";

let pass = 0, fail = 0;
function check(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

// Load js/csv.js by stripping its ESM export keywords (it has no other imports).
const src = readFileSync(new URL("../js/csv.js", import.meta.url), "utf8");
const body = src.replace(/^export /gm, "");
const factory = new Function(`${body}
  return { toCsv, downloadCsv, escapeCell };`);
const { toCsv } = factory();

const rows = [
  ["Student", "Rate"],
  ["Alice", "92%"]
];
const csv = toCsv(rows);

// 1. What the HTML test asserts against: Blob.text() — Node's Blob implements
//    the same spec behaviour as the browser (UTF-8 decode with BOM removal).
const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
const text = await blob.text();
console.log(`blob.text() first 12 chars: ${JSON.stringify(text.slice(0, 12))}`);
console.log(`text.startsWith("\\uFEFF") = ${text.startsWith("﻿")}`);
check(!text.startsWith("﻿"), "Blob.text() strips the BOM (explains the test failure)");

// 2. The raw bytes.
const buf = Buffer.from(await blob.arrayBuffer());
console.log(`first 3 bytes (hex): ${Array.from(buf.subarray(0, 3)).map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}`);
console.log(`first 8 bytes (hex): ${Array.from(buf.subarray(0, 8)).map(b => b.toString(16).toUpperCase().padStart(2, "0")).join(" ")}`);
check(buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF, "blob bytes start with EF BB BF (UTF-8 BOM present in the file)");

// 3. String-level check of toCsv output.
check(csv.charCodeAt(0) === 0xFEFF, "toCsv() string starts with U+FEFF code point");
check(
  Array.from(csv.slice(0, 3)).map(c => c.codePointAt(0).toString(16)).join(" ") === "feff 22 53",
  `toCsv() starts with BOM + '"S' (got ${Array.from(csv.slice(0, 3)).map(c => c.codePointAt(0).toString(16)).join(" ")})`
);

// 4. The correct way to assert the BOM: inspect bytes, not decoded text.
check(
  (await blob.arrayBuffer()).byteLength === buf.length && buf.subarray(0, 3).equals(Buffer.from([0xEF, 0xBB, 0xBF])),
  "arrayBuffer-based assertion passes (the fix for the HTML test)"
);

// 5. Decode with a raw TextDecoder (BOM NOT stripped) as a second witness.
const raw = new TextDecoder("utf-8", { ignoreBOM: false }).decode(await blob.arrayBuffer());
// Note: ignoreBOM:false means the decoder DOES strip the BOM in the WHATWG
// encoding spec; ignoreBOM:true keeps it. Show both.
const keepBom = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await blob.arrayBuffer());
console.log(`TextDecoder(ignoreBOM:false) starts with BOM char? ${raw.startsWith("﻿")} (false = decoder consumed it)`);
console.log(`TextDecoder(ignoreBOM:true)  starts with BOM char? ${keepBom.startsWith("﻿")} (true = bytes really are there)`);
check(keepBom.startsWith("﻿"), "TextDecoder with ignoreBOM:true sees the BOM in the decoded output");

console.log(`\nCSV BOM byte test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
