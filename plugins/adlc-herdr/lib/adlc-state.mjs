// plugins/adlc-herdr/lib/src/adlc-state.mjs
import {
  readFileSync,
  existsSync,
  rmSync,
  mkdtempSync,
  openSync as openSync2,
  readSync as readSync2,
  fstatSync as fstatSync2,
  closeSync as closeSync2,
  statSync,
  opendirSync,
  lstatSync as lstatSync2,
  constants as fsConstants2
} from "node:fs";
import { join as join2, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";

// packages/tickets/lib/pointer.mjs
import { lstatSync, openSync, fstatSync, readSync, closeSync, constants as fsConstants } from "node:fs";
import { dirname, join } from "node:path";
var CURRENT_TICKET_FILE = ".adlc/current-ticket.json";
var MAX_POINTER_BYTES = 64 * 1024;
var ABSENT = /* @__PURE__ */ Symbol("pointer-absent");
function readPointerFileBounded(path) {
  let parentLst;
  try {
    parentLst = lstatSync(dirname(path));
  } catch (err) {
    return err && err.code === "ENOENT" ? ABSENT : null;
  }
  if (!parentLst.isDirectory()) return null;
  let lst;
  try {
    lst = lstatSync(path);
  } catch (err) {
    return err && err.code === "ENOENT" ? ABSENT : null;
  }
  if (!lst.isFile() || lst.size > MAX_POINTER_BYTES) return null;
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_POINTER_BYTES) return null;
    if (lst.dev !== 0 && lst.ino !== 0 && (stat.dev !== lst.dev || stat.ino !== lst.ino)) return null;
    const length = stat.size;
    const buf = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const n = readSync(fd, buf, read, length - read, read);
      if (n === 0) break;
      read += n;
    }
    return buf.toString("utf8", 0, read);
  } catch {
    return null;
  } finally {
    try {
      closeSync(fd);
    } catch {
    }
  }
}
var CANONICAL_ID_KEY = "id";
var DEPRECATED_ID_KEYS = Object.freeze(["ticket", "ticketId"]);
var ok = (value) => ({ ok: true, value });
var fail = (kind, code, message) => ({ ok: false, kind, code, message });
var invalid = (code, message) => fail("invalid", code, message);
var isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
var trimmed = (value) => typeof value === "string" ? value.trim() : "";
function readActiveTicketPointer(root = ".") {
  const path = join(root, CURRENT_TICKET_FILE);
  const raw = readPointerFileBounded(path);
  if (raw === ABSENT) return ok({ present: false });
  if (raw === null) {
    return fail("operational", "INVALID_CURRENT_TICKET", `cannot read ${CURRENT_TICKET_FILE} as a bounded regular file`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return invalid("INVALID_CURRENT_TICKET", `cannot parse ${CURRENT_TICKET_FILE}: ${error.message}`);
  }
  if (typeof parsed === "string") {
    const id2 = parsed.trim();
    if (!id2) return invalid("INVALID_CURRENT_TICKET", `${CURRENT_TICKET_FILE} is an empty string pointer`);
    return ok({ present: true, id: id2, ticketHash: null, legacyString: true });
  }
  if (!isPlainObject(parsed)) {
    return invalid(
      "INVALID_CURRENT_TICKET",
      `${CURRENT_TICKET_FILE} must be an object like {"id":"T1","ticketHash":"<64 hex>"} (got ${Array.isArray(parsed) ? "an array" : JSON.stringify(parsed)}). To deactivate, delete the file.`
    );
  }
  let usedKey = null;
  for (const key of [CANONICAL_ID_KEY, ...DEPRECATED_ID_KEYS]) {
    if (Object.hasOwn(parsed, key)) {
      usedKey = key;
      break;
    }
  }
  if (usedKey === null) {
    const found = Object.keys(parsed);
    return invalid(
      "INVALID_CURRENT_TICKET",
      `${CURRENT_TICKET_FILE} declares no ticket id: expected "${CANONICAL_ID_KEY}" (or deprecated ${DEPRECATED_ID_KEYS.map((k) => `"${k}"`).join("/")}), found ${found.length ? found.map((k) => `"${k}"`).join(", ") : "no keys"}. Failing closed rather than treating an unrecognized pointer as "no active ticket". To deactivate, delete the file.`
    );
  }
  const id = trimmed(parsed[usedKey]);
  if (!id) {
    return invalid(
      "INVALID_CURRENT_TICKET",
      `${CURRENT_TICKET_FILE} has a "${usedKey}" that is not a non-empty string`
    );
  }
  const value = { present: true, id, ticketHash: trimmed(parsed.ticketHash) || null, legacyString: false };
  if (usedKey !== CANONICAL_ID_KEY) value.deprecatedAlias = usedKey;
  return ok(value);
}

// plugins/adlc-herdr/lib/src/adlc-state.mjs
function readdirBounded(dir, maxEntries) {
  let handle;
  try {
    handle = opendirSync(dir);
    try {
      const names = [];
      while (names.length < maxEntries) {
        const entry = handle.readSync();
        if (entry === null) break;
        names.push(entry.name);
      }
      return names;
    } finally {
      handle.closeSync();
    }
  } catch {
    return [];
  }
}
var MAX_SHARD_ENTRIES = 1e5;
function readRegularFileBounded(path, maxBytes) {
  let fd;
  try {
    fd = openSync2(path, fsConstants2.O_RDONLY | fsConstants2.O_NONBLOCK);
    try {
      const st = fstatSync2(fd);
      if (!st.isFile()) return null;
      const length = Math.min(st.size, maxBytes);
      const buf = Buffer.allocUnsafe(length);
      const n = readSync2(fd, buf, 0, length, 0);
      return buf.toString("utf8", 0, n);
    } finally {
      closeSync2(fd);
    }
  } catch {
    return null;
  }
}
var LEDGER_TAIL_BYTES = 256 * 1024;
function readTailText(path, maxBytes) {
  let fd;
  try {
    fd = openSync2(path, "r");
    const { size } = fstatSync2(fd);
    const start = size > maxBytes ? size - maxBytes : 0;
    const length = size - start;
    const buf = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const n = readSync2(fd, buf, read, length - read, start + read);
      if (n <= 0) break;
      read += n;
    }
    return buf.toString("utf8", 0, read);
  } catch {
    return null;
  } finally {
    if (fd !== void 0) {
      try {
        closeSync2(fd);
      } catch {
      }
    }
  }
}
var MAX_LEDGER_SEGMENTS = 256;
var SEGMENT_FILE_RE = /\.jsonl$/;
var SEGMENT_ULID_RE = /-([0-9A-HJKMNP-TV-Z]{26})\.jsonl$/i;
function segmentUlid(name) {
  const match = SEGMENT_ULID_RE.exec(name);
  return match ? match[1].toUpperCase() : null;
}
function isRegularFile(path) {
  let stat = null;
  try {
    stat = lstatSync2(path);
  } catch {
    stat = null;
  }
  return stat !== null && stat.isFile();
}
var KEY_SEP = "\0";
function segmentSortKey(name) {
  return `${segmentUlid(name) ?? ""}${KEY_SEP}${name}`;
}
function nameFromSortKey(key) {
  return key.split(KEY_SEP)[1];
}
function ledgerSources(repoRoot) {
  const sources = [];
  const root = join2(repoRoot, ".adlc", "manifest.jsonl");
  if (existsSync(root)) sources.push(root);
  const segmentDir = join2(repoRoot, ".adlc", "manifest.d");
  const names = readdirBounded(segmentDir, MAX_LEDGER_SEGMENTS).filter((name) => SEGMENT_FILE_RE.test(name)).filter((name) => isRegularFile(join2(segmentDir, name))).map(segmentSortKey).sort().map(nameFromSortKey);
  for (const name of names) sources.push(join2(segmentDir, name));
  return sources;
}
function parseLedgerLines(text) {
  const records = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      continue;
    }
  }
  return records;
}
function readSourceRecords(path) {
  const text = readTailText(path, LEDGER_TAIL_BYTES);
  return text === null ? [] : parseLedgerLines(text);
}
function mergeLedgerRecords(recordLists) {
  const tagged = [];
  recordLists.forEach((records, source) => {
    records.forEach((record, line) => {
      const ts = typeof record?.ts === "string" ? record.ts : null;
      tagged.push({ record, source, line, ts });
    });
  });
  tagged.sort((a, b) => {
    if (a.ts === null && b.ts !== null) return -1;
    if (a.ts !== null && b.ts === null) return 1;
    if (a.ts !== null && a.ts !== b.ts) return a.ts < b.ts ? -1 : 1;
    if (a.source !== b.source) return a.source - b.source;
    return a.line - b.line;
  });
  return tagged.map((t) => t.record);
}
function readMergedLedger(repoRoot) {
  return mergeLedgerRecords(ledgerSources(repoRoot).map(readSourceRecords));
}
function storeCacheKey(repoRoot) {
  let mtime = 0;
  for (const p of [join2(repoRoot, ".adlc", "tickets"), join2(repoRoot, ".adlc", "tickets.json")]) {
    try {
      if (existsSync(p)) {
        mtime = statSync(p).mtimeMs;
        break;
      }
    } catch {
    }
  }
  return `${repoRoot}@${mtime}`;
}
function makeKeyedCache(keyFn, readFn) {
  let cache = { key: null, hasValue: false, value: null };
  return async (arg) => {
    const key = keyFn(arg);
    if (cache.hasValue && cache.key === key) return cache.value;
    const value = await readFn(arg);
    cache = { key, hasValue: true, value };
    return value;
  };
}
function ticketIdsFromStore(repoRoot) {
  if (typeof repoRoot !== "string" || !isAbsolute(repoRoot)) return [];
  const ids = /* @__PURE__ */ new Set();
  const shardDir = join2(repoRoot, ".adlc", "tickets");
  for (const name of readdirBounded(shardDir, MAX_SHARD_ENTRIES)) {
    if (!name.endsWith(".json")) continue;
    const base = name.slice(0, -".json".length);
    const sep = base.lastIndexOf("--");
    const id = sep >= 0 && /^[0-9a-f]{64}$/.test(base.slice(sep + 2)) ? base.slice(0, sep) : base;
    if (id) ids.add(id);
  }
  const legacy = join2(repoRoot, ".adlc", "tickets.json");
  try {
    const text = readRegularFileBounded(legacy, 8 * 1024 * 1024);
    if (text !== null) {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed?.tickets) ? parsed.tickets : [];
      for (const t of list) if (typeof t?.id === "string") ids.add(t.id);
    }
  } catch {
  }
  return [...ids];
}
function readFleetStatus(repoRoot) {
  if (typeof repoRoot !== "string" || !isAbsolute(repoRoot)) return null;
  const text = readRegularFileBounded(join2(repoRoot, ".adlc", "fleet-status.json"), 8 * 1024 * 1024);
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
function readActiveTicket(repoRoot) {
  let result;
  try {
    result = readActiveTicketPointer(repoRoot);
  } catch {
    return { state: "unreadable" };
  }
  if (!result?.ok) return { state: "unreadable" };
  if (!result.value?.present) return { state: "absent" };
  if (typeof result.value.id !== "string" || result.value.id.length === 0) return { state: "unreadable" };
  return { state: "active", id: result.value.id };
}
function readLatestPhase(repoRoot, ticketId) {
  let phase = null;
  for (const record of readMergedLedger(repoRoot)) {
    if (record?.ticket === ticketId && typeof record?.data?.phase === "string") {
      phase = record.data.phase.toUpperCase();
    }
  }
  return phase;
}
function ticketsFromExport(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if (!Array.isArray(parsed.tickets)) return null;
  return parsed.tickets;
}
function backlogCounts(tickets, activeId) {
  const groups = groupBacklog(tickets, activeId);
  return { ready: groups.ready.length, inFlight: groups.inFlight.length, blocked: groups.blocked.length };
}
function groupBacklog(tickets, activeId) {
  const groups = { ready: [], inFlight: [], blocked: [] };
  if (!Array.isArray(tickets)) return groups;
  const live = tickets.filter(
    (t) => t && typeof t === "object" && typeof t.id === "string" && t.completed !== true
  );
  const blockedIds = /* @__PURE__ */ new Set();
  for (const ticket of live) {
    for (const edge of Array.isArray(ticket.edges) ? ticket.edges : []) {
      if (edge && typeof edge.to === "string") blockedIds.add(edge.to);
    }
  }
  for (const ticket of live) {
    if (ticket.id === activeId) groups.inFlight.push(ticket);
    else if (blockedIds.has(ticket.id)) groups.blocked.push(ticket);
    else groups.ready.push(ticket);
  }
  return groups;
}
var DEFAULT_LEDGER_ROWS = 8;
function readLedgerTail(repoRoot, n = DEFAULT_LEDGER_ROWS) {
  if (!Number.isFinite(n) || n <= 0) return [];
  return readMergedLedger(repoRoot).slice(-n);
}
function readLedgerByTicket(repoRoot, n = DEFAULT_LEDGER_ROWS) {
  if (!Number.isFinite(n) || n <= 0) return [];
  const latestByTicket = /* @__PURE__ */ new Map();
  for (const record of readMergedLedger(repoRoot)) {
    if (typeof record?.ticket !== "string") continue;
    latestByTicket.delete(record.ticket);
    latestByTicket.set(record.ticket, record);
  }
  return [...latestByTicket.values()].slice(-n);
}
function defaultRunExport(repoRoot, outPath) {
  return new Promise((resolve) => {
    execFile("adlc", ["ticket", "store", "export", "--output", outPath], {
      cwd: repoRoot,
      timeout: 15e3,
      shell: false
    }, (error) => resolve(!error));
  });
}
async function readTicketsViaExport(repoRoot, { runExport = defaultRunExport } = {}) {
  let outDir;
  try {
    outDir = mkdtempSync(join2(tmpdir(), "adlc-herdr-export-"));
  } catch {
    return null;
  }
  const outPath = join2(outDir, "store.json");
  try {
    const ok2 = await runExport(repoRoot, outPath);
    if (!ok2) return null;
    return ticketsFromExport(JSON.parse(readFileSync(outPath, "utf8")));
  } catch {
    return null;
  } finally {
    try {
      rmSync(outDir, { recursive: true, force: true });
    } catch {
    }
  }
}
export {
  DEFAULT_LEDGER_ROWS,
  MAX_LEDGER_SEGMENTS,
  backlogCounts,
  groupBacklog,
  ledgerSources,
  makeKeyedCache,
  mergeLedgerRecords,
  readActiveTicket,
  readFleetStatus,
  readLatestPhase,
  readLedgerByTicket,
  readLedgerTail,
  readTicketsViaExport,
  readdirBounded,
  storeCacheKey,
  ticketIdsFromStore,
  ticketsFromExport
};
