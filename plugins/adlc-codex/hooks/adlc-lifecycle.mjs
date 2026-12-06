#!/usr/bin/env node

// plugins/adlc-codex/hooks/src/adlc-lifecycle.mjs
import { createHash as createHash2 } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync as existsSync2, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname as dirname3, join as join3, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
function classifyEntryVerdict(entry, { requireExplicitVerdict = false } = {}) {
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
  requireExplicitVerdict = false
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
    const kind = classifyEntryVerdict(entry, { requireExplicitVerdict });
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

// packages/core/lib/glob.mjs
var SLASH2 = "/".charCodeAt(0);
function globMatch2(pattern, path) {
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
        if (open && i < end && path.charCodeAt(i) === SLASH2) next[i + 1] = 1;
      }
    } else if (token === "*") {
      let open = false;
      for (let i = 0; i <= end; i++) {
        if (reach[i]) open = true;
        if (open) next[i] = 1;
        if (i < end && path.charCodeAt(i) === SLASH2) open = false;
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
  const statePath = join3(dataRoot, "flail-state.json");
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
function verifyOutput(root, payload = {}) {
  if (!existsSync2(join3(root, ".adlc"))) return null;
  const command = process.env.ADLC_CLI_COMMAND ?? "adlc";
  const tp = payload?.transcript_path ?? payload?.transcriptPath;
  if (typeof tp === "string" && tp.trim() !== "" && (existsSync2(join3(root, ".adlc", "manifest.jsonl")) || existsSync2(join3(root, ".adlc", "manifest.d")))) {
    try {
      const ticketId = resolveActiveTicketIdAdvisory(root, process.env);
      const sessionId = payload?.session_id ?? payload?.sessionId;
      spawnSync(
        command,
        [
          "gate-manifest",
          "record-session-usage",
          "--transcript",
          tp.trim(),
          ...typeof sessionId === "string" && sessionId.trim() ? ["--session-id", sessionId.trim()] : [],
          ...ticketId ? ["--ticket", ticketId] : []
        ],
        {
          cwd: root,
          encoding: "utf8",
          shell: false,
          timeout: SPAWN_TIMEOUT_MS,
          killSignal: "SIGKILL"
        }
      );
    } catch {
    }
  }
  const result = spawnSync(command, ["gate-manifest", "verify", "--json", "--allow-legacy-unsigned"], {
    cwd: root,
    encoding: "utf8",
    shell: false,
    timeout: SPAWN_TIMEOUT_MS,
    killSignal: "SIGKILL"
  });
  if (result.status === 0) return null;
  const detail = result.error?.message ?? result.stderr?.trim() ?? `exit ${result.status ?? 1}`;
  return { systemMessage: `ADLC evidence advisory: gate-manifest verification did not pass (${detail}). This warning does not override deterministic phase gates.` };
}
function run(spawnImpl, bin, args, cwd, timeoutMs = SPAWN_TIMEOUT_MS) {
  try {
    const r = spawnImpl(bin, args, {
      cwd,
      encoding: "utf8",
      timeout: Math.max(MIN_SPAWN_TIMEOUT_MS, timeoutMs),
      killSignal: "SIGKILL"
    });
    return { status: r.status ?? (r.error ? 1 : 0), stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
  } catch (err) {
    return { status: 1, stdout: "", stderr: String(err), error: err };
  }
}
function gitChangedPaths(root, { spawnImpl = spawnSync, base } = {}) {
  const paths = /* @__PURE__ */ new Set();
  const startMs = Date.now();
  const git = (args) => run(spawnImpl, "git", args, root, GIT_SCAN_DEADLINE_MS - (Date.now() - startMs));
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
function stopReview(root, { spawnImpl = spawnSync, env = process.env, base } = {}) {
  if (!existsSync2(join3(root, ".adlc"))) return { skipped: true, warning: null };
  const changed = gitChangedPaths(root, { spawnImpl, base });
  if (changed.length === 0) return { skipped: false, warning: null };
  const { gated } = classifyRiskTier(changed);
  if (!gated) return { skipped: false, warning: null };
  const ticketId = resolveActiveTicketIdAdvisory(root, env);
  let manifestEntries = [];
  const manifestPath = join3(root, ".adlc", "manifest.jsonl");
  if (existsSync2(manifestPath)) {
    const command = env.ADLC_CLI_COMMAND ?? "adlc";
    const show = run(spawnImpl, command, ["gate-manifest", "show", "--json"], root);
    if (!show.error && show.status === 0 && show.stdout) {
      try {
        const parsed = JSON.parse(show.stdout);
        if (Array.isArray(parsed.entries)) manifestEntries = parsed.entries;
      } catch {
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
  return adlcRoot ? join3(adlcRoot, ".adlc/.plugin-data") : null;
}
function enclosingAdlcRoot(startDir, env = process.env, maxLevels = 64) {
  const real = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const home = real(homedir());
  let dir = real(startDir);
  const start = dir;
  for (let i = 0; i < maxLevels; i += 1) {
    const atHome = dir === home;
    const examine = !atHome || dir === start || existsSync2(join3(dir, ".git"));
    if (examine && ticketStoreExists(dir, env)) return dir;
    if (existsSync2(join3(dir, ".git"))) return null;
    const parent = dirname3(dir);
    if (parent === dir || atHome) return null;
    dir = parent;
  }
  return null;
}
async function main() {
  const mode = process.argv[2] ?? "context";
  const payload = await stdinJson();
  const root = resolve(payload.cwd ?? process.cwd());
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
function isDirectEntry() {
  if (false) return false;
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}
var isMain = isDirectEntry();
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
  globMatch2 as globMatch,
  matchRiskTier,
  resolveActiveTicketIdAdvisory,
  run,
  stopReview
};
