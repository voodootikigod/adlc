#!/usr/bin/env node

// plugins/adlc-codex/hooks/src/adlc-lifecycle.mjs
import { createHash as createHash2 } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync as existsSync3, mkdirSync, readFileSync, realpathSync as realpathSync3, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname as dirname5, join as join5, resolve as resolve2 } from "node:path";

// scripts/ticket-readers/read-only-loader.mjs
import { createHash } from "node:crypto";
import { existsSync, lstatSync, openSync, fstatSync, readSync, closeSync, opendirSync, constants as fsConstants } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
var MAX_STORE_FILE_BYTES = 8 * 1024 * 1024;
var MAX_STORE_TOTAL_BYTES = 64 * 1024 * 1024;
var MAX_STORE_ENTRIES = 1e5;
function readStoreFileBounded(path, max = MAX_STORE_FILE_BYTES, readImpl = readSync) {
  let fd;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  } catch (error) {
    throw new Error(`cannot open ${path}: ${error.message}`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`${path} is not a regular file`);
    if (stat.size > max) throw new Error(`${path} exceeds the ${max}-byte read cap`);
    const buf = Buffer.allocUnsafe(stat.size);
    let read = 0;
    while (read < stat.size) {
      const n = readImpl(fd, buf, read, stat.size - read, read);
      if (n === 0) break;
      read += n;
    }
    return buf.toString("utf8", 0, read);
  } finally {
    try {
      closeSync(fd);
    } catch {
    }
  }
}
function readdirEntriesBounded(path, max = MAX_STORE_ENTRIES) {
  let dir;
  try {
    dir = opendirSync(path);
  } catch (error) {
    throw new Error(`cannot open directory ${path}: ${error.message}`);
  }
  try {
    const entries = [];
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      if (entries.length >= max) throw new Error(`ticket store directory ${path} exceeds ${max} entries`);
      entries.push(entry);
    }
    return entries;
  } finally {
    try {
      dir.closeSync();
    } catch {
    }
  }
}
function addBounded(total, bytes, max) {
  const next = total + bytes;
  if (next > max) throw new Error(`ticket store exceeds the ${max}-byte aggregate cap`);
  return next;
}
var ACTIVE_MANIFEST = { format: "adlc-ticket-directory", version: 1 };
var TICKET_DOMAIN = "adlc:ticket:v1\0";
var STORE_DOMAIN = "adlc:active-store:v1\0";
var compare = (a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
var sha256 = (value) => createHash("sha256").update(value).digest("hex");
var normalize = (value) => {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort(compare).map((key) => [key, normalize(value[key])]));
  if (typeof value === "number" && !Number.isFinite(value)) throw new Error("ticket store contains a non-finite number");
  if (value === void 0 || typeof value === "function" || typeof value === "symbol") throw new Error("ticket store contains a non-JSON value");
  return value;
};
var canonicalJson = (value) => JSON.stringify(normalize(value));
var ticketHash = (ticket) => sha256(TICKET_DOMAIN + canonicalJson(ticket));
var ticketFilename = (id) => {
  const slug = id.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "") || "ticket";
  return `${slug}--${sha256(Buffer.from(id, "utf8"))}.json`;
};
var storeHash = (tickets) => sha256(STORE_DOMAIN + canonicalJson(tickets.map((ticket) => [ticket.id, ticketHash(ticket)]).sort(([a], [b]) => compare(a, b))));
function validate(tickets) {
  if (!Array.isArray(tickets)) throw new Error("ticket store must contain a tickets array");
  const errors = [];
  const byId = /* @__PURE__ */ new Map();
  for (const ticket of tickets) {
    if (!ticket || typeof ticket !== "object" || Array.isArray(ticket)) {
      errors.push("ticket is not an object");
      continue;
    }
    if (typeof ticket.id !== "string" || !ticket.id) errors.push("ticket missing string id");
    if (typeof ticket.title !== "string" || !ticket.title) errors.push(`${ticket.id ?? "?"}: missing string title`);
    for (const field of ["scope", "rails"]) if (ticket[field] !== void 0 && (!Array.isArray(ticket[field]) || ticket[field].some((item) => typeof item !== "string"))) errors.push(`${ticket.id ?? "?"}: ${field} must be an array of strings`);
    if (ticket.edges !== void 0 && (!Array.isArray(ticket.edges) || ticket.edges.some((edge) => !edge || typeof edge !== "object" || typeof edge.to !== "string" || !edge.to))) errors.push(`${ticket.id ?? "?"}: edges must contain string targets`);
    if (typeof ticket.id === "string") {
      if (byId.has(ticket.id)) errors.push(`duplicate ticket id: ${ticket.id}`);
      byId.set(ticket.id, ticket);
    }
  }
  for (const ticket of tickets) for (const edge of ticket?.edges ?? []) if (!byId.has(edge.to)) errors.push(`${ticket.id}: edge to unknown ticket ${edge.to}`);
  const visiting = /* @__PURE__ */ new Set();
  const visited = /* @__PURE__ */ new Set();
  const visit = (id) => {
    if (visiting.has(id)) {
      errors.push(`cycle in ticket DAG at ${id}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const edge of byId.get(id)?.edges ?? []) visit(edge.to);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of byId.keys()) visit(id);
  if (errors.length) throw new Error(`ticket store validation failed: ${errors.join("; ")}`);
}
function snapshot(backend, tickets) {
  validate(tickets);
  const copies = tickets.map((ticket) => Object.freeze(structuredClone(ticket))).sort((a, b) => compare(a.id, b.id));
  const ticketHashes = Object.freeze(Object.fromEntries(copies.map((ticket) => [ticket.id, ticketHash(ticket)])));
  const byId = new Map(copies.map((ticket) => [ticket.id, ticket]));
  return Object.freeze({
    backend,
    formatVersion: backend === "legacy" ? 0 : 1,
    tickets: Object.freeze(copies),
    ticketHashes,
    hash: storeHash(copies),
    get: (id) => byId.get(id)
  });
}
function loadLegacy(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${path} must be a non-symlink file`);
  const parent = lstatSync(dirname(path));
  if (parent.isSymbolicLink() || !parent.isDirectory()) throw new Error(`${dirname(path)} must be a non-symlink directory`);
  let parsed;
  try {
    parsed = JSON.parse(readStoreFileBounded(path));
  } catch (error) {
    throw new Error(`cannot parse ${path}: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.tickets)) throw new Error(`${path} is not a legacy ticket envelope`);
  return snapshot("legacy", parsed.tickets);
}
function loadDirectory(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${path} must be a non-symlink directory`);
  const parent = lstatSync(dirname(path));
  if (parent.isSymbolicLink() || !parent.isDirectory()) throw new Error(`${dirname(path)} must be a non-symlink directory`);
  let manifest;
  try {
    manifest = JSON.parse(readStoreFileBounded(join(path, ".store.json")));
  } catch (error) {
    throw new Error(`cannot read ${path}/.store.json: ${error.message}`);
  }
  if (canonicalJson(manifest) !== canonicalJson(ACTIVE_MANIFEST)) throw new Error(`${path} has an unsupported store manifest`);
  const tickets = [];
  const lower = /* @__PURE__ */ new Set();
  let totalBytes = 0;
  for (const entry of readdirEntriesBounded(path)) {
    if (entry.name === ".store.json") continue;
    if (!entry.isFile() || !entry.name.endsWith(".json")) throw new Error(`unrecognized ticket-store entry: ${entry.name}`);
    if (lower.has(entry.name.toLowerCase())) throw new Error(`case-insensitive shard collision: ${entry.name}`);
    lower.add(entry.name.toLowerCase());
    let raw;
    try {
      raw = readStoreFileBounded(join(path, entry.name));
    } catch (error) {
      throw new Error(`cannot parse shard ${entry.name}: ${error.message}`);
    }
    totalBytes = addBounded(totalBytes, Buffer.byteLength(raw, "utf8"), MAX_STORE_TOTAL_BYTES);
    let ticket;
    try {
      ticket = JSON.parse(raw);
    } catch (error) {
      throw new Error(`cannot parse shard ${entry.name}: ${error.message}`);
    }
    if (!ticket || typeof ticket.id !== "string" || entry.name !== ticketFilename(ticket.id)) throw new Error(`shard filename does not match ticket id: ${entry.name}`);
    tickets.push(ticket);
  }
  return snapshot("directory", tickets);
}
function ticketStoreExists(root = ".", env = process.env) {
  const override = env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS;
  if (override) return existsSync(isAbsolute(override) ? override : join(root, override));
  return existsSync(join(root, ".adlc/tickets.json")) || existsSync(join(root, ".adlc/tickets/.store.json"));
}
function loadTicketStoreReadOnly({ root = ".", env = process.env } = {}) {
  const override = env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS;
  if (override) {
    const path = isAbsolute(override) ? override : join(root, override);
    return path.endsWith(".json") ? loadLegacy(path) : loadDirectory(path);
  }
  const legacy = join(root, ".adlc/tickets.json");
  const directory = join(root, ".adlc/tickets");
  const hasLegacy = existsSync(legacy);
  const hasDirectory = existsSync(join(directory, ".store.json"));
  if (hasLegacy === hasDirectory) throw new Error(hasLegacy ? "both legacy and directory ticket stores exist" : "no supported ticket store found");
  return hasLegacy ? loadLegacy(legacy) : loadDirectory(directory);
}

// packages/tickets/lib/pointer.mjs
import { lstatSync as lstatSync2, openSync as openSync2, fstatSync as fstatSync2, readSync as readSync2, closeSync as closeSync2, constants as fsConstants2 } from "node:fs";
import { dirname as dirname2, join as join2 } from "node:path";
var CURRENT_TICKET_FILE = ".adlc/current-ticket.json";
var MAX_POINTER_BYTES = 64 * 1024;
var ABSENT = /* @__PURE__ */ Symbol("pointer-absent");
function readPointerFileBounded(path) {
  let parentLst;
  try {
    parentLst = lstatSync2(dirname2(path));
  } catch (err) {
    return err && err.code === "ENOENT" ? ABSENT : null;
  }
  if (!parentLst.isDirectory()) return null;
  let lst;
  try {
    lst = lstatSync2(path);
  } catch (err) {
    return err && err.code === "ENOENT" ? ABSENT : null;
  }
  if (!lst.isFile() || lst.size > MAX_POINTER_BYTES) return null;
  let fd;
  try {
    fd = openSync2(path, fsConstants2.O_RDONLY | fsConstants2.O_NONBLOCK | fsConstants2.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync2(fd);
    if (!stat.isFile() || stat.size > MAX_POINTER_BYTES) return null;
    if (lst.dev !== 0 && lst.ino !== 0 && (stat.dev !== lst.dev || stat.ino !== lst.ino)) return null;
    const length = stat.size;
    const buf = Buffer.allocUnsafe(length);
    let read = 0;
    while (read < length) {
      const n = readSync2(fd, buf, read, length - read, read);
      if (n === 0) break;
      read += n;
    }
    return buf.toString("utf8", 0, read);
  } catch {
    return null;
  } finally {
    try {
      closeSync2(fd);
    } catch {
    }
  }
}
var CANONICAL_ID_KEY = "id";
var DEPRECATED_ID_KEYS = Object.freeze(["ticket", "ticketId"]);
var ok = (value) => ({ ok: true, value });
var fail = (kind, code, message) => ({ ok: false, kind, code, message });
var invalid = (code, message) => fail("invalid", code, message);
var conflict = (code, message) => fail("conflict", code, message);
var isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
var trimmed = (value) => typeof value === "string" ? value.trim() : "";
function conflictMessage(envId, fileId) {
  return `ADLC_TICKET ("${envId}") conflicts with ${CURRENT_TICKET_FILE} ("${fileId}"): they name different tickets. The active ticket is per-worktree state \u2014 ADLC supports exactly one active ticket per worktree, and parallel work on a second ticket needs its own worktree (git worktree add <path> -b <branch>), not a second pointer in this one. Failing closed: which ticket governs this build cannot be determined.`;
}
function readActiveTicketPointer(root = ".") {
  const path = join2(root, CURRENT_TICKET_FILE);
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
function resolveActiveTicketId({ root = ".", env = process.env } = {}) {
  const pointer = readActiveTicketPointer(root);
  if (!pointer.ok) return pointer;
  const envId = trimmed(env.ADLC_TICKET) || null;
  const file = pointer.value;
  const fileId = file.present ? file.id : null;
  if (envId && fileId && envId !== fileId) return conflict("ACTIVE_TICKET_CONFLICT", conflictMessage(envId, fileId));
  const id = envId ?? fileId;
  if (!id) return ok(null);
  return ok({
    id,
    pointerPresent: file.present,
    ticketHash: file.present ? file.ticketHash : null,
    legacyString: file.present ? Boolean(file.legacyString) : false,
    ...file.deprecatedAlias ? { deprecatedAlias: file.deprecatedAlias } : {}
  });
}

// packages/core/lib/generated-glob-match.mjs
var SLASH = "/".charCodeAt(0);
function globMatch(pattern, path) {
  const tokens = pattern.split(/(\*\*\/|\*\*|\*)/).filter((part) => part !== "");
  let reach = new Uint8Array(path.length + 1);
  const end = reach.length - 1;
  reach[0] = 1;
  for (const token of tokens) {
    const next = new Uint8Array(reach.length);
    if (token === "**") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
      }
    } else if (token === "**/") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) {
          next[i] = 1;
          open = true;
        }
        if (open && i < end && path.charCodeAt(i) === SLASH) next[i + 1] = 1;
      }
    } else if (token === "*") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
        if (i < end && path.charCodeAt(i) === SLASH) open = false;
      }
    } else {
      for (let i = 0; i + token.length <= end; i++) {
        if (reach[i] && path.startsWith(token, i)) next[i + token.length] = 1;
      }
    }
    reach = next;
  }
  return reach[end] === 1;
}

// packages/core/lib/risk-tier.mjs
var RISK_TIER_PATTERNS = Object.freeze({
  "auth-trust-boundary": Object.freeze([
    "**/auth/**",
    "**/authn/**",
    "**/authz/**",
    "**/oauth/**",
    "**/sso/**",
    "**/session/**",
    "**/login/**",
    "**/permissions/**",
    "**/rbac/**",
    "**/acl/**"
  ]),
  "security-control-deny-path": Object.freeze([
    "**/*guard*",
    "**/*validator*",
    "**/*validators*",
    "**/sandbox/**",
    "**/sandboxes/**",
    "**/middleware/**",
    "**/*deny-path*",
    "**/*policy*",
    "**/policies/**"
  ]),
  secrets: Object.freeze([
    "**/.env",
    "**/.env.*",
    "**/*.pem",
    "**/*.key",
    "**/*.p12",
    "**/*.pfx",
    "**/secrets/**",
    "**/secret/**",
    "**/*credentials*",
    "**/vault/**"
  ]),
  "data-loss-destructive": Object.freeze([
    "**/*delete*",
    "**/*destroy*",
    "**/*purge*",
    "**/*truncate*",
    "**/*wipe*",
    "**/*irreversible*"
  ]),
  "schema-migration": Object.freeze([
    "**/migrations/**",
    "**/migrate/**",
    "**/*.sql",
    "**/schema.*",
    "**/*.prisma"
  ]),
  "ci-cd-supply-chain": Object.freeze([
    ".github/workflows/**",
    "**/Dockerfile",
    "**/Dockerfile.*",
    "**/docker-compose*.yml",
    "**/package.json",
    "**/package-lock.json",
    "**/pnpm-lock.yaml",
    "**/yarn.lock",
    "**/requirements*.txt",
    "**/Gemfile*",
    "**/go.sum",
    "**/go.mod",
    "**/Cargo.lock",
    ".circleci/**",
    ".gitlab-ci.yml"
  ])
});
function matchNormalizedRiskTier(norm) {
  if (!norm) return null;
  for (const [tier, patterns] of Object.entries(RISK_TIER_PATTERNS)) {
    for (const pattern of patterns) {
      if (globMatch(pattern, norm)) return { tier, pattern };
    }
  }
  return null;
}
function matchRiskTier(path) {
  const raw = String(path ?? "");
  const posixHit = matchNormalizedRiskTier(normalizeRelPath(raw, { convertBackslashes: false }));
  if (posixHit) return posixHit;
  if (raw.includes("\\")) {
    return matchNormalizedRiskTier(normalizeRelPath(raw, { convertBackslashes: true }));
  }
  return null;
}
function classifyRiskTier(paths) {
  const matches = [];
  for (const path of paths ?? []) {
    const hit = matchRiskTier(path);
    if (hit) matches.push({ path, ...hit });
  }
  return { gated: matches.length > 0, matches };
}
var REVOKING_STATUSES = /* @__PURE__ */ new Set([
  "fail",
  "failed",
  "error",
  "blocked",
  "reject",
  "rejected",
  "needs-attention",
  "revoked",
  "no-ship",
  "deny",
  "denied"
]);
function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key));
}
function isPlainRecord(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}
function normalizeRelPath(p, { convertBackslashes = false } = {}) {
  let raw = String(p ?? "").trim();
  if (convertBackslashes) raw = raw.replace(/\\/g, "/");
  if (!raw) return "";
  const absolute = raw.startsWith("/");
  const stack = [];
  for (const seg of raw.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!absolute) {
        stack.push("..");
      }
      continue;
    }
    stack.push(seg);
  }
  const joined = stack.join("/");
  return absolute ? `/${joined}` : joined;
}
function canonicalMatchKey(p) {
  const raw = String(p ?? "");
  const posixNorm = normalizeRelPath(raw, { convertBackslashes: false });
  if (!raw.includes("\\")) return posixNorm;
  if (matchNormalizedRiskTier(posixNorm) || raw.split(/[\\/]/).includes("..")) {
    return posixNorm;
  }
  return normalizeRelPath(raw, { convertBackslashes: true });
}
function extractDataFileList(filesVal) {
  if (Array.isArray(filesVal)) {
    return filesVal.filter((f) => typeof f === "string" && f.trim() !== "");
  }
  if (isPlainRecord(filesVal)) {
    return Object.keys(filesVal);
  }
  return null;
}
function filesOverlapOrUnscoped(entry, matches) {
  const gatedPaths = new Set(matches.map((m) => canonicalMatchKey(m.path)));
  const dataObj = isPlainRecord(entry?.data) ? entry.data : null;
  if (dataObj && hasOwn(dataObj, "files")) {
    const dataFiles = extractDataFileList(dataObj.files);
    if (!dataFiles || dataFiles.length === 0) return false;
    if (!dataFiles.some((p) => gatedPaths.has(canonicalMatchKey(p)))) return false;
  }
  const files = entry && entry.files;
  if (files === void 0 || files === null) return true;
  if (!isPlainRecord(files)) return false;
  const recorded = Object.keys(files);
  if (recorded.length === 0) return true;
  return recorded.some((p) => gatedPaths.has(canonicalMatchKey(p)));
}
function entryIsScoped(entry) {
  const hasTicket = typeof entry?.ticket === "string" && entry.ticket.trim() !== "";
  const hasFiles = isPlainRecord(entry?.files) && Object.keys(entry.files).length > 0;
  const dataObj = isPlainRecord(entry?.data) ? entry.data : null;
  const dataFiles = dataObj && hasOwn(dataObj, "files") ? extractDataFileList(dataObj.files) : null;
  const hasDataFiles = Array.isArray(dataFiles) && dataFiles.length > 0;
  return hasTicket || hasFiles || hasDataFiles;
}
function entryMatchesScope(entry, ticketId, matches) {
  if (!entry || typeof entry !== "object" || entry.gate !== "adversarial-review") return false;
  if (!entryIsScoped(entry)) return false;
  const activeTicket = typeof ticketId === "string" ? ticketId.trim() : "";
  const entryTicket = typeof entry.ticket === "string" ? entry.ticket.trim() : "";
  if (activeTicket && entryTicket && entryTicket !== activeTicket) return false;
  return filesOverlapOrUnscoped(entry, matches);
}
function hasRevokingSignal(obj) {
  if (!isPlainRecord(obj)) return false;
  if (hasOwn(obj, "verdict") && obj.verdict !== "approve") return true;
  if (obj.pass === false || obj.passed === false || obj.ok === false) return true;
  if (obj.revoked === true || obj.blocked === true) return true;
  if (typeof obj.status === "string" && REVOKING_STATUSES.has(obj.status.trim().toLowerCase())) {
    return true;
  }
  return false;
}
function hasExplicitApprovalSignal(obj) {
  if (!isPlainRecord(obj)) return false;
  if (obj.verdict === "approve") return true;
  if (obj.pass === true || obj.passed === true || obj.ok === true) return true;
  return false;
}
function classifyEntryVerdict(entry, requireExplicitVerdict) {
  const hasDataProp = hasOwn(entry, "data") && entry.data !== void 0;
  const dataObj = isPlainRecord(entry.data) ? entry.data : null;
  if (hasRevokingSignal(dataObj) || hasRevokingSignal(entry)) return "revoked";
  if (hasDataProp && !dataObj) {
    if (entry.data === false) return "revoked";
    if (typeof entry.data === "string" && REVOKING_STATUSES.has(entry.data.trim().toLowerCase())) {
      return "revoked";
    }
    return "unapproved";
  }
  if (hasExplicitApprovalSignal(dataObj) || hasExplicitApprovalSignal(entry)) {
    return "explicit-approve";
  }
  if (hasDataProp) return "unapproved";
  if (hasOwn(entry, "pass") || hasOwn(entry, "passed") || hasOwn(entry, "ok") || hasOwn(entry, "status") || hasOwn(entry, "revoked") || hasOwn(entry, "blocked")) {
    return "unapproved";
  }
  return requireExplicitVerdict ? "unapproved" : "legacy-approve";
}
function entryRevision(entry) {
  const dataRev = isPlainRecord(entry?.data) && typeof entry.data.revision === "string" ? entry.data.revision.trim() : "";
  if (dataRev) return dataRev;
  return typeof entry?.revision === "string" ? entry.revision.trim() : "";
}
function decideAdversarialReviewNotice({
  changedPaths = [],
  manifestEntries = [],
  ticketId = null,
  requireExplicitVerdict = true
} = {}) {
  const { gated, matches } = classifyRiskTier(changedPaths);
  if (!gated) return { needed: false, matches: [] };
  let approved = false;
  let revoked = false;
  let revokedUnscoped = false;
  const revokedRevisions = /* @__PURE__ */ new Set();
  const seenRevisions = /* @__PURE__ */ new Set();
  for (const entry of manifestEntries ?? []) {
    if (!entryMatchesScope(entry, ticketId, matches)) continue;
    const kind = classifyEntryVerdict(entry, requireExplicitVerdict);
    if (kind === "revoked") {
      revoked = true;
      approved = false;
      for (const seenRev of seenRevisions) revokedRevisions.add(seenRev);
      const rev = entryRevision(entry);
      if (rev !== "") {
        revokedRevisions.add(rev);
      } else {
        revokedUnscoped = true;
      }
    } else if (kind === "explicit-approve") {
      const nextRev = entryRevision(entry);
      if (nextRev !== "" && revokedRevisions.has(nextRev)) continue;
      if (!revoked) {
        approved = true;
        if (nextRev !== "") seenRevisions.add(nextRev);
      } else if (nextRev !== "" && !revokedRevisions.has(nextRev)) {
        revoked = false;
        revokedUnscoped = false;
        approved = true;
        seenRevisions.add(nextRev);
      }
    } else if (kind === "legacy-approve") {
      if (!revoked && !revokedUnscoped) approved = true;
    }
  }
  return { needed: !approved, matches };
}

// packages/core/lib/trusted-binary.mjs
import { lstatSync as lstatSync3, realpathSync, statSync } from "node:fs";
import { dirname as dirname3, isAbsolute as isAbsolute2, join as join3 } from "node:path";
function resolveTrustedBinary(name, pathEnv) {
  for (const { candidate, rejection } of binaryCandidates(name, pathEnv)) {
    if (rejection === null) return candidate;
  }
  return null;
}
function isOwnGroup(gid, selfUid, selfGid) {
  if (typeof gid !== "number") return false;
  if (selfGid !== null) return gid === selfGid;
  if (selfUid !== process.getuid?.()) return false;
  return Boolean(process.getgroups?.().includes(gid));
}
function ownershipRejection({ file, link, dir, ancestors = [] }, selfUid, selfGid = null) {
  if (file.uid === selfUid) {
    const fileMask = isOwnGroup(file.gid, selfUid, selfGid) ? 2 : 18;
    if ((file.mode & fileMask) !== 0) return "it is writable by group or others";
    const dirMask = dir && isOwnGroup(dir.gid, selfUid, selfGid) ? 2 : 18;
    if (dir && (dir.mode & dirMask) !== 0) return "its directory is writable by group or others";
    return null;
  }
  if (file.uid !== 0) return `it is owned by uid ${file.uid}, not by you or by root`;
  const locked = (st) => st.uid === 0 && (st.mode & 18) === 0;
  if (!locked(file)) return "it is root-owned but writable by group or others";
  const isSymlink = (link.mode & 61440) === 40960;
  if (link.uid !== 0 || !isSymlink && !locked(link)) return "it is reached through a link that root does not own";
  if (!locked(dir)) return "its directory is not root-owned or is writable by group or others";
  if (!ancestors.every(locked)) return "a directory above it is not root-owned or is writable by group or others";
  return null;
}
function ancestorDirs(file) {
  const out = [];
  for (let d = dirname3(file); ; d = dirname3(d)) {
    out.push(d);
    if (dirname3(d) === d) return out;
  }
}
function candidateAncestors(candidate, dir, name) {
  return [...ancestorDirs(realpathSync(candidate)), ...ancestorDirs(join3(realpathSync(dir), name))];
}
function binaryCandidates(name, pathEnv) {
  if (typeof pathEnv !== "string" || pathEnv.length === 0) return [];
  const sep = process.platform === "win32" ? ";" : ":";
  const selfUid = typeof process.getuid === "function" ? process.getuid() : null;
  const out = [];
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    const candidate = join3(dir, name);
    let file;
    try {
      file = statSync(candidate);
    } catch {
      continue;
    }
    if (!file.isFile()) continue;
    let stats = null;
    try {
      stats = candidateStats(candidate, dir, name, file, selfUid);
    } catch {
    }
    out.push({ candidate, rejection: candidateRejection(dir, stats, selfUid) });
  }
  return out;
}
function candidateStats(candidate, dir, name, file, selfUid) {
  const stats = { file, link: lstatSync3(candidate), dir: statSync(dir) };
  if (file.uid === 0 && file.uid !== selfUid) {
    stats.ancestors = candidateAncestors(candidate, dir, name).map((d) => statSync(d));
  }
  return stats;
}
function candidateRejection(dir, stats, selfUid, selfGid = null) {
  if (!isAbsolute2(dir)) return "it is reached through a relative PATH entry, which resolves inside the repository";
  if (dir.includes("node_modules")) return "it is inside node_modules, where a repository could have placed it";
  if (stats === null) return "its link or a directory above it could not be inspected";
  return selfUid === null ? null : ownershipRejection(stats, selfUid, selfGid);
}
var HOOK_SECRET_ENV_VARS = Object.freeze([
  "ADLC_MANIFEST_KEY",
  "ADLC_MANIFEST_PRIVATE_KEY",
  "ADLC_ADMIN_KEY",
  "ADLC_SIGNING_KEY"
]);
function scrubHookSecrets(env = process.env, names = HOOK_SECRET_ENV_VARS) {
  const out = {};
  if (!env || typeof env !== "object") return out;
  const blocked = new Set(Array.isArray(names) ? names : HOOK_SECRET_ENV_VARS);
  for (const [key, value] of Object.entries(env)) {
    if (blocked.has(key)) continue;
    out[key] = value;
  }
  return out;
}

// packages/hook-engine/lib/entry.mjs
import { closeSync as closeSync3, existsSync as existsSync2, lstatSync as lstatSync4, openSync as openSync3, readSync as readSync3, realpathSync as realpathSync2, statSync as statSync2 } from "node:fs";
import { delimiter, dirname as dirname4, isAbsolute as isAbsolute3, resolve } from "node:path";
import { fileURLToPath as fileURLToPath2, pathToFileURL } from "node:url";

// packages/core/lib/cli-providers.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as join4 } from "node:path";
import { StringDecoder } from "node:string_decoder";

// packages/core/lib/model-defaults.mjs
var DEFAULT_ANTHROPIC_MODELS = Object.freeze({
  cheap: "claude-haiku-4-5",
  mid: "claude-sonnet-4-6",
  frontier: "claude-opus-4-8"
});
var DEFAULT_OPENAI_MODELS = Object.freeze({
  cheap: "gpt-5-mini",
  mid: "gpt-5.1",
  frontier: "gpt-5.1"
});
var DEFAULT_GEMINI_MODELS = Object.freeze({
  cheap: "gemini-2.5-flash",
  mid: "gemini-2.5-pro",
  frontier: "gemini-2.5-pro"
});
var DEFAULT_AGY_MODELS = Object.freeze({
  cheap: "Gemini 3.5 Flash (Medium)",
  mid: "Claude Sonnet 4.6 (Thinking)",
  frontier: "Claude Opus 4.6 (Thinking)"
});
var DEFAULT_PROVIDER_MODELS = Object.freeze({
  anthropic: DEFAULT_ANTHROPIC_MODELS,
  "claude-cli": DEFAULT_ANTHROPIC_MODELS,
  openai: DEFAULT_OPENAI_MODELS,
  "codex-cli": DEFAULT_OPENAI_MODELS,
  gemini: DEFAULT_GEMINI_MODELS,
  agy: DEFAULT_AGY_MODELS
});

// packages/core/lib/cli-providers.mjs
var CLAUDE_CLI_MODELS = DEFAULT_ANTHROPIC_MODELS;
var CODEX_CLI_MODELS = DEFAULT_OPENAI_MODELS;
function normalizeCliAnthropicUsage(u) {
  if (!u || typeof u !== "object" || Array.isArray(u)) return null;
  return {
    inputTokens: Number(u.input_tokens ?? u.inputTokens ?? 0),
    outputTokens: Number(u.output_tokens ?? u.outputTokens ?? 0),
    cachedTokens: Number((u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cachedTokens ?? 0))
  };
}
var MAX_TIMER_MS = 2147483647;
function sanitizeProviderEnv(envSource = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(envSource ?? {})) {
    if (k === "__adlcCliSpawn" || typeof v !== "string" || k === "ADLC_MANIFEST_KEY" || k === "ADLC_MANIFEST_PRIVATE_KEY" || k === "ADLC_SIGNING_KEY" || k.startsWith("ADLC_ADMIN_")) {
      continue;
    }
    env[k] = v;
  }
  if (!env.HOME && process.env.HOME) env.HOME = process.env.HOME;
  if (!env.PATH && process.env.PATH) env.PATH = process.env.PATH;
  return env;
}
function runCliCommand(bin, args, input, opts = {}) {
  const envSource = opts.env ?? process.env;
  const effectiveNodeEnv = Object.prototype.hasOwnProperty.call(envSource, "NODE_ENV") ? envSource.NODE_ENV : process.env.NODE_ENV;
  const isTest = effectiveNodeEnv === "test";
  const spawnFn = isTest && typeof envSource.__adlcCliSpawn === "function" ? envSource.__adlcCliSpawn : spawn;
  const env = sanitizeProviderEnv(envSource);
  const rawTimeoutMs = Number.isFinite(opts?.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 12e4;
  const timeoutMs = Math.min(rawTimeoutMs, MAX_TIMER_MS);
  const isolatedCwd = mkdtempSync(join4(tmpdir(), "adlc-cli-cwd-"));
  const cleanupCwd = () => {
    try {
      rmSync(isolatedCwd, { recursive: true, force: true });
    } catch {
    }
  };
  return new Promise((resolve3, reject) => {
    let child;
    try {
      child = spawnFn(bin, args, {
        shell: false,
        cwd: isolatedCwd,
        stdio: ["pipe", "pipe", "pipe"],
        env
      });
    } catch (err) {
      cleanupCwd();
      return reject(err);
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {
      }
      cleanupCwd();
      reject(new Error(`Process timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    try {
      child.stdout.on("data", (d) => {
        stdout += outDecoder.write(d);
      });
      child.stderr.on("data", (d) => {
        stderr += errDecoder.write(d);
      });
      child.stdin.on("error", () => {
      });
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupCwd();
        reject(err);
      });
      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanupCwd();
        stdout += outDecoder.end();
        stderr += errDecoder.end();
        if (code !== 0) {
          return reject(new Error(`Process exited with code ${code ?? signal}: ${stderr || stdout}`));
        }
        resolve3(stdout);
      });
      child.stdin.end(input);
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        try {
          child.kill("SIGKILL");
        } catch {
        }
        cleanupCwd();
        reject(err);
      }
    }
  });
}
async function claudeCliSend(apiKey, model, system, prompt, opts = {}) {
  const bin = apiKey === "1" || apiKey === "true" ? "claude" : apiKey;
  const args = ["--print", "--output-format", "json", "--tools", "", "--model", model];
  const input = system ? `${system}

---

${prompt}` : prompt;
  const stdout = await runCliCommand(bin, args, input, opts);
  try {
    const data = JSON.parse(stdout);
    if (data && typeof data === "object" && !Array.isArray(data) && typeof data.result === "string") {
      return {
        text: data.result,
        usage: normalizeCliAnthropicUsage(data.usage)
      };
    }
  } catch {
  }
  return { text: stdout, usage: null };
}
async function codexCliSend(apiKey, model, system, prompt, opts = {}) {
  const bin = apiKey === "1" || apiKey === "true" ? "codex" : apiKey;
  const args = ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-m", model, "-"];
  const input = system ? `${system}

---

${prompt}` : prompt;
  const stdout = await runCliCommand(bin, args, input, opts);
  return { text: stdout, usage: null };
}

// packages/core/lib/llm-agy.mjs
import { spawn as spawn2 } from "node:child_process";
import { StringDecoder as StringDecoder2 } from "node:string_decoder";
var DEFAULT_HTTP_TIMEOUT_MS = 3e5;
var MAX_TIMEOUT_MS = 2147483647;
function isAgyTimeout(out) {
  const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const last = lines.at(-1) ?? "";
  return /^Error: timed out waiting for response\.?$/.test(last) && out.length < 200;
}
function parseAgyTimeoutMs(spec = "300s") {
  const m = String(spec).trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m)?$/i);
  if (!m) return DEFAULT_HTTP_TIMEOUT_MS;
  const val = Number(m[1]);
  if (!Number.isFinite(val)) return MAX_TIMEOUT_MS;
  const unit = (m[2] ?? "s").toLowerCase();
  const mult = unit === "ms" ? 1 : unit === "m" ? 6e4 : 1e3;
  const ms = Math.round(val * mult);
  if (!Number.isFinite(ms)) return MAX_TIMEOUT_MS;
  return Math.min(Math.max(1, ms), MAX_TIMEOUT_MS);
}
function agySend({ apiKey, model, system, prompt, timeoutMs }, env = process.env) {
  const bin = apiKey === "1" || apiKey === "true" ? "agy" : apiKey;
  const timeoutSpec = env.ADLC_AGY_TIMEOUT ?? "300s";
  const args = ["--print", "--print-timeout", timeoutSpec, "--model", model];
  if (env.ADLC_AGY_SANDBOX === "1") args.push("--sandbox");
  const input = system ? `${system}

---

${prompt}` : prompt;
  const rawHostTimeoutMs = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : parseAgyTimeoutMs(timeoutSpec) + 5e3;
  const hostTimeoutMs = Math.min(Math.max(1, Math.round(rawHostTimeoutMs)), MAX_TIMEOUT_MS);
  const effectiveNodeEnv = env && Object.prototype.hasOwnProperty.call(env, "NODE_ENV") ? env.NODE_ENV : process.env.NODE_ENV;
  const isTest = effectiveNodeEnv === "test";
  const spawnFn = isTest && typeof env?.__adlcCliSpawn === "function" ? env.__adlcCliSpawn : spawn2;
  return new Promise((resolve3, reject) => {
    let p;
    try {
      p = spawnFn(bin, args, { stdio: "pipe", env: sanitizeProviderEnv(env) });
    } catch (e) {
      return reject(new Error(`agy spawn failed: ${e.message}`));
    }
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        p.kill("SIGKILL");
      } catch {
      }
      reject(new Error("agy: timed out waiting for response"));
    }, hostTimeoutMs);
    const outDecoder = new StringDecoder2("utf8");
    const errDecoder = new StringDecoder2("utf8");
    try {
      p.stdout.on("data", (d) => out += outDecoder.write(d));
      p.stderr.on("data", (d) => err += errDecoder.write(d));
      p.on("error", (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`agy spawn failed: ${e.message}`));
      });
      let stdinError = null;
      p.stdin.on("error", (e) => {
        stdinError = e;
      });
      p.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        out += outDecoder.end();
        err += errDecoder.end();
        if (code !== 0) return reject(new Error(`agy exit ${code}: ${(err || out).slice(-400)}`));
        if (stdinError) return reject(new Error(`agy did not read the full prompt: ${stdinError.message}`));
        if (isAgyTimeout(out)) {
          return reject(new Error("agy: timed out waiting for response"));
        }
        resolve3({ text: out.trimEnd(), usage: null });
      });
      p.stdin.end(input);
    } catch (e) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        try {
          p.kill("SIGKILL");
        } catch {
        }
        reject(e);
      }
    }
  });
}

// packages/core/lib/model-family.mjs
var AMBIGUOUS_ROUTERS = /* @__PURE__ */ new Set(["agy", "antigravity", "jetski"]);
var MAX_AMBIGUOUS_ROUTER_LEN = 0;
for (const r of AMBIGUOUS_ROUTERS) {
  if (r.length + 4 > MAX_AMBIGUOUS_ROUTER_LEN) MAX_AMBIGUOUS_ROUTER_LEN = r.length + 4;
}

// packages/core/lib/llm.mjs
var MAX_HTTP_TIMEOUT_MS = 2147483647;
function resolveHttpTimeoutMs(timeoutMs, env = process.env) {
  if (typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.min(Math.max(1, Math.round(timeoutMs)), MAX_HTTP_TIMEOUT_MS);
  }
  const fromEnv = Number(env?.ADLC_HTTP_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) {
    return Math.min(Math.max(1, Math.round(fromEnv)), MAX_HTTP_TIMEOUT_MS);
  }
  return DEFAULT_HTTP_TIMEOUT_MS;
}
function usageFromAnthropic(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    inputTokens: raw.input_tokens ?? 0,
    outputTokens: raw.output_tokens ?? 0,
    cachedTokens: (raw.cache_read_input_tokens ?? 0) + (raw.cache_creation_input_tokens ?? 0)
  };
}
function usageFromOpenAI(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    inputTokens: raw.prompt_tokens ?? 0,
    outputTokens: raw.completion_tokens ?? 0,
    cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? 0
  };
}
function usageFromGemini(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    inputTokens: raw.promptTokenCount ?? 0,
    outputTokens: (raw.candidatesTokenCount ?? 0) + (raw.thoughtsTokenCount ?? 0),
    cachedTokens: raw.cachedContentTokenCount ?? 0
  };
}
var PROVIDERS = [
  {
    name: "anthropic",
    envKey: "ANTHROPIC_API_KEY",
    models: DEFAULT_PROVIDER_MODELS.anthropic,
    async send({ apiKey, model, system, prompt, maxTokens, cacheable, timeoutMs }, env = process.env) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          ...system ? { system: cacheable ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] : system } : {},
          messages: [{
            role: "user",
            content: cacheable ? [{ type: "text", text: prompt, cache_control: { type: "ephemeral" } }] : prompt
          }]
        })
      });
      if (!res.ok) throw new Error(`anthropic ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = (data.content ?? []).map((b) => b.text ?? "").join("");
      return { text, usage: usageFromAnthropic(data.usage) };
    }
  },
  {
    name: "openai",
    envKey: "OPENAI_API_KEY",
    models: DEFAULT_PROVIDER_MODELS.openai,
    async send({ apiKey, model, system, prompt, maxTokens, timeoutMs }, env = process.env) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          max_completion_tokens: maxTokens,
          messages: [
            ...system ? [{ role: "system", content: system }] : [],
            { role: "user", content: prompt }
          ]
        })
      });
      if (!res.ok) throw new Error(`openai ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = data.choices?.[0]?.message?.content ?? "";
      return { text, usage: usageFromOpenAI(data.usage) };
    }
  },
  {
    name: "gemini",
    envKey: "GEMINI_API_KEY",
    models: DEFAULT_PROVIDER_MODELS.gemini,
    async send({ apiKey, model, system, prompt, maxTokens, timeoutMs }, env = process.env) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const res = await fetch(url, {
        method: "POST",
        signal: AbortSignal.timeout(resolveHttpTimeoutMs(timeoutMs, env)),
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          ...system ? { systemInstruction: { parts: [{ text: system }] } } : {},
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens }
        })
      });
      if (!res.ok) throw new Error(`gemini ${res.status}: ${await res.text()}`);
      const data = await res.json();
      const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
      return { text, usage: usageFromGemini(data.usageMetadata) };
    }
  },
  {
    name: "agy",
    envKey: "ADLC_AGY",
    isCli: true,
    models: DEFAULT_PROVIDER_MODELS.agy,
    send: agySend
  }
];
var CLI_PROVIDERS = [
  {
    name: "claude-cli",
    envKey: "ADLC_CLAUDE_CLI",
    isCli: true,
    models: CLAUDE_CLI_MODELS,
    send: ({ apiKey, model, system, prompt, timeoutMs }, env = process.env) => claudeCliSend(apiKey, model, system, prompt, { timeoutMs, env })
  },
  {
    name: "codex-cli",
    envKey: "ADLC_CODEX_CLI",
    isCli: true,
    models: CODEX_CLI_MODELS,
    send: ({ apiKey, model, system, prompt, timeoutMs }, env = process.env) => codexCliSend(apiKey, model, system, prompt, { timeoutMs, env })
  }
];
var ALL_PROVIDERS = [...PROVIDERS, ...CLI_PROVIDERS];
var PROVIDER_NAMES = PROVIDERS.map((p) => p.name);
var CLI_PROVIDER_NAMES = Object.freeze(ALL_PROVIDERS.filter((p) => p.isCli).map((p) => p.name));

// packages/core/lib/trust-roots.mjs
var TRUST_ROOT_CATEGORIES = Object.freeze([
  "immutableDefaults",
  "repoTrustRoots",
  "inSessionTrustRoots",
  "crossModelFiles",
  "crossModelPrefixes",
  "ciControlPrefixes",
  "policyPrefixes",
  "producerPrefixes"
]);
var TRUST_ROOTS = Object.freeze({
  immutableDefaults: Object.freeze([
    ".adlc/config.json",
    ".adlc/admin.pub",
    ".adlc/tickets/.store.json",
    ".gitattributes",
    ".github/workflows/adlc-rails-guard.yml",
    "CODEOWNERS",
    ".github/CODEOWNERS",
    "docs/CODEOWNERS",
    "docs/ci/rails-guard.yml",
    "scripts/rails-guard-ci.mjs",
    "packages/core/trust-roots.json",
    "packages/core/lib/trust-roots.mjs",
    "packages/rails-guard/lib/ci/**",
    "packages/rails-guard/lib/**",
    "packages/rails-guard/bin/rails-guard-ci.mjs",
    "packages/rails-guard/lib/trust-root-authorization.mjs",
    "packages/rails-guard/bin/rails-guard.mjs"
  ]),
  repoTrustRoots: Object.freeze([
    ".github/workflows/ci.yml",
    ".github/workflows/cross-model-gate.yml",
    "scripts/check-reviewer-directed-comments.mjs",
    "scripts/test/check-reviewer-directed-comments.test.mjs",
    "scripts/toolkit-floor.json",
    "scripts/toolkit-floor-check.mjs",
    "scripts/test/toolkit-floor.test.mjs",
    "scripts/preflight.mjs",
    "scripts/test/preflight.test.mjs",
    "package.json",
    ".npmrc",
    "scripts/test/tmp-fixture-boundary.test.mjs"
  ]),
  inSessionTrustRoots: Object.freeze([
    ".adlc",
    ".adlc/**",
    ".adlc/tickets",
    ".adlc/tickets.json",
    ".adlc/tickets/.store.json",
    ".adlc/tickets/**",
    ".adlc/current-ticket.json",
    ".adlc/manifest.jsonl",
    ".adlc/manifest.d",
    ".adlc/manifest.d/**",
    ".adlc/admin.pub",
    ".adlc/config.json",
    ".adlc/sessions.json",
    ".adlc/sessions.lock",
    ".adlc/sessions.lock/**",
    ".adlc/session-ledger.jsonl",
    ".adlc/session-ledger.jsonl*",
    ".adlc/.session-secret",
    ".adlc/.session-secret*",
    ".gitattributes",
    ".booster",
    ".booster/**",
    ".env.local",
    ".env.local*"
  ]),
  crossModelFiles: Object.freeze([
    "scripts/rails-guard-ci.mjs",
    "docs/ci/rails-guard.yml",
    "scripts/test/rails-guard-workflow-hashes.json",
    "package.json",
    ".npmrc",
    "package-lock.json",
    ".gitignore",
    ".gitattributes",
    ".adlc/admin.pub",
    ".adlc/config.json",
    "scripts/check-reviewer-directed-comments.mjs",
    "scripts/test/check-reviewer-directed-comments.test.mjs",
    "scripts/toolkit-floor.json",
    "scripts/toolkit-floor-check.mjs",
    "scripts/test/toolkit-floor.test.mjs",
    "scripts/preflight.mjs",
    "scripts/test/preflight.test.mjs",
    "CODEOWNERS",
    ".github/CODEOWNERS",
    "docs/CODEOWNERS",
    "scripts/test/tmp-fixture-boundary.test.mjs",
    "plugins/adlc-cursor/rails-checker.mjs",
    "plugins/adlc-cursor/constants.mjs",
    "plugins/adlc-cursor/hooks.json",
    "plugins/adlc-opencode/rails-checker.mjs",
    "plugins/adlc-opencode/index.mjs",
    "plugins/adlc-opencode/gate-bins.mjs",
    "plugins/adlc-pi/index.ts",
    "plugins/adlc-gemini/constants.mjs",
    "plugins/adlc-gemini/hooks.json",
    "scripts/mutation-gate.mjs",
    "scripts/run-tests.mjs",
    "scripts/preflight-fast.mjs",
    "scripts/build-hooks.mjs",
    "scripts/build-cursor-mcp.mjs",
    "scripts/scan-findings-ledger.mjs",
    "scripts/guard-findings-ledger-append-only.mjs",
    "scripts/run-lesson-checks.mjs",
    "packages/lesson-foundry/bin/ledger-guard.mjs",
    "packages/lesson-foundry/lib/ledger-guard.mjs",
    "scripts/gate-liveness.mjs",
    "docs/ci/required-gates.json"
  ]),
  crossModelPrefixes: Object.freeze([
    "packages/rails-guard/",
    "packages/prosecute/",
    "packages/gate-manifest/",
    "packages/build-gate/",
    "packages/core/",
    "packages/tickets/",
    "packages/hollow-test/",
    "packages/hook-engine/",
    "plugins/adlc-pi/lib/",
    "plugins/adlc-opencode/lib/",
    "plugins/adlc-claude-code/hooks/",
    "plugins/adlc-claude-code/lib/",
    "plugins/adlc-claude-code/mcp/",
    "plugins/adlc-codex/hooks/",
    "plugins/adlc-codex/lib/",
    "plugins/adlc-codex/mcp/",
    "plugins/adlc-copilot/hooks/",
    "plugins/adlc-copilot/lib/",
    "plugins/adlc-copilot/mcp/",
    "plugins/adlc-cursor/hooks/",
    "plugins/adlc-cursor/lib/",
    "plugins/adlc-cursor/bin/",
    "plugins/adlc-gemini/hooks/",
    "plugins/adlc-gemini/bin/",
    "plugins/adlc-herdr/lib/",
    "plugins/adlc-herdr/bin/"
  ]),
  ciControlPrefixes: Object.freeze([
    ".github/workflows/",
    ".github/actions/"
  ]),
  policyPrefixes: Object.freeze([
    ".adlc/lessons/",
    ".adlc/lenses/",
    "docs/review-lenses/",
    "skills/"
  ]),
  producerPrefixes: Object.freeze([
    "packages/ticket-prune/",
    "packages/ticket-sync/",
    "packages/fleet/lib/ticket-prune/",
    "packages/fleet/lib/ticket-sync/",
    "packages/fleet/bin/ticket-prune.mjs",
    "packages/fleet/bin/ticket-sync.mjs"
  ])
});
var TRUST_ROOT_CATEGORY_SET = new Set(TRUST_ROOT_CATEGORIES);

// packages/tickets/lib/constants.mjs
var ACTIVE_MANIFEST2 = Object.freeze({ format: "adlc-ticket-directory", version: 1 });
var ARCHIVE_MANIFEST = Object.freeze({ format: "adlc-ticket-archive", version: 1 });

// packages/core/lib/secret-shapes.mjs
var INLINE_ASSIGNMENT = /\b((?:[A-Za-z0-9_]{0,48}_)?(?:api[-_]?key|secret|passwd|password|token|access[-_]?key|manifest[-_]?key|private[-_]?key|signing[-_]?key|admin[-_]?key)\b(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)[^\s"'\\]{8,}/i;
var SECRET_PATTERNS = [
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key id"],
  [/\bASIA[0-9A-Z]{16}\b/, "an AWS temporary access key id"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/, "a GitHub token"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/, "a GitHub fine-grained token"],
  [/\bglpat-[A-Za-z0-9_-]{20,}\b/, "a GitLab token"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}\b/, "an Anthropic API key"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/, "an OpenAI API key"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, "a Slack token"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "a Google API key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key block"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/i, "a bearer token"],
  [INLINE_ASSIGNMENT, "an inline credential assignment"],
  [/\bed25519-priv:[A-Za-z0-9+/_-]{16,}={0,2}/i, "an ADLC Ed25519 private key"],
  [/\beyJ[A-Za-z0-9_-]{10,256}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/, "a JWT"]
];

// packages/core/lib/js-lexer.mjs
var REGEX_PRECEDING_KEYWORDS = /* @__PURE__ */ new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "yield",
  "await",
  "new",
  "else",
  "do",
  "default"
]);
var CONTROL_FLOW_PAREN_KEYWORDS = /* @__PURE__ */ new Set(["if", "while", "for", "with"]);
function blankPreservingNewlines(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code === 10 || code === 13 ? text[i] : " ";
  }
  return out;
}
function advancePos(src, from, to, pos) {
  for (let k = from; k < to; k += 1) {
    if (src.charCodeAt(k) === 10) {
      pos.line += 1;
      pos.col = 1;
    } else pos.col += 1;
  }
}
function isWhitespace(ch) {
  return ch !== "" && (/\s/.test(ch) || ch === "\uFEFF");
}
function isIdentStart(ch) {
  if (!ch || isWhitespace(ch)) return false;
  const code = ch.charCodeAt(0);
  return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95 || code === 36 || code >= 128;
}
function isIdentPart(ch) {
  if (!ch || isWhitespace(ch)) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57 || code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95 || code === 36 || code >= 128;
}
function isDigit(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}
function scanRegexEnd(src, start, cache) {
  if (cache.lineEnd !== -1 && start >= cache.lineEnd) {
    cache.failedOut.clear();
    cache.failedIn.clear();
    cache.lineEnd = -1;
  }
  let j = start + 1;
  let inClass = false;
  let stopAt = -1;
  while (j < src.length) {
    if (cache.lineEnd !== -1 && (inClass ? cache.failedIn : cache.failedOut).has(j)) {
      stopAt = j;
      break;
    }
    const ch = src[j];
    if (ch === "\n" || ch === "\r") {
      stopAt = j;
      break;
    }
    if (ch === "\\") {
      if (j + 1 >= src.length || src[j + 1] === "\n" || src[j + 1] === "\r") {
        stopAt = Math.min(j + 1, src.length);
        break;
      }
      j += 2;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      j += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      j += 1;
      continue;
    }
    if (ch === "/") {
      const bodyEnd = j;
      j += 1;
      while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
      return { bodyEnd, end: j };
    }
    j += 1;
  }
  if (stopAt === -1) stopAt = src.length;
  if (cache.lineEnd === -1) {
    if (!cache.failedOut) {
      cache.failedOut = /* @__PURE__ */ new Set();
      cache.failedIn = /* @__PURE__ */ new Set();
    }
    cache.lineEnd = stopAt;
  }
  let k = start + 1;
  let kInClass = false;
  while (k < stopAt) {
    const set = kInClass ? cache.failedIn : cache.failedOut;
    if (set.has(k)) break;
    set.add(k);
    const ch = src[k];
    if (ch === "\\") {
      k += 2;
      continue;
    }
    if (kInClass) {
      if (ch === "]") kInClass = false;
      k += 1;
      continue;
    }
    if (ch === "[") {
      kInClass = true;
      k += 1;
      continue;
    }
    k += 1;
  }
  return null;
}
function scanJsLexemes(source) {
  const src = String(source ?? "");
  const len = src.length;
  const spans = [];
  const comments = [];
  const codeParts = [];
  const commentFreeParts = [];
  const pos = { line: 1, col: 1 };
  let unterminated = false;
  let codeStart = -1;
  let canStartRegex = true;
  let lastSig = "";
  let afterDot = false;
  let sawNewline = false;
  let lastWord = "";
  const parenStack = [];
  const templateBraceStack = [];
  const regexCache = { lineEnd: -1, failedOut: null, failedIn: null };
  const setToken = (regex, sig, dot = false, word = "") => {
    canStartRegex = regex;
    lastSig = sig;
    afterDot = dot;
    sawNewline = false;
    lastWord = word;
  };
  const pushSpan = (kind, start, end, codeText, commentFreeText) => {
    if (end <= start) return;
    const startLine = pos.line;
    const startCol = pos.col;
    advancePos(src, start, end, pos);
    const span = {
      kind,
      start,
      end,
      startLine,
      startCol,
      endLine: pos.line,
      endCol: pos.col,
      text: src.slice(start, end)
    };
    spans.push(span);
    if (kind === "line-comment" || kind === "block-comment") comments.push(span);
    codeParts.push(codeText);
    commentFreeParts.push(commentFreeText);
  };
  const flushCode = (end) => {
    if (codeStart !== -1 && end > codeStart) {
      const slice = src.slice(codeStart, end);
      pushSpan("code", codeStart, end, slice, slice);
    }
    codeStart = -1;
  };
  const markCode = (idx) => {
    if (codeStart === -1) codeStart = idx;
  };
  const scanTemplateChunk = (startIdx, openedWithBacktick) => {
    const innerStart = openedWithBacktick ? startIdx + 1 : startIdx;
    const lead = openedWithBacktick ? "`" : "";
    let j = innerStart;
    while (j < len) {
      const ch = src[j];
      if (ch === "\\") {
        if (j + 1 >= len) {
          unterminated = true;
          j = len;
          break;
        }
        j += 2;
        continue;
      }
      if (ch === "`") {
        const end = j + 1;
        const masked2 = lead + blankPreservingNewlines(src.slice(innerStart, j)) + "`";
        pushSpan("template", startIdx, end, masked2, masked2);
        setToken(false, "`");
        return end;
      }
      if (ch === "$" && src[j + 1] === "{") {
        if (j > startIdx) {
          const masked2 = lead + blankPreservingNewlines(src.slice(innerStart, j));
          pushSpan("template", startIdx, j, masked2, masked2);
        }
        pushSpan("code", j, j + 2, "${", "${");
        templateBraceStack.push(0);
        setToken(true, "{");
        return j + 2;
      }
      j += 1;
    }
    unterminated = true;
    const masked = lead + blankPreservingNewlines(src.slice(innerStart, len));
    pushSpan("template", startIdx, len, masked, masked);
    return len;
  };
  let i = 0;
  if (len >= 2 && src[0] === "#" && src[1] === "!") {
    const nl = src.indexOf("\n");
    const end = nl === -1 ? len : nl;
    const masked = blankPreservingNewlines(src.slice(0, end));
    pushSpan("line-comment", 0, end, masked, masked);
    i = end;
  }
  while (i < len) {
    const ch = src[i];
    const next = src[i + 1] ?? "";
    if (isWhitespace(ch)) {
      markCode(i);
      if (ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029") sawNewline = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      flushCode(i);
      const nl = src.indexOf("\n", i + 2);
      const end = nl === -1 ? len : nl;
      const masked = blankPreservingNewlines(src.slice(i, end));
      pushSpan("line-comment", i, end, masked, masked);
      i = end;
      continue;
    }
    if (ch === "/" && next === "*") {
      flushCode(i);
      const close = src.indexOf("*/", i + 2);
      const end = close === -1 ? len : close + 2;
      if (close === -1) unterminated = true;
      const raw = src.slice(i, end);
      if (raw.includes("\n")) sawNewline = true;
      const masked = blankPreservingNewlines(raw);
      pushSpan("block-comment", i, end, masked, masked);
      i = end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      flushCode(i);
      let j = i + 1;
      let closed = false;
      while (j < len) {
        const c = src[j];
        if (c === "\\") {
          if (j + 1 >= len) {
            unterminated = true;
            j = len;
            break;
          }
          j += src[j + 1] === "\r" && src[j + 2] === "\n" ? 3 : 2;
          continue;
        }
        if (c === "\n") {
          unterminated = true;
          break;
        }
        if (c === ch) {
          closed = true;
          j += 1;
          break;
        }
        j += 1;
      }
      if (!closed) unterminated = true;
      const raw = src.slice(i, j);
      const codeText = ch + blankPreservingNewlines(raw.slice(1, closed ? -1 : void 0)) + (closed ? ch : "");
      pushSpan("string", i, j, codeText, raw);
      setToken(false, ch);
      i = j;
      continue;
    }
    if (ch === "`") {
      flushCode(i);
      i = scanTemplateChunk(i, true);
      continue;
    }
    if (templateBraceStack.length > 0 && (ch === "{" || ch === "}")) {
      markCode(i);
      if (ch === "{") {
        templateBraceStack[templateBraceStack.length - 1] += 1;
        setToken(true, "{");
        i += 1;
        continue;
      }
      const top = templateBraceStack[templateBraceStack.length - 1];
      if (top === 0) {
        templateBraceStack.pop();
        flushCode(i + 1);
        i = scanTemplateChunk(i + 1, false);
        continue;
      }
      templateBraceStack[templateBraceStack.length - 1] = top - 1;
      setToken(true, "}");
      i += 1;
      continue;
    }
    if (ch === "/") {
      const isJsxClosingTag = lastSig === "<" && (next === ">" || /^[A-Za-z_$][\w$.:-]*\s*>/.test(src.slice(i + 1, i + 64)));
      const isJsxSelfClose = next === ">" && lastSig === "}";
      if (canStartRegex && !isJsxClosingTag && !isJsxSelfClose) {
        const re = scanRegexEnd(src, i, regexCache);
        if (re !== null) {
          flushCode(i);
          const masked = "/" + " ".repeat(re.bodyEnd - (i + 1)) + src.slice(re.bodyEnd, re.end);
          pushSpan("regex", i, re.end, masked, masked);
          setToken(false, "/");
          i = re.end;
          continue;
        }
      }
      markCode(i);
      setToken(true, "/");
      i += 1;
      continue;
    }
    if (ch === "#" && isIdentStart(next)) {
      markCode(i);
      let j = i + 2;
      while (j < len && isIdentPart(src[j])) j += 1;
      setToken(false, "id");
      i = j;
      continue;
    }
    if (isIdentStart(ch)) {
      markCode(i);
      let j = i + 1;
      while (j < len && isIdentPart(src[j])) j += 1;
      const word = src.slice(i, j);
      const nextWord = afterDot ? "" : word === "await" && lastWord === "for" ? "for" : word;
      const inForHeader = parenStack.length > 0 && parenStack[parenStack.length - 1] === "for";
      const isRegexKw = REGEX_PRECEDING_KEYWORDS.has(word) || word === "of" && inForHeader;
      setToken(!afterDot && isRegexKw, "id", false, nextWord);
      i = j;
      continue;
    }
    if (isDigit(ch) || ch === "." && isDigit(next)) {
      markCode(i);
      const isRadixLiteral = ch === "0" && (next === "x" || next === "X" || next === "b" || next === "B" || next === "o" || next === "O");
      let j = i + 1;
      while (j < len) {
        const c = src[j];
        if (isIdentPart(c) || c === ".") {
          j += 1;
          continue;
        }
        if (!isRadixLiteral && (c === "+" || c === "-") && (src[j - 1] === "e" || src[j - 1] === "E")) {
          j += 1;
          continue;
        }
        break;
      }
      setToken(false, "num");
      i = j;
      continue;
    }
    markCode(i);
    if (ch === "+" && next === "+" || ch === "-" && next === "-") {
      afterDot = false;
      sawNewline = false;
      lastWord = "";
      i += 2;
      continue;
    }
    if (ch === "!" && next === "=") {
      setToken(true, "=");
      i += 2;
      continue;
    }
    if (ch === "!") {
      setToken(canStartRegex || sawNewline, "!");
      i += 1;
      continue;
    }
    if (ch === "." && next === "." && src[i + 2] === ".") {
      setToken(true, "...");
      i += 3;
      continue;
    }
    if (ch === "?" && next === "." && !isDigit(src[i + 2] ?? "")) {
      setToken(false, ".", true);
      i += 2;
      continue;
    }
    if (ch === ".") {
      setToken(false, ".", true);
      i += 1;
      continue;
    }
    if (ch === "#") {
      setToken(false, "#", true);
      i += 1;
      continue;
    }
    if (ch === "(") {
      const parenKind = lastWord === "for" ? "for" : CONTROL_FLOW_PAREN_KEYWORDS.has(lastWord) ? "ctrl" : "";
      parenStack.push(parenKind);
      setToken(true, "(");
      i += 1;
      continue;
    }
    if (ch === ")") {
      const closedKind = parenStack.pop();
      setToken(closedKind === "for" || closedKind === "ctrl", ")");
      i += 1;
      continue;
    }
    if (ch === "]") {
      setToken(false, "]");
      i += 1;
      continue;
    }
    setToken(true, ch);
    i += 1;
  }
  flushCode(len);
  if (templateBraceStack.length > 0) unterminated = true;
  const codeMask = codeParts.join("");
  const commentFreeMask = commentFreeParts.join("");
  return {
    spans,
    comments,
    codeMask,
    codeLines: codeMask.split("\n"),
    commentFreeMask,
    commentFreeLines: commentFreeMask.split("\n"),
    unterminated
  };
}

// packages/core/lib/git.mjs
var GIT_MAX_BUFFER = 64 * 1024 * 1024;

// packages/tickets/lib/help.mjs
var SYNC_CATEGORIES = Object.freeze([
  "feature",
  "bug",
  "bugfix",
  "refactor",
  "docs",
  "chore",
  "test",
  "spec",
  "contract",
  "architecture"
]);
var TICKET_FIELDS = [
  {
    name: "id",
    type: "string",
    required: false,
    summary: "Ticket id. Omit it on create and the store mints a ULID (T-01K...); supply one only to keep an existing T<n> id.",
    schema: { type: "string", minLength: 1 }
  },
  {
    name: "title",
    type: "string",
    required: true,
    summary: "One imperative line naming the work.",
    schema: { type: "string", minLength: 1 }
  },
  {
    name: "body",
    type: "string",
    required: false,
    summary: "The self-contained ticket text: what to build, the acceptance criteria, and the concrete command that verifies each one. A fresh agent sees only this \u2014 never the conversation that produced it. coldstart audits it for gaps.",
    schema: {}
    // unpoliced by validateTicket — see the `schema` note below
  },
  {
    name: "category",
    type: "string",
    required: false,
    // The store accepts any string, so the schema must too — but ticket-sync's
    // rich validator pins an enum, and a category outside it round-trips to a
    // remote provider and then fails closed on the next sync. Name the set here
    // so the choice is made once, at authoring time.
    summary: "Routing hint, not a free-form label. model-router sends contract, spec, and architecture to a frontier model and routes the rest from empirical priors. Keep to the set ticket-sync accepts or a synced ticket cannot converge: feature, bug, bugfix, refactor, docs, chore, test, spec, contract, architecture.",
    schema: {}
    // unpoliced by validateTicket — see the `schema` note below
  },
  {
    name: "duration",
    type: "number > 0",
    required: false,
    summary: "Positive number (number > 0) giving the relative build-time estimate used to order the ticket DAG. Defaults to 1.",
    schema: { type: "number", exclusiveMinimum: 0 }
  },
  {
    name: "budget",
    type: "number > 0",
    required: false,
    // NOT constrained in the schema: the store does not police budget, and
    // model-router ignores a non-positive or non-numeric one rather than
    // rejecting it. Pinning it here would narrow v1 under an unchanged $id and
    // make the published schema reject stores that load fine.
    summary: "Optional token ceiling. model-router and flail-detector honour a positive number and ignore anything else; the store does not validate it. Omit it to take the tier default.",
    schema: {}
  },
  {
    name: "scope",
    type: "string[]",
    required: false,
    summary: "Path globs this ticket may touch, e.g. src/auth/**.",
    schema: { type: "array", items: { type: "string" } }
  },
  {
    name: "rails",
    type: "string[]",
    required: false,
    summary: "Path globs frozen for the duration of the build; rails-guard denies edits to them. Each rail must match at least one file in the repository when it is added, or the write is refused (RAIL_MATCHES_NOTHING). Narrowing rails, widening scope, or changing `completed` on an existing ticket requires `--authorize` (see `adlc ticket update --help`); `ADLC_RAILS_BYPASS` governs only the `rails-guard` hook/CLI check on direct store-path edits, not `adlc ticket` writes.",
    schema: { type: "array", items: { type: "string" } }
  },
  {
    name: "completed",
    type: "boolean",
    required: false,
    // Written by planComplete, not by an author — but it lives on a stored
    // ticket, so an update rebuilt from this table without it silently retires
    // the flag and downstream tooling schedules the work again.
    summary: "Lifecycle state, set by `adlc ticket complete` rather than authored by hand. It is part of the stored document, so an update that omits it REMOVES it \u2014 build updates from `show <id> --json`, not from scratch.",
    schema: {}
  },
  {
    name: "edges",
    type: 'array of "to" objects',
    required: false,
    summary: 'Array of edge objects (each with a non-empty string "to" id) giving ordering constraints, prerequisite to dependent: this ticket completes before `to` (an edge with "to": "TX" on THIS ticket means this ticket must complete before TX \u2014 so making this ticket depend on an existing one is an edge added to that existing ticket, never a reversed edge here). An edge may also carry "contract": a path to the interface it guarantees TX can consume, which is what lets the two be built in parallel; ticket-sync recognizes it and nothing else on an edge.',
    schema: {
      type: "array",
      items: {
        type: "object",
        required: ["to"],
        properties: {
          to: { type: "string", minLength: 1, description: "Id of the dependent ticket (this ticket completes before `to`, which must not start before this one completes)." },
          // Unconstrained for the same reason as body/category: validateTicket
          // checks only that an edge carries a string `to`.
          contract: { description: "Path to the interface this edge guarantees the dependent ticket can consume." }
        },
        additionalProperties: true
      }
    }
  }
];
var FIELD_INDENT = "  ";
function wrap(text, width, indent) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > width) {
      lines.push(indent + line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(indent + line);
  return lines;
}
function fieldTable() {
  const width = Math.max(...TICKET_FIELDS.map((field) => field.name.length));
  const body = FIELD_INDENT.repeat(3);
  const lines = [];
  for (const field of TICKET_FIELDS) {
    lines.push(`${FIELD_INDENT}${field.name.padEnd(width)}  ${field.type}${field.required ? " (required)" : ""}`);
    lines.push(...wrap(field.summary, 92 - body.length, body));
  }
  return lines;
}
var INPUT_DOCUMENT = [
  "Input document (--input <path> or - for stdin; see `adlc ticket schema`):",
  "",
  ...fieldTable(),
  "",
  "Unknown fields are preserved as-is; the store never strips them."
];

// packages/tickets/lib/manifest-ed25519-cutover.mjs
var CHECKPOINT_LINE1_LIMIT_BYTES = 48 * 1024;

// packages/tickets/lib/generated-glob-match.mjs
var SLASH2 = "/".charCodeAt(0);

// packages/tickets/lib/manifest-rails.mjs
var MANIFEST_BASENAMES = Object.freeze(["package.json", "plugin.json", "marketplace.json"]);

// packages/tickets/lib/rail-existence.mjs
var GIT_MAX_BUFFER2 = 256 * 1024 * 1024;

// packages/tickets/lib/rail-index.mjs
var MAX_INDEX_BYTES = 1024 * 1024;

// packages/tickets/lib/prompt.mjs
import { createInterface } from "node:readline/promises";

// packages/tickets/lib/manifest-compact-plan.mjs
var LINE1_BUDGET_BYTES = 48 * 1024;

// packages/tickets/lib/stores/git-tree.mjs
var MAX_BUFFER = 64 * 1024 * 1024;

// packages/core/lib/glob.mjs
var SLASH3 = "/".charCodeAt(0);
function globMatch3(pattern, path) {
  const tokens = pattern.split(/(\*\*\/|\*\*|\*)/).filter((part) => part !== "");
  let reach = new Uint8Array(path.length + 1);
  const end = reach.length - 1;
  reach[0] = 1;
  for (const token of tokens) {
    const next = new Uint8Array(reach.length);
    if (token === "**") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
      }
    } else if (token === "**/") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) {
          next[i] = 1;
          open = true;
        }
        if (open && i < end && path.charCodeAt(i) === SLASH3) next[i + 1] = 1;
      }
    } else if (token === "*") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
        if (i < end && path.charCodeAt(i) === SLASH3) open = false;
      }
    } else {
      for (let i = 0; i + token.length <= end; i++) {
        if (reach[i] && path.startsWith(token, i)) next[i + token.length] = 1;
      }
    }
    reach = next;
  }
  return reach[end] === 1;
}

// packages/core/lib/tickets.mjs
var TICKET_TRUST_ROOT_RAILS = Object.freeze([
  ".adlc/tickets.json",
  ".adlc/tickets/.store.json",
  ".adlc/tickets/**",
  ".adlc/current-ticket.json",
  ".adlc/manifest.jsonl",
  ".adlc/manifest.d/**",
  ".adlc/admin.pub",
  ".adlc/config.json",
  ".gitattributes"
]);
var MANIFEST_TRUST_ROOT_RAILS = Object.freeze([
  ".adlc/manifest.jsonl",
  ".adlc/manifest.d/**"
]);

// packages/core/lib/revision.mjs
var GIT_MAX_BUFFER3 = 64 * 1024 * 1024;
var NULL_OBJECT = "0".repeat(40);

// packages/core/lib/prosecutor.mjs
var LENSES = [
  { key: "correctness", agent: "prosecutor-correctness", focus: "logic errors, broken invariants, wrong results" },
  { key: "security", agent: "prosecutor-security", focus: "auth/trust boundaries, injection, secrets, unsafe data flow" },
  { key: "contract", agent: "prosecutor-contract", focus: "API/schema/type conformance against the declared contract" },
  { key: "diff", agent: "prosecutor-diff", focus: "spec-vs-implementation divergence; unstated behavior changes" },
  { key: "tests", agent: "prosecutor-tests", focus: "hollow/mock-only tests; are the new tests load-bearing?" }
];
var VERIFIER = { key: "verifier", agent: "prosecutor-verifier", focus: "reproduce/refute a finding" };
var ALL_AGENTS = [...LENSES.map((l) => l.agent), VERIFIER.agent];

// packages/core/lib/shell-quotes.mjs
var B_WORD_START = 1 << 3;
var B_DQ_PARAM = 1 << 4;
var B_EXTGLOB = 1 << 5;

// packages/core/lib/shell-targets.mjs
var IS_WIN32 = process.platform === "win32";

// packages/core/lib/railpath.mjs
var IS_WIN322 = process.platform === "win32";
var SLASH4 = "/".charCodeAt(0);

// packages/core/lib/mutate-tuning.mjs
function identifierSegments(name) {
  return String(name).replace(/[_$\d]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ").trim().split(/\s+/).filter(Boolean).map((s) => s.toLowerCase());
}
var DISCRETE_TAIL = /* @__PURE__ */ new Set([
  "retries",
  "retry",
  "tries",
  "attempts",
  "attempt",
  "count",
  "counts",
  "limit",
  "limits",
  "size",
  "sizes",
  "length",
  "len",
  "index",
  "idx",
  "offset",
  "code",
  "codes",
  "id",
  "ids",
  "version",
  "port",
  "level",
  "priority",
  "depth",
  "concurrency",
  "workers",
  "slots",
  "page",
  "pages",
  "num",
  "number",
  "numbers",
  "items",
  "rows",
  "lines",
  "chars",
  "columns"
]);
var MAGNITUDE_UNIT_TAIL = /* @__PURE__ */ new Set([
  "ms",
  "msec",
  "msecs",
  "milli",
  "millis",
  "millisecond",
  "milliseconds",
  "us",
  "usec",
  "usecs",
  "micro",
  "micros",
  "microsecond",
  "microseconds",
  "ns",
  "nsec",
  "nsecs",
  "nano",
  "nanos",
  "nanosecond",
  "nanoseconds",
  "byte",
  "bytes",
  "kb",
  "mb",
  "gb",
  "tb",
  "kib",
  "mib",
  "gib",
  "tib",
  "kbytes",
  "mbytes",
  "gbytes"
]);
var TUNING_PHRASES = /* @__PURE__ */ new Set([
  "timeout",
  "delay",
  "interval",
  "backoff",
  "ttl",
  "maxage",
  "keepalive",
  "maxbuffer",
  "highwatermark",
  "maxbytes"
]);
var TUNING_PHRASE_LENGTHS = [...TUNING_PHRASES].map((p) => p.length);
var MIN_TUNING_PHRASE_LEN = Math.min(...TUNING_PHRASE_LENGTHS);
var MAX_TUNING_PHRASE_LEN = Math.max(...TUNING_PHRASE_LENGTHS);
var TUNING_FIRST_CHARS = new Set([...TUNING_PHRASES].map((p) => p[0]));
function isTuningIdentifier(name) {
  const segs = identifierSegments(name);
  if (segs.length === 0) return false;
  const tail = segs[segs.length - 1];
  if (DISCRETE_TAIL.has(tail)) return false;
  if (MAGNITUDE_UNIT_TAIL.has(tail)) return true;
  for (let i = 0; i < segs.length; i += 1) {
    if (!TUNING_FIRST_CHARS.has(segs[i][0])) continue;
    let joined = "";
    for (let j = i; j < segs.length; j += 1) {
      joined += segs[j];
      if (joined.length > MAX_TUNING_PHRASE_LEN) break;
      if (joined.length >= MIN_TUNING_PHRASE_LEN && TUNING_PHRASES.has(joined)) return true;
    }
  }
  return false;
}

// packages/core/lib/structural-mutate.mjs
var EXEMPT_KEYS = /* @__PURE__ */ new Set(["encoding", "recursive", "force"]);
var NON_CALL_KEYWORDS = /* @__PURE__ */ new Set([
  "if",
  "while",
  "for",
  "switch",
  "catch",
  "with",
  "function",
  "return",
  "throw",
  "typeof",
  "void",
  "delete",
  "yield",
  "default",
  "case",
  "new"
]);
function isWs(ch) {
  return ch === " " || ch === "	" || /\s/.test(ch);
}
function isIdentCharCode(c) {
  return c >= 65 && c <= 90 || c >= 97 && c <= 122 || c >= 48 && c <= 57 || c === 95 || c === 36;
}
function isIdentStartCode(c) {
  return c >= 65 && c <= 90 || c >= 97 && c <= 122 || c === 95 || c === 36;
}
function trailingWordBefore(str, endExclusive) {
  let end = endExclusive - 1;
  while (end >= 0 && isWs(str[end])) end -= 1;
  if (end < 0) return { endIdx: -1, endChar: "", word: "" };
  const endChar = str[end];
  if (!isIdentCharCode(endChar.charCodeAt(0))) return { endIdx: end, endChar, word: "" };
  let start = end;
  while (start > 0 && isIdentCharCode(str.charCodeAt(start - 1))) start -= 1;
  if (!isIdentStartCode(str.charCodeAt(start))) return { endIdx: end, endChar, word: "" };
  return { endIdx: end, endChar, word: str.slice(start, end + 1) };
}
function extractSimplePropKey(commentFree, pStart, keyEnd) {
  let ks = pStart;
  while (ks < keyEnd && isWs(commentFree[ks])) ks += 1;
  let ke = keyEnd;
  while (ke > ks && isWs(commentFree[ke - 1])) ke -= 1;
  if (ks >= ke) return "";
  const first = commentFree[ks];
  if (first === "'" || first === '"' || first === "`") {
    if (ke - ks < 3 || commentFree[ke - 1] !== first) return "";
    ks += 1;
    ke -= 1;
    while (ks < ke && isWs(commentFree[ks])) ks += 1;
    while (ke > ks && isWs(commentFree[ke - 1])) ke -= 1;
    if (ks >= ke) return "";
  }
  if (!isIdentStartCode(commentFree.charCodeAt(ks))) return "";
  for (let i = ks + 1; i < ke; i += 1) {
    if (!isIdentCharCode(commentFree.charCodeAt(i))) return "";
  }
  return commentFree.slice(ks, ke);
}
function dropObjectArgKey(line, ctx) {
  if (typeof line !== "string") return null;
  if (line.includes("\n") || line.includes("\r")) return null;
  const scan = !ctx?.codeMask || !ctx?.commentFreeMask ? scanJsLexemes(line) : null;
  const masked = ctx?.codeMask ?? scan.codeMask;
  const commentFree = ctx?.commentFreeMask ?? scan.commentFreeMask;
  if (masked.includes("...")) return null;
  const len = masked.length;
  const matchIdx = new Int32Array(len);
  matchIdx.fill(-1);
  const stack = [];
  const candidates = [];
  for (let i = 0; i < len; i += 1) {
    const ch = masked[i];
    if (ch === "(" || ch === "[" || ch === "{") {
      const top = stack.length > 0 ? stack[stack.length - 1] : null;
      const frame = { ch, idx: i, enclosingParen: ch === "{" && top?.ch === "(" ? top.idx : -1, commas: ch === "{" ? [] : null, closeBrace: -1 };
      stack.push(frame);
      if (ch === "{" && frame.enclosingParen !== -1) candidates.push(frame);
    } else if (ch === ")" || ch === "]" || ch === "}") {
      const want = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      if (stack.length === 0 || stack[stack.length - 1].ch !== want) return null;
      const frame = stack.pop();
      matchIdx[frame.idx] = i;
      matchIdx[i] = frame.idx;
      if (ch === "}") frame.closeBrace = i;
    } else if (ch === "," && stack.length > 0 && stack[stack.length - 1].ch === "{") {
      stack[stack.length - 1].commas.push(i);
    }
  }
  if (stack.length !== 0) return null;
  if (/\b(?:const|let|var)\s*\{/.test(masked)) return null;
  if (/}\s*=/.test(masked)) return null;
  if (/\b(?:import|export|function)\b/.test(masked)) return null;
  if (/=>/.test(masked)) return null;
  const callParenCache = /* @__PURE__ */ new Map();
  const isCallParen = (parenIdx) => {
    if (callParenCache.has(parenIdx)) return callParenCache.get(parenIdx);
    const before = trailingWordBefore(masked, parenIdx);
    let ok2 = false;
    if (before.endIdx >= 0) {
      if (before.word) {
        ok2 = !NON_CALL_KEYWORDS.has(before.word);
      } else if (before.endChar === "]") {
        ok2 = true;
      } else if (before.endChar === ")") {
        const matchingP = matchIdx[before.endIdx];
        if (matchingP > 0) {
          const prior = trailingWordBefore(masked, matchingP);
          ok2 = !(prior.word && NON_CALL_KEYWORDS.has(prior.word));
        } else {
          ok2 = true;
        }
      }
    }
    callParenCache.set(parenIdx, ok2);
    return ok2;
  };
  for (let c = 0; c < candidates.length; c += 1) {
    const { idx: openBrace, closeBrace, enclosingParen, commas } = candidates[c];
    if (closeBrace === -1 || commas.length === 0) continue;
    if (!isCallParen(enclosingParen)) continue;
    const props = [];
    let segStart = openBrace + 1;
    for (let ci = 0; ci <= commas.length; ci += 1) {
      const segEnd = ci < commas.length ? commas[ci] : closeBrace;
      let pStart = segStart;
      while (pStart < segEnd && isWs(line[pStart])) pStart += 1;
      let pEnd = segEnd;
      while (pEnd > pStart && isWs(line[pEnd - 1])) pEnd -= 1;
      let hasCodeChar = false;
      for (let m = pStart; m < pEnd; m += 1) {
        if (!isWs(masked[m])) {
          hasCodeChar = true;
          break;
        }
      }
      if (pStart < pEnd && hasCodeChar) {
        let colonIdx = -1;
        for (let m = pStart; m < pEnd; m += 1) {
          const ch = masked[m];
          if (ch === "(" || ch === "{" || ch === "[") {
            const jump = matchIdx[m];
            if (jump > m && jump < pEnd) m = jump;
          } else if (ch === ":") {
            colonIdx = m;
            break;
          }
        }
        const keyEnd = colonIdx !== -1 ? colonIdx : pEnd;
        const key = extractSimplePropKey(commentFree, pStart, keyEnd);
        props.push({ start: pStart, end: pEnd, key });
      }
      segStart = segEnd + 1;
    }
    if (props.length < 2) continue;
    const nonExemptIndices = [];
    for (let pIdx = 0; pIdx < props.length; pIdx += 1) {
      const k = props[pIdx].key;
      if (!k || !EXEMPT_KEYS.has(k) && !isTuningIdentifier(k)) nonExemptIndices.push(pIdx);
    }
    if (nonExemptIndices.length < 1) continue;
    const dropIdx = nonExemptIndices[nonExemptIndices.length - 1];
    return `${line.slice(0, openBrace + 1)} ${props.filter((_, idx) => idx !== dropIdx).map((p) => line.slice(p.start, p.end).trim()).join(", ")} ${line.slice(closeBrace)}`;
  }
  return null;
}
var STRUCTURAL_FALLBACK_OPERATORS = Object.freeze([
  Object.freeze({
    name: "object-arg-key-drop",
    apply: dropObjectArgKey
  })
]);

// packages/core/lib/mutate-extra.mjs
function masksFor(line, ctx) {
  if (typeof ctx?.codeMask === "string" && typeof ctx?.commentFreeMask === "string") {
    return { masked: ctx.codeMask, commentFree: ctx.commentFreeMask };
  }
  const scan = scanJsLexemes(line);
  return {
    masked: scan.codeMask,
    commentFree: scan.commentFreeMask
  };
}
var IDENT = "[A-Za-z_$][\\w$]*";
var MULTILINE_EXPORT_MEMBER_RE = new RegExp(
  `^(\\s*)(?:type\\s+)?${IDENT}(?:\\s+as\\s+${IDENT})?(?:\\s*,\\s*(?:type\\s+)?${IDENT}(?:\\s+as\\s+${IDENT})?)*\\s*,?$`
);
var PROP_STRING_RE = /(?:([A-Za-z_$][\w$]*)|(['"])( *)\2)\s*:\s*(['"])( +)\4/g;
var STRING_ELEM_RE = /^(\s*)(['"])( +)\2\s*,?$/;
var SKIP_STRING_LINE_PREFIX_RE = /^\s*(?:const|let|var|return|throw|import|export|console)\b/;
var THROW_STMT_RE = /^(\s*)throw\s+\S[^;\r\n]*;$/;
var CONDITIONAL_SPREAD_RE = /(\.\.\.\(\s*)([^?;{}\r\n]+?)(\s*\?)/;
function dropReexport(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const trimmedEnd = masked.trimEnd();
  if (!trimmedEnd) return null;
  const wild = trimmedEnd.match(/^(\s*)export\s+\*(?:\s+as\s+[A-Za-z_$][\w$]*)?\s+from\s+(['"])[^'"\r\n]*\2\s*;?$/);
  if (wild) {
    return `${line.slice(0, wild[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
  }
  const named = trimmedEnd.match(/^(\s*)export\s*\{([^}]*)\}(?:\s*from\s*(['"])[^'"\r\n]*\3)?\s*;?$/);
  if (named && /[A-Za-z_$][\w$]*/.test(named[2])) {
    return `${line.slice(0, named[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
  }
  if (ctx?.inMultilineExport === true) {
    const member = trimmedEnd.match(MULTILINE_EXPORT_MEMBER_RE);
    if (member) {
      return `${line.slice(0, member[1].length)}/* reexport-drop */${line.slice(trimmedEnd.length)}`;
    }
  }
  return null;
}
function clearStringEntry(line, ctx) {
  const { masked, commentFree } = masksFor(line, ctx);
  if (!masked.includes("'") && !masked.includes('"')) return null;
  const trimmedEnd = masked.trimEnd();
  if (!trimmedEnd || SKIP_STRING_LINE_PREFIX_RE.test(trimmedEnd)) return null;
  const elem = trimmedEnd.match(STRING_ELEM_RE);
  if (elem) {
    const qStart = elem[1].length;
    const qChar = elem[2];
    const qEnd = qStart + 1 + elem[3].length;
    if (line[qStart] === qChar && line[qEnd] === qChar) {
      return line.slice(0, qStart + 1) + line.slice(qEnd);
    }
  }
  PROP_STRING_RE.lastIndex = 0;
  for (const m of masked.matchAll(PROP_STRING_RE)) {
    let prev = m.index - 1;
    while (prev >= 0 && /\s/.test(masked[prev])) prev -= 1;
    if (prev !== -1 && masked[prev] !== "{" && masked[prev] !== ",") continue;
    let propKey = m[1];
    if (!propKey) {
      const keyOpen = m.index;
      const keyClose = keyOpen + 1 + m[3].length;
      propKey = commentFree.slice(keyOpen + 1, keyClose);
    }
    if (propKey === "encoding" || propKey === "stdio") continue;
    const valClose = m.index + m[0].length - 1;
    const valOpen = valClose - 1 - m[5].length;
    const qChar = m[4];
    if (line[valOpen] === qChar && line[valClose] === qChar) {
      return line.slice(0, valOpen + 1) + line.slice(valClose);
    }
  }
  return null;
}
function dropThrowStmt(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const trimmedEnd = masked.trimEnd();
  const m = trimmedEnd.match(THROW_STMT_RE);
  if (!m) return null;
  return `${line.slice(0, m[1].length)}/* throw-drop */;${line.slice(trimmedEnd.length)}`;
}
function invertConditionalSpread(line, ctx) {
  const { masked } = masksFor(line, ctx);
  const m = masked.match(CONDITIONAL_SPREAD_RE);
  if (!m) return null;
  let depth = 0;
  for (const ch of m[2]) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (depth < 0) return null;
  }
  if (depth !== 0) return null;
  const condStart = m.index + m[1].length;
  const condEnd = condStart + m[2].length;
  const cond = line.slice(condStart, condEnd);
  if (!cond.trim()) return null;
  return `${line.slice(0, condStart)}!(${cond})${line.slice(condEnd)}`;
}
var EXTRA_FALLBACK_OPERATORS = Object.freeze([
  Object.freeze({ name: "reexport-drop", apply: dropReexport }),
  Object.freeze({ name: "string-entry-clear", apply: clearStringEntry }),
  Object.freeze({ name: "throw-drop", apply: dropThrowStmt }),
  Object.freeze({ name: "conditional-spread-invert", apply: invertConditionalSpread })
]);

// packages/core/lib/mutate.mjs
function getCodeMask(line, ctx) {
  return ctx?.codeMask ?? scanJsLexemes(line).codeMask;
}
var ARRAY_LITERAL_ELEMENT = String.raw`(?:'[^']*'|"[^"]*"|\`[^\`]*\`|[\w$.]+)`;
var ARRAY_LITERAL_RE = new RegExp(
  `\\[\\s*(${ARRAY_LITERAL_ELEMENT}(?:\\s*,\\s*${ARRAY_LITERAL_ELEMENT})+)\\s*\\]`
);
var VALUE_ASSIGNMENT_RE = /^(\s*(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*=\s*)(\S[\s\S]*?);(\s*)$/;
var FALLBACK_OPERATORS = [
  {
    name: "value-substitute",
    apply(line, ctx) {
      const masked = getCodeMask(line, ctx);
      const m = masked.match(VALUE_ASSIGNMENT_RE);
      if (!m) return null;
      const rhs = m[2].trim();
      if (!rhs || rhs === "undefined" || rhs === "null") return null;
      return `${line.slice(0, m[1].length)}undefined;${line.slice(m[1].length + m[2].length + 1)}`;
    }
  },
  ...EXTRA_FALLBACK_OPERATORS
];

// packages/core/lib/syntax.mjs
import { fileURLToPath } from "node:url";

// packages/core/lib/primitives.mjs
var SECRET_REDACT_RULES = SECRET_PATTERNS.map(([pattern]) => [
  new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`),
  pattern === INLINE_ASSIGNMENT ? "$1[REDACTED]" : "[REDACTED]"
]);
var VALID_ATTESTATION_MODES = Object.freeze(["self-context", "headless-cli", "api"]);

// packages/core/lib/sandbox-runner.mjs
var SENSITIVE_HOME_DIRS = Object.freeze([
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gh",
  ".config/gcloud",
  ".config/adlc",
  ".config/opencode",
  ".config/github-copilot",
  ".config/pi",
  ".local/share/cursor-agent",
  ".azure",
  ".kube",
  ".docker",
  ".claude",
  ".codex",
  ".gemini",
  ".cursor",
  ".copilot",
  ".pi"
]);
var SENSITIVE_HOME_FILES = Object.freeze([
  ".netrc",
  ".npmrc",
  ".git-credentials",
  ".claude.json",
  ".claude.json.backup"
]);
var USER_EPHEMERAL_ROOTS = Object.freeze([
  "/home",
  "/Users",
  "/root",
  "/tmp",
  "/var/tmp",
  "/srv",
  "/opt",
  "/var",
  "/run",
  "/mnt"
]);

// packages/core/lib/syntax.mjs
var TYPESCRIPT_WORKER = fileURLToPath(new URL("./syntax-check-typescript.mjs", import.meta.url));

// packages/core/lib/cluster.mjs
var BASE_STOPWORDS = Object.freeze(/* @__PURE__ */ new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "in",
  "on",
  "at",
  "to",
  "for",
  "of",
  "with",
  "by",
  "from",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "could",
  "should",
  "may",
  "might",
  "shall",
  "can",
  "not",
  "no",
  "nor",
  "so",
  "yet",
  "both",
  "either",
  "neither",
  "each",
  "every",
  "all",
  "any",
  "few",
  "more",
  "most",
  "other",
  "some",
  "such",
  "than",
  "too",
  "very",
  "just",
  "that",
  "this",
  "it",
  "its",
  "as",
  "if",
  "then",
  "there",
  "when",
  "where",
  "which",
  "who",
  "how",
  "what",
  "use",
  "used",
  "using",
  "via",
  "also",
  "only",
  "into",
  "up",
  "out",
  "about",
  "after",
  "before"
]));

// packages/core/lib/diff-mask.mjs
var MASKED_SECRET = "[redacted]";
var NAME = String.raw`(?<![A-Za-z0-9])[A-Za-z0-9_.-]{0,48}?(?:secret|token|passw(?:or)?d|pwd|credentials?|api[-_]?key|access[-_]?key|private[-_]?key|auth[-_]?key|manifest[-_]?key|signing[-_]?key|admin[-_]?key)[A-Za-z0-9_.-]{0,48}["']?\s*(?::=|=>|[:=])\s*`;
var ASSIGNMENT_RULES = [
  // `name = "value with anything"` — the quoted value, escapes included, up to
  // its closing quote or the end of the line (a multi-line string, a trailing
  // line-continuation backslash, or a hunk header git cut short).
  [new RegExp(`(${NAME})(["'\`])((?:\\\\[^]|\\\\$|(?!\\2)[^\\\\]){8,}?)(\\2|$)`, "gi"), (_m, prefix, quote, _value, close) => `${prefix}${quote}${MASKED_SECRET}${close}`],
  // `name = value` — an unquoted value up to whitespace or a quote.
  [new RegExp(`(${NAME})(?!["'\`])[^\\s"'\`]{8,}`, "gi"), (_m, prefix) => `${prefix}${MASKED_SECRET}`],
  // `scheme://user:password@host` — the password in URL userinfo.
  [/(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/gi, (_m, prefix) => `${prefix}${MASKED_SECRET}`],
  // `Authorization: Basic <base64 user:pass>`.
  [/(\bBasic\s+)[A-Za-z0-9+/]{8,}={0,2}/g, (_m, prefix) => `${prefix}${MASKED_SECRET}`]
];
var SHAPE_RULES = SECRET_PATTERNS.filter(([pattern]) => pattern !== INLINE_ASSIGNMENT).map(([pattern]) => [new RegExp(pattern.source, `${pattern.flags}g`), () => MASKED_SECRET]);
var MASK_RULES = [...ASSIGNMENT_RULES, ...SHAPE_RULES];

// packages/core/lib/workspace-path.mjs
var IS_WIN323 = process.platform === "win32";
var SHELL_WORKDIR_KEYS = Object.freeze([
  "Cwd",
  "cwd",
  "dir_path",
  "dirPath",
  "working_directory",
  "workingDirectory",
  "working_dir",
  "workingDir",
  "workdir",
  "workDir"
]);
var WORKDIR_CONTAINERS = Object.freeze([
  "options",
  "params",
  "parameters",
  "payload",
  "input",
  "tool_input",
  "toolInput",
  "args",
  "arguments"
]);

// packages/hook-engine/lib/entry.mjs
function isDirectEntry(importMetaUrl, argv1, { realpath = realpathSync2 } = {}) {
  const effectiveArgv1 = arguments.length >= 2 ? argv1 : process.argv[1];
  if (!importMetaUrl || !effectiveArgv1 || typeof effectiveArgv1 !== "string") return false;
  let selfPath;
  try {
    selfPath = fileURLToPath2(importMetaUrl);
  } catch {
    return false;
  }
  if (selfPath === effectiveArgv1) return true;
  try {
    return realpath(selfPath) === realpath(resolve(effectiveArgv1));
  } catch {
    try {
      const resolvedHref = pathToFileURL(resolve(effectiveArgv1)).href;
      return importMetaUrl === resolvedHref || importMetaUrl === pathToFileURL(effectiveArgv1).href;
    } catch {
      return false;
    }
  }
}
function isUntrustedPathDir(dir) {
  if (typeof dir !== "string" || dir.length === 0) return true;
  if (!isAbsolute3(dir)) return true;
  if (dir.toLowerCase().includes("node_modules")) return true;
  if (dir.split(/[\\/]/).some((seg) => seg === "." || seg === "..")) return true;
  return false;
}
function stripTrailingPathSeparators(dir) {
  if (dir.length <= 1) return dir;
  const trimmed2 = dir.replace(/(?<![\\/])[\\/]+$/, "");
  if (trimmed2.length === 0) return dir[0];
  if (/^[A-Za-z]:$/.test(trimmed2)) return `${trimmed2}${dir[trimmed2.length]}`;
  return trimmed2;
}
function sanitizeTrustedPath(pathEnv, { sep = delimiter, execDir = dirname4(process.execPath) } = {}) {
  if (typeof pathEnv !== "string" || pathEnv.length === 0) return "";
  let realExecDir = null;
  try {
    realExecDir = realpathSync2(execDir);
  } catch {
  }
  const kept = [];
  for (const dir of pathEnv.split(sep)) {
    if (isUntrustedPathDir(dir)) continue;
    let realDir = dir;
    try {
      realDir = realpathSync2(dir);
    } catch (err) {
      if (err?.code === "ELOOP") continue;
      try {
        if (lstatSync4(stripTrailingPathSeparators(dir)).isSymbolicLink()) continue;
      } catch {
      }
      kept.push(dir);
      continue;
    }
    if (isUntrustedPathDir(realDir)) continue;
    if (process.platform !== "win32") {
      try {
        const st = statSync2(realDir);
        if ((st.mode & 2) !== 0 && realDir !== realExecDir) continue;
      } catch {
        continue;
      }
    }
    kept.push(dir);
  }
  return kept.join(sep);
}
function buildTrustedChildEnv(env = process.env, { keyed = false, key = void 0 } = {}) {
  const childEnv = scrubHookSecrets(env);
  for (const k of Object.keys(childEnv)) {
    if (k === "PATH" || process.platform === "win32" && k.toUpperCase() === "PATH") {
      if (typeof childEnv[k] === "string") {
        const sanitized = sanitizeTrustedPath(childEnv[k]);
        if (sanitized.length > 0) childEnv[k] = sanitized;
        else delete childEnv[k];
      }
    }
  }
  const effectiveKey = key !== void 0 ? key : keyed ? env?.ADLC_MANIFEST_KEY : null;
  if (typeof effectiveKey === "string" && effectiveKey.length > 0) {
    childEnv.ADLC_MANIFEST_KEY = effectiveKey;
  }
  return childEnv;
}
function resolveTrustedBin(name, pathEnv, impl = resolveTrustedBinary) {
  if (impl !== resolveTrustedBinary) {
    return impl(name, pathEnv);
  }
  const cleanPath = sanitizeTrustedPath(pathEnv);
  if (!cleanPath) return null;
  return impl(name, cleanPath);
}
function resolveTrustedAdlcCommand({
  env = process.env,
  explicitCommand = void 0,
  spawnImpl = null,
  defaultSpawnImpl = null,
  resolveTrustedBinaryImpl = resolveTrustedBinary
} = {}) {
  const override = explicitCommand !== void 0 ? explicitCommand : env?.ADLC_CLI_COMMAND;
  if (typeof override === "string" && override.trim().length > 0) {
    if (/[\0\r\n]/.test(override)) {
      return null;
    }
    const trimmed2 = override.trim();
    if (!isAbsolute3(trimmed2) || trimmed2.split(/[\\/]/).includes("..")) {
      return null;
    }
    try {
      if (existsSync2(trimmed2) && !statSync2(trimmed2).isFile()) {
        return null;
      }
    } catch {
      return null;
    }
    return trimmed2;
  }
  const isMockSpawnSeam = Boolean(spawnImpl) && Boolean(defaultSpawnImpl) && spawnImpl !== defaultSpawnImpl && resolveTrustedBinaryImpl === resolveTrustedBinary;
  if (isMockSpawnSeam) {
    return "adlc";
  }
  return resolveTrustedBin("adlc", env?.PATH, resolveTrustedBinaryImpl);
}
var NODE_SHEBANG_RE = /^#!\s*(?:\/\S*\/env\s+(?:-[^\s]+\s+)*node(?:\.exe)?|\/\S*\/node(?:\.exe)?)(?:\s|$)/i;
function isNodeScriptPath(filePath) {
  if (/\.(?:mjs|cjs|js)$/i.test(filePath)) return true;
  let fd;
  try {
    fd = openSync3(filePath, "r");
    const buf = Buffer.allocUnsafe(256);
    const n = readSync3(fd, buf, 0, buf.length, 0);
    const firstLine = buf.toString("utf8", 0, n).split(/\r?\n/, 1)[0] ?? "";
    return NODE_SHEBANG_RE.test(firstLine);
  } catch {
    return false;
  } finally {
    if (fd !== void 0) {
      try {
        closeSync3(fd);
      } catch {
      }
    }
  }
}
function resolveTrustedNodeInvocation(bin, args = [], { execPath = process.execPath } = {}) {
  if (typeof bin !== "string" || bin.length === 0) return { command: bin, args };
  if (!bin.includes("/") && !bin.includes("\\")) return { command: bin, args };
  let realBin;
  try {
    realBin = realpathSync2(bin);
  } catch {
    return { command: bin, args };
  }
  if (isNodeScriptPath(realBin)) {
    return { command: execPath, args: [realBin, ...args] };
  }
  return { command: bin, args };
}

// plugins/adlc-codex/hooks/src/adlc-lifecycle.mjs
async function stdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}
function stateContext(root) {
  const pointer = readActiveTicketPointer(root);
  if (!pointer.ok) throw new Error(pointer.message);
  if (!pointer.value.present) return null;
  const id = pointer.value.id;
  const snapshot2 = loadTicketStoreReadOnly({ root, env: process.env });
  const ticket = snapshot2.tickets.find((candidate) => candidate.id === id);
  if (!ticket) return `ADLC current ticket ${id} is not present in the ticket store.`;
  const rails = ticket.rails ?? [];
  const status = ticket.completed === true ? "completed" : rails.length > 0 ? "rail protection auto-active" : "no rails declared";
  return `ADLC current ticket: ${id} \u2014 ${ticket.title}. Status: ${status}. Scope: ${(ticket.scope ?? []).join(", ") || "(none)"}. Treat .adlc/manifest.jsonl as gate truth; narration cannot pass a phase.`;
}
function hookOutput(event, context) {
  if (!context) return null;
  if (event === "SessionStart" || event === "SubagentStart") {
    return {
      hookSpecificOutput: {
        hookEventName: event,
        additionalContext: context
      }
    };
  }
  return { systemMessage: context };
}
function responseText(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value ?? "");
  } catch {
    return String(value);
  }
}
function flailOutput(payload, dataRoot) {
  const text = responseText(payload.tool_response ?? payload.toolResponse ?? payload.response ?? payload.result);
  if (!/(?:error|failed|exception|exit code [1-9]|status [1-9])/i.test(text)) return null;
  const signature = createHash2("sha256").update(`${payload.tool_name ?? payload.toolName ?? "tool"}
${text.slice(0, 1e3)}`).digest("hex");
  const statePath = join5(dataRoot, "flail-state.json");
  const previous = readJson(statePath) ?? {};
  const count = previous.signature === signature ? Number(previous.count ?? 0) + 1 : 1;
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(statePath, `${JSON.stringify({ signature, count }, null, 2)}
`);
  if (count < 3) return null;
  return { systemMessage: `ADLC flail advisory: the same tool failure has repeated ${count} times. Stop, isolate the cause, and run adlc flail-detector on the relevant log before retrying.` };
}
var SPAWN_TIMEOUT_MS = 5e3;
var GIT_SCAN_DEADLINE_MS = 5e3;
var MIN_SPAWN_TIMEOUT_MS = 1;
function verifyOutput(root, payload = {}, env = process.env) {
  if (!existsSync3(join5(root, ".adlc"))) return null;
  const command = resolveTrustedAdlcCommand({
    env,
    explicitCommand: env.ADLC_CLI_COMMAND,
    resolveTrustedBinaryImpl: resolveTrustedBinary
  });
  if (!command) {
    return {
      systemMessage: "ADLC evidence advisory: gate-manifest verification did not pass (trusted adlc binary not found on PATH). This warning does not override deterministic phase gates."
    };
  }
  const childEnv = buildTrustedChildEnv(env, { keyed: true });
  const tp = payload?.transcript_path ?? payload?.transcriptPath;
  if (typeof tp === "string" && tp.trim() !== "" && (existsSync3(join5(root, ".adlc", "manifest.jsonl")) || existsSync3(join5(root, ".adlc", "manifest.d")))) {
    try {
      const ticketId = resolveActiveTicketIdAdvisory(root, env);
      const sessionId = payload?.session_id ?? payload?.sessionId;
      const usageInv = resolveTrustedNodeInvocation(command, [
        "gate-manifest",
        "record-session-usage",
        "--transcript",
        tp.trim(),
        ...typeof sessionId === "string" && sessionId.trim() ? ["--session-id", sessionId.trim()] : [],
        ...ticketId ? ["--ticket", ticketId] : []
      ]);
      spawnSync(
        usageInv.command,
        usageInv.args,
        {
          cwd: root,
          encoding: "utf8",
          env: childEnv,
          shell: false,
          timeout: SPAWN_TIMEOUT_MS,
          killSignal: "SIGKILL"
        }
      );
    } catch {
    }
  }
  const verifyInv = resolveTrustedNodeInvocation(command, ["gate-manifest", "verify", "--json", "--allow-legacy-unsigned"]);
  const result = spawnSync(verifyInv.command, verifyInv.args, {
    cwd: root,
    encoding: "utf8",
    env: childEnv,
    shell: false,
    timeout: SPAWN_TIMEOUT_MS,
    killSignal: "SIGKILL"
  });
  if (result.status === 0) return null;
  const detail = result.error?.message ?? (result.stderr?.trim() || `exit ${result.status ?? 1}`);
  return { systemMessage: `ADLC evidence advisory: gate-manifest verification did not pass (${detail}). This warning does not override deterministic phase gates.` };
}
function run(spawnImpl, bin, args, cwd, timeoutMs = SPAWN_TIMEOUT_MS, spawnEnv = void 0) {
  try {
    const r = spawnImpl(bin, args, {
      cwd,
      encoding: "utf8",
      ...spawnEnv ? { env: spawnEnv } : {},
      timeout: Math.max(MIN_SPAWN_TIMEOUT_MS, timeoutMs),
      killSignal: "SIGKILL"
    });
    return { status: r.status ?? (r.error ? 1 : 0), stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
  } catch (err) {
    return { status: 1, stdout: "", stderr: String(err), error: err };
  }
}
function gitChangedPaths(root, { spawnImpl = spawnSync, base, env = process.env } = {}) {
  const paths = /* @__PURE__ */ new Set();
  const startMs = Date.now();
  const childEnv = buildTrustedChildEnv(env);
  const git = (args) => run(spawnImpl, "git", args, root, GIT_SCAN_DEADLINE_MS - (Date.now() - startMs), childEnv);
  const status = git(["status", "--porcelain", "--no-renames", "-z"]);
  if (!status.error && status.status === 0 && status.stdout) {
    for (const rec of status.stdout.split("\0")) {
      const p = rec.slice(3).trim();
      if (p) paths.add(p);
    }
  }
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"]);
  if (!untracked.error && untracked.status === 0 && untracked.stdout) {
    for (const p of untracked.stdout.split("\0")) if (p.trim()) paths.add(p.trim());
  }
  const baseCandidates = base ? [base] : ["main", "master", "origin/main", "origin/master"];
  for (const c of baseCandidates) {
    const exists = git(["rev-parse", "--verify", "--quiet", `${c}^{commit}`]);
    if (exists.error || exists.status !== 0) continue;
    const mergeBase = git(["merge-base", c, "HEAD"]);
    if (mergeBase.error || mergeBase.status !== 0 || !mergeBase.stdout.trim()) continue;
    const diff = git(["diff", "--name-only", "-z", mergeBase.stdout.trim(), "--"]);
    if (!diff.error && diff.status === 0 && diff.stdout) {
      for (const p of diff.stdout.split("\0")) if (p.trim()) paths.add(p.trim());
    }
    break;
  }
  return [...paths];
}
function resolveActiveTicketIdAdvisory(root, env = process.env) {
  const resolved = resolveActiveTicketId({ root, env });
  if (!resolved.ok) return null;
  return resolved.value?.id ?? null;
}
function stopReview(root, { spawnImpl = spawnSync, env = process.env, base, resolveTrustedBinaryImpl = resolveTrustedBinary } = {}) {
  if (!existsSync3(join5(root, ".adlc"))) return { skipped: true, warning: null };
  const changed = gitChangedPaths(root, { spawnImpl, base, env });
  if (changed.length === 0) return { skipped: false, warning: null };
  const { gated } = classifyRiskTier(changed);
  if (!gated) return { skipped: false, warning: null };
  const ticketId = resolveActiveTicketIdAdvisory(root, env);
  let manifestEntries = [];
  const hasManifest = existsSync3(join5(root, ".adlc", "manifest.jsonl")) || existsSync3(join5(root, ".adlc", "manifest.d"));
  if (hasManifest) {
    const command = resolveTrustedAdlcCommand({
      env,
      explicitCommand: env.ADLC_CLI_COMMAND,
      spawnImpl,
      defaultSpawnImpl: spawnSync,
      resolveTrustedBinaryImpl
    });
    if (command) {
      const showInv = resolveTrustedNodeInvocation(command, ["gate-manifest", "show", "--json"]);
      const show = run(spawnImpl, showInv.command, showInv.args, root, SPAWN_TIMEOUT_MS, buildTrustedChildEnv(env));
      if (!show.error && show.status === 0 && show.stdout) {
        try {
          const parsed = JSON.parse(show.stdout);
          if (Array.isArray(parsed.entries)) manifestEntries = parsed.entries;
        } catch {
        }
      }
    }
  }
  const decision = decideAdversarialReviewNotice({ changedPaths: changed, manifestEntries, ticketId });
  if (!decision.needed) return { skipped: false, warning: null };
  const tiers = [...new Set(decision.matches.map((m) => m.tier))].join(", ");
  const sample = decision.matches.slice(0, 3).map((m) => m.path).join(", ");
  const warning = `ADLC adversarial-review: this change touches a risk-gated path (${tiers}: ${sample}${decision.matches.length > 3 ? ", \u2026" : ""}) with no adversarial-review gate-manifest record${ticketId ? ` for ticket ${ticketId}` : ""}. Run \`npx adversarial-review\` and record the verdict via \`adlc gate-manifest record adversarial-review --files '<paths>' --data '{"providers":"<a,b>","verdict":"<approve|needs-attention>","exitReason":"<clean|no-progress|ceiling>"}'\` before merging.`;
  return { skipped: false, warning };
}
function reviewOutput(root) {
  const { warning } = stopReview(root, { env: process.env });
  return warning ? { systemMessage: warning } : null;
}
function flailDataRoot(root, env = process.env) {
  if (env.PLUGIN_DATA) return env.PLUGIN_DATA;
  const adlcRoot = enclosingAdlcRoot(root, env);
  return adlcRoot ? join5(adlcRoot, ".adlc/.plugin-data") : null;
}
function enclosingAdlcRoot(startDir, env = process.env, maxLevels = 64) {
  const real = (p) => {
    try {
      return realpathSync3(p);
    } catch {
      return p;
    }
  };
  const home = real(homedir());
  let dir = real(startDir);
  const start = dir;
  for (let i = 0; i < maxLevels; i += 1) {
    const atHome = dir === home;
    const examine = !atHome || dir === start || existsSync3(join5(dir, ".git"));
    if (examine && ticketStoreExists(dir, env)) return dir;
    if (existsSync3(join5(dir, ".git"))) return null;
    const parent = dirname5(dir);
    if (parent === dir || atHome) return null;
    dir = parent;
  }
  return null;
}
async function main() {
  const mode = process.argv[2] ?? "context";
  const payload = await stdinJson();
  const root = resolve2(payload.cwd ?? process.cwd());
  const event = payload.hook_event_name ?? payload.hookEventName ?? "SessionStart";
  let output;
  if (mode === "context") output = hookOutput(event, stateContext(root));
  else if (mode === "flail") {
    const dataRoot = flailDataRoot(root);
    output = dataRoot ? flailOutput(payload, dataRoot) : null;
  } else if (mode === "verify") output = verifyOutput(root, payload);
  else if (mode === "review") output = reviewOutput(root);
  else throw new Error(`unknown lifecycle mode: ${mode}`);
  if (output) process.stdout.write(`${JSON.stringify(output)}
`);
}
function isDirectEntry2() {
  if (false) return false;
  return isDirectEntry(import.meta.url, process.argv[1]);
}
var isMain = isDirectEntry2();
if (isMain) {
  main().catch((error) => {
    process.stdout.write(`${JSON.stringify({ systemMessage: `ADLC advisory hook could not complete: ${error.message}` })}
`);
    process.exitCode = 0;
  });
}
export {
  RISK_TIER_PATTERNS,
  classifyRiskTier,
  decideAdversarialReviewNotice,
  gitChangedPaths,
  globMatch3 as globMatch,
  matchRiskTier,
  resolveActiveTicketIdAdvisory,
  run,
  stopReview
};
