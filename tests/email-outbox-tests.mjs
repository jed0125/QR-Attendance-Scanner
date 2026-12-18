// tests/email-outbox-tests.mjs
// Tests js/email.js outbox keying (existing attendanceId array + metadata sidecar)
// and Apps Script request payload handling (Task A).
// Run: node tests/email-outbox-tests.mjs

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

let pass = 0;
let fail = 0;
function check(cond, label, detail = "") {
  if (cond) {
    pass++;
    console.log(`PASS: ${label}`);
  } else {
    fail++;
    console.error(`FAIL: ${label}${detail ? " - " + detail : ""}`);
  }
}

const source = readFileSync(join(root, "js", "email.js"), "utf8").replace(/\r\n/g, "\n");
const stripped = source
  .replace(/^import .*$/gm, "")
  .replace(/^export /gm, "");

function makeStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    _dump: () => Object.fromEntries(store.entries())
  };
}

let fetchCalls = [];
let fetchResponse = { ok: true, status: "sent", remainingQuota: 99 };
let fetchThrows = null;

const fakeFetch = async (url, options) => {
  fetchCalls.push({ url, options, body: JSON.parse(options.body) });
  if (fetchThrows) throw fetchThrows;
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(fetchResponse)
  };
};

const fakeAuth = {
  currentUser: {
    getIdTokenResult: async () => ({ issuedAtTime: new Date().toISOString() }),
    getIdToken: async () => "test-id-token"
  }
};

function loadModule(storage) {
  const factory = new Function(
    "getAuth", "app", "APPS_SCRIPT_URL", "localStorage", "fetch",
    "AbortController", "setTimeout", "clearTimeout", "console",
    stripped + `
    return {
      addToOutbox,
      removeFromOutbox,
      getOutboxMetadata,
      requestEmail,
      flushOutbox
    };`
  );
  return factory(
    () => fakeAuth,
    {},
    "https://script.example/exec",
    storage,
    fakeFetch,
    AbortController,
    (fn, ms) => {
      // Do not abort the fetch immediately; run short/backoff timers synchronously.
      if (ms === 15000) return 0;
      fn();
      return 0;
    },
    () => {},
    console
  );
}

function parse(storage, key) {
  const raw = storage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

// --- 1. Legacy keying preserved: array of attendanceId strings ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  check(mod.addToOutbox("att-legacy") === true, "addToOutbox legacy string returns true");
  check(
    JSON.stringify(parse(storage, "emailOutbox")) === JSON.stringify(["att-legacy"]),
    "emailOutbox stays an array of attendanceId strings"
  );
  check(storage.getItem("emailOutboxMeta") === null, "no metadata sidecar written for legacy entry");
  check(mod.getOutboxMetadata("att-legacy") === null, "legacy entry has no metadata");
}

// --- 2. Metadata sidecar keyed by attendanceId ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  const meta = {
    notificationId: "stu-1_20000_late",
    eventType: "late",
    studentId: "stu-1",
    logDay: 20000
  };
  mod.addToOutbox("att-new", meta);
  mod.addToOutbox("att-new", meta);
  check(
    JSON.stringify(parse(storage, "emailOutbox")) === JSON.stringify(["att-new"]),
    "outbox de-duplicates attendanceId"
  );
  const storedMeta = parse(storage, "emailOutboxMeta");
  check(
    storedMeta && storedMeta["att-new"] && storedMeta["att-new"].notificationId === "stu-1_20000_late" &&
      storedMeta["att-new"].eventType === "late" && storedMeta["att-new"].studentId === "stu-1" &&
      storedMeta["att-new"].logDay === 20000,
    "metadata sidecar stores notificationId/eventType/studentId/logDay keyed by attendanceId"
  );
  check(mod.getOutboxMetadata("att-new").eventType === "late", "getOutboxMetadata returns stored metadata");

  mod.removeFromOutbox("att-new");
  check(JSON.stringify(parse(storage, "emailOutbox")) === JSON.stringify([]), "removeFromOutbox removes attendanceId");
  check(storage.getItem("emailOutboxMeta") === null, "removeFromOutbox removes metadata and cleans empty sidecar");
}

// --- 3. Max outbox pruning cleans metadata for evicted keys ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  for (let i = 0; i < 200; i++) {
    mod.addToOutbox(`att-${i}`, i === 0 ? { eventType: "arrival" } : undefined);
  }
  mod.addToOutbox("att-200", { eventType: "departure" });
  const arr = parse(storage, "emailOutbox");
  check(arr.length === 200 && arr[0] === "att-1" && arr[199] === "att-200", "outbox keeps latest 200 keys");
  const meta = parse(storage, "emailOutboxMeta") || {};
  check(!Object.prototype.hasOwnProperty.call(meta, "att-0"), "pruned outbox entry metadata is removed");
  check(meta["att-200"] && meta["att-200"].eventType === "departure", "newest outbox metadata kept");
}

// --- 4. requestEmail sends metadata and succeeds/removes from outbox ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  fetchCalls = [];
  fetchResponse = { ok: true, status: "sent", remainingQuota: 42 };
  mod.addToOutbox("att-1", {
    notificationId: "stu-1_20000_arrival",
    eventType: "arrival",
    studentId: "stu-1",
    logDay: 20000
  });
  const result = await mod.requestEmail("att-1", {
    notificationId: "stu-1_20000_arrival",
    eventType: "arrival",
    studentId: "stu-1",
    logDay: 20000
  });
  check(result.ok === true && result.status === "sent", "requestEmail success returns ok/status");
  check(fetchCalls.length === 1, "requestEmail success makes one request");
  const body = fetchCalls[0].body;
  check(body.idToken === "test-id-token" && body.attendanceId === "att-1", "request payload includes idToken and attendanceId");
  check(body.notificationId === "stu-1_20000_arrival" && body.eventType === "arrival" && body.studentId === "stu-1" && body.logDay === 20000, "request payload includes Task A event metadata");
  check(JSON.stringify(parse(storage, "emailOutbox")) === JSON.stringify([]), "successful request removes attendanceId from outbox");
  check(storage.getItem("emailOutboxMeta") === null, "successful request removes outbox metadata");
}

// --- 5. Legacy requestEmail without metadata sends only attendanceId ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  fetchCalls = [];
  fetchResponse = { ok: true, status: "sent" };
  const result = await mod.requestEmail("att-legacy");
  check(result.ok === true, "legacy requestEmail success");
  const body = fetchCalls[0].body;
  check(
    Object.keys(body).sort().join(",") === "attendanceId,idToken",
    "legacy request body contains only idToken and attendanceId",
    JSON.stringify(body)
  );
}

// --- 6. Metadata sidecar is used by flushOutbox ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  fetchCalls = [];
  fetchResponse = { ok: true, status: "sent" };
  mod.addToOutbox("att-flush", {
    notificationId: "stu-9_20000_departure",
    eventType: "departure",
    studentId: "stu-9",
    logDay: 20000
  });
  await mod.flushOutbox();
  check(fetchCalls.length === 1, "flushOutbox sends queued attendanceId");
  const body = fetchCalls[0].body;
  check(body.attendanceId === "att-flush" && body.notificationId === "stu-9_20000_departure" && body.eventType === "departure", "flushOutbox uses metadata sidecar from outbox key");
  check(JSON.stringify(parse(storage, "emailOutbox")) === JSON.stringify([]), "flushOutbox removes successful entry");
}

// --- 7. Validation mismatch is permanent: no retry, no queue ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  fetchCalls = [];
  fetchResponse = { ok: false, error: "Event mismatch", code: "event_mismatch" };
  const result = await mod.requestEmail("att-bad", { notificationId: "wrong" });
  check(result.ok === false && result.invalid === true && result.queued === false && result.persisted === false, "event_mismatch returns permanent invalid result");
  check(fetchCalls.length === 1, "event_mismatch is not retried");
  check(parse(storage, "emailOutbox") === null, "event_mismatch is not queued in outbox");

  fetchCalls = [];
  fetchResponse = { ok: false, error: "Invalid event", code: "invalid_event" };
  const result2 = await mod.requestEmail("att-bad2", { eventType: "bogus" });
  check(result2.invalid === true && result2.queued === false, "invalid_event returns permanent invalid result");
  check(fetchCalls.length === 1, "invalid_event is not retried");
  check(parse(storage, "emailOutbox") === null, "invalid_event is not queued in outbox");
}

// --- 8. Quota failure queues with metadata for later flush ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  fetchCalls = [];
  fetchResponse = { ok: false, error: "quota" };
  const meta = { notificationId: "stu-2_20000_arrival", eventType: "arrival", studentId: "stu-2", logDay: 20000 };
  const result = await mod.requestEmail("att-quota", meta);
  check(result.ok === false && result.queued === true && result.persisted === true && result.quota === true, "quota response queues request");
  check(JSON.stringify(parse(storage, "emailOutbox")) === JSON.stringify(["att-quota"]), "quota request stored in outbox");
  const storedMeta = parse(storage, "emailOutboxMeta");
  check(storedMeta["att-quota"] && storedMeta["att-quota"].notificationId === "stu-2_20000_arrival", "quota request keeps event metadata");
}

// --- 9. Permanent drop of invalid entries during flush ---
{
  const storage = makeStorage();
  const mod = loadModule(storage);
  fetchCalls = [];
  fetchResponse = { ok: false, error: "Event mismatch", code: "event_mismatch" };
  mod.addToOutbox("att-poison", { notificationId: "bad" });
  await mod.flushOutbox();
  check(fetchCalls.length === 1, "flushOutbox tries poisoned entry once");
  check(JSON.stringify(parse(storage, "emailOutbox")) === JSON.stringify([]), "flushOutbox drops permanently invalid entry");
}

console.log(`\nEmail outbox test results: Total: ${pass + fail} | PASS: ${pass} | FAIL: ${fail}`);
process.exit(fail > 0 ? 1 : 0);
