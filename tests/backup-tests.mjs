// tests/backup-tests.mjs
// Node test: verify the pure serialization functions in js/backup.js.
// Run: node tests/backup-tests.mjs
//
// NOTE: js/backup.js imports Firebase from a URL, which cannot run in Node.
// To test only the pure functions, we extract them with a small module shim:
// we read the source, cut out the pure-function block, and evaluate it in a
// fresh module context. This is a static text extraction, not a rules
// evaluation — it tests the pure functions only.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { strict as assert } from "node:assert";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0, fail = 0;
function check(cond, label, detail = "") {
  if (cond) { pass++; console.log(`✓ PASS: ${label}`); }
  else { fail++; console.error(`✗ FAIL: ${label}${detail ? " — " + detail : ""}`); }
}

const source = readFileSync(join(root, "js", "backup.js"), "utf8");

// --- Static source checks (Task 2C fix batch A) -------------------------------

// 1. Settings must be read with getDoc on the document, not a collection query.
check(
  source.includes('doc(db, "settings", "school")') && source.includes("getDoc("),
  "settings read uses getDoc on the settings/school document"
);
check(
  !source.includes('collection(db, "settings")'),
  "no collection query against settings anywhere in backup.js"
);
check(
  source.includes('import { getFirestore, collection, query, limit, startAfter, getDocs, doc, getDoc }'),
  "doc/getDoc imported from firebase-firestore"
);

// 2. Export-all must not abort when one collection fails.
check(
  /catch \(error\) \{[\s\S]*?out\[name\] = \[\];[\s\S]*?status\[name\] = "failed"/.test(source),
  "exportAll catches per-collection errors and continues (no abort)"
);

// 3. The JSON must record success/failure per collection.
check(
  source.includes("markExportResults("),
  "exportAll records per-collection status into the payload via markExportResults"
);

// 4. The page must show an error naming the failed collection.
check(
  source.includes("showStatus(`Export completed with errors — ${errors.join(\"; \")}`, true)"),
  "page shows an error status naming the failed collection(s)"
);

// --- Extract pure functions --------------------------------------------------

const startMarker = "// --- Pure serialization";
const endMarker = "// --- Settings read";
const startIdx = source.indexOf(startMarker);
const endIdx = source.indexOf(endMarker);
if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
  console.error("Could not locate pure-function block in js/backup.js");
  process.exit(1);
}
let pureBlock = source.slice(startIdx, endIdx);

// manilaDateStamp and backupFilename live in the UI-helpers section but are
// pure (no DOM, no network). Pull them out by name so they can be tested too.
for (const fnName of ["manilaDateStamp", "backupFilename"]) {
  const re = new RegExp(`export function ${fnName}\\([\\s\\S]*?\\n\\}`, "m");
  const m = source.match(re);
  if (!m) {
    console.error(`Could not locate pure function ${fnName} in js/backup.js`);
    process.exit(1);
  }
  pureBlock += "\n" + m[0];
}

// Evaluate the pure block as a module body in an isolated context.
// The block contains only `export function` declarations, so we strip the
// `export ` keyword and run it inside a function scope to capture the names.
const stripped = pureBlock.replace(/^export /gm, "");
const factory = new Function(
  `${stripped}
  return { timestampToIso, serializeValue, serializeDocument, buildAllBackup, markExportResults, manilaDateStamp, backupFilename };`
);
const { timestampToIso, serializeValue, serializeDocument, buildAllBackup, markExportResults, manilaDateStamp, backupFilename } = factory();

// --- timestampToIso --------------------------------------------------------

// 1. Firestore Timestamp shape {toMillis()}
check(
  timestampToIso({ toMillis: () => 1700000000000 }) === "2023-11-14T22:13:20.000Z",
  "timestampToIso converts {toMillis()} to ISO string"
);

// 2. Firestore Timestamp shape {toDate()}
check(
  timestampToIso({ toDate: () => new Date(1700000000000) }) === "2023-11-14T22:13:20.000Z",
  "timestampToIso converts {toDate()} to ISO string"
);

// 3. Raw {seconds, nanoseconds} shape
check(
  timestampToIso({ seconds: 1700000000, nanoseconds: 0 }) === "2023-11-14T22:13:20.000Z",
  "timestampToIso converts {seconds, nanoseconds} to ISO string"
);

// 4. Raw shape with nanoseconds
check(
  timestampToIso({ seconds: 1700000000, nanoseconds: 500000000 }) === "2023-11-14T22:13:20.500Z",
  "timestampToIso honors nanoseconds"
);

// 5. Date instance
check(
  timestampToIso(new Date(1700000000000)) === "2023-11-14T22:13:20.000Z",
  "timestampToIso converts Date to ISO string"
);

// 6. Number (epoch ms)
check(
  timestampToIso(1700000000000) === "2023-11-14T22:13:20.000Z",
  "timestampToIso converts epoch number to ISO string"
);

// 7. null / undefined
check(timestampToIso(null) === null, "timestampToIso(null) === null");
check(timestampToIso(undefined) === null, "timestampToIso(undefined) === null");

// 8. Unrecognizable value
check(timestampToIso("not a date") === null, "timestampToIso returns null for unrecognizable input");

// 9. Purity: same input, same output
const a = timestampToIso({ seconds: 1700000000, nanoseconds: 0 });
const b = timestampToIso({ seconds: 1700000000, nanoseconds: 0 });
check(a === b, "timestampToIso is pure (same input → same output)");

// --- serializeValue --------------------------------------------------------

// 10. Primitives pass through
check(serializeValue("hello") === "hello", "serializeValue passes strings through");
check(serializeValue(42) === 42, "serializeValue passes numbers through");
check(serializeValue(true) === true, "serializeValue passes booleans through");
check(serializeValue(null) === null, "serializeValue passes null through");
check(serializeValue(undefined) === null, "serializeValue maps undefined to null");

// 11. Timestamp nested in object
const nested = serializeValue({ createdAt: { toMillis: () => 1700000000000 }, name: "Ana" });
check(
  nested.createdAt === "2023-11-14T22:13:20.000Z" && nested.name === "Ana",
  "serializeValue recurses into nested objects, converting Timestamps"
);

// 12. Arrays
const arr = serializeValue([{ seconds: 1700000000, nanoseconds: 0 }, "x"]);
check(
  arr[0] === "2023-11-14T22:13:20.000Z" && arr[1] === "x",
  "serializeValue recurses into arrays, converting Timestamps"
);

// 13. GeoPoint
const geo = serializeValue({ constructor: { name: "GeoPoint" }, latitude: 14.5995, longitude: 120.9842 });
check(
  geo.__type === "GeoPoint" && geo.latitude === 14.5995 && geo.longitude === 120.9842,
  "serializeValue represents GeoPoint as plain object"
);

// 14. DocumentReference
const ref = serializeValue({ constructor: { name: "DocumentReference" }, path: "students/abc-123" });
check(
  ref.__type === "DocumentReference" && ref.path === "students/abc-123",
  "serializeValue represents DocumentReference as plain object"
);

// 15. Blob
const blob = serializeValue({ constructor: { name: "Blob" }, toBase64: () => "aGVsbG8=" });
check(
  blob.__type === "Blob" && blob.base64 === "aGVsbG8=",
  "serializeValue represents Blob as plain object"
);

// 16. FieldValue sentinel
const fv = serializeValue({ constructor: { name: "FieldValue" }, _methodName: "serverTimestamp" });
check(
  fv.__type === "FieldValue" && fv.op === "serverTimestamp",
  "serializeValue represents FieldValue as plain object"
);

// --- serializeDocument -----------------------------------------------------

// 17. Document snapshot shape
const docSnap = {
  id: "student-1",
  data: () => ({
    studentName: "Alex Example",
    createdAt: { toMillis: () => 1700000000000 },
    approved: true
  })
};
const serialized = serializeDocument(docSnap);
check(serialized.id === "student-1", "serializeDocument preserves document id");
check(
  serialized.studentName === "Alex Example" && serialized.approved === true,
  "serializeDocument copies plain fields"
);
check(
  serialized.createdAt === "2023-11-14T22:13:20.000Z",
  "serializeDocument converts Timestamp fields to ISO strings"
);

// 18. JSON-safe: JSON.stringify round-trips without loss
const roundTripped = JSON.parse(JSON.stringify(serializeDocument(docSnap)));
check(
  roundTripped.createdAt === "2023-11-14T22:13:20.000Z",
  "serializeDocument output is JSON-safe (stringifies cleanly)"
);

// --- buildAllBackup --------------------------------------------------------

// 19. Envelope shape
const envelope = buildAllBackup(
  { students: [1, 2, 3], attendance: [1], notifications: [], settings: [1, 2] },
  { exportedAt: "2026-11-17T00:00:00.000Z", schemaVersion: "1" }
);
check(envelope.exportedAt === "2026-11-17T00:00:00.000Z", "buildAllBackup sets exportedAt");
check(envelope.schemaVersion === "1", "buildAllBackup sets schemaVersion");
check(
  JSON.stringify(envelope.counts) === JSON.stringify({ students: 3, attendance: 1, notifications: 0, settings: 2 }),
  "buildAllBackup computes per-collection counts"
);
check(envelope.collections.students.length === 3, "buildAllBackup preserves collections");

// 20. Counts empty collections as 0
const emptyEnvelope = buildAllBackup({ students: [] }, { exportedAt: "x", schemaVersion: "1" });
check(emptyEnvelope.counts.students === 0, "buildAllBackup counts empty collection as 0");

// --- markExportResults -----------------------------------------------------

// 21. Records every collection as succeeded
const allOk = markExportResults(
  buildAllBackup({ students: [1], attendance: [], notifications: [], settings: [1] }, { exportedAt: "t", schemaVersion: "1" }),
  { students: "succeeded", attendance: "succeeded", notifications: "succeeded", settings: "succeeded" },
  []
);
check(
  JSON.stringify(allOk.collectionStatus) === JSON.stringify({ students: "succeeded", attendance: "succeeded", notifications: "succeeded", settings: "succeeded" }),
  "markExportResults records collectionStatus for every collection"
);
check(!("exportErrors" in allOk), "markExportResults omits exportErrors when nothing failed");

// 22. Records failures and the human-readable error list
const partial = markExportResults(
  buildAllBackup({ students: [1], attendance: [], notifications: [], settings: [] }, { exportedAt: "t", schemaVersion: "1" }),
  { students: "succeeded", attendance: "failed", notifications: "succeeded", settings: "failed" },
  ["attendance: permission-denied", "settings: not-found"]
);
check(
  partial.collectionStatus.attendance === "failed" && partial.collectionStatus.students === "succeeded",
  "markExportResults marks failed collections distinctly from succeeded ones"
);
check(
  Array.isArray(partial.exportErrors) && partial.exportErrors.length === 2 && partial.exportErrors[0] === "attendance: permission-denied",
  "markExportResults carries exportErrors naming each failed collection"
);
check(
  JSON.stringify(partial.collections.attendance) === JSON.stringify([]),
  "failed collection's documents array stays empty (explicit, not missing)"
);

// 23. Purity: inputs are not mutated
const statusInput = { students: "succeeded" };
const errorsInput = ["students: boom"];
markExportResults({ counts: {} }, statusInput, errorsInput);
check(
  statusInput.students === "succeeded" && errorsInput.length === 1 && errorsInput[0] === "students: boom",
  "markExportResults does not mutate its inputs"
);

// 24. A full backup JSON with one failed collection is still valid JSON and
//     names the failed collection (no silent partial backup).
const payloadJson = JSON.stringify(partial, null, 2);
const reparsed = JSON.parse(payloadJson);
check(
  reparsed.collectionStatus.attendance === "failed" &&
    reparsed.exportErrors.some((e) => e.startsWith("attendance:")),
  "serialized backup JSON records the failed collection (never a silent partial backup)"
);

// --- manilaDateStamp / backupFilename --------------------------------------

// 25. Manila date stamp is YYYY-MM-DD
const stamp = manilaDateStamp(new Date("2026-11-17T00:00:00Z"));
check(/^\d{4}-\d{2}-\d{2}$/.test(stamp), `manilaDateStamp returns YYYY-MM-DD (got ${stamp})`);

// 26. Filename includes Manila date and .json
const fname = backupFilename("students");
check(
  /^backup-students-\d{4}-\d{2}-\d{2}\.json$/.test(fname),
  `backupFilename includes prefix, Manila date, .json (got ${fname})`
);
// Compare against TODAY's Manila date, not a fixed date: the stamp must track
// the clock (this assertion caught a hardcoded 2026-11-17 when the date rolled).
check(fname.includes(manilaDateStamp()), `backupFilename uses today's Manila date stamp (got ${fname})`);

// 27. Pure: same input → same output
check(backupFilename("all") === backupFilename("all"), "backupFilename is pure");

console.log(`\nBackup test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
