#!/usr/bin/env node

// plugins/adlc-copilot/hooks/src/adlc-build-gate.mjs
import { existsSync as existsSync3, readFileSync as readFileSync2, openSync as openSync3, fstatSync as fstatSync3, readSync as readSync3, closeSync as closeSync3, writeSync, realpathSync as realpathSync3, lstatSync as lstatSync5, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { isAbsolute as isAbsolute4, join as join5, dirname as dirname5, relative as relative2, resolve as resolve2 } from "node:path";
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

// packages/core/lib/workspace-root.mjs
import { existsSync as existsSync2, lstatSync as lstatSync3, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname as dirname3, isAbsolute as isAbsolute2, join as join3, relative, resolve } from "node:path";
var GITDIR_POINTER_MAX_BYTES = 4096;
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
function readSmallRegularFile(filePath) {
  try {
    const st = lstatSync3(filePath);
    if (!st.isFile() || st.size > GITDIR_POINTER_MAX_BYTES) return null;
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}
function extractAllToolWorkdirs(args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  const record = (
    /** @type {Record<string, unknown>} */
    args
  );
  const out = [];
  const seenRaw = /* @__PURE__ */ new Set();
  const pushVal = (val) => {
    if (typeof val !== "string") return;
    const trimmed2 = val.trim();
    if (!trimmed2 || seenRaw.has(trimmed2)) return;
    seenRaw.add(trimmed2);
    out.push(trimmed2);
  };
  for (const key of SHELL_WORKDIR_KEYS) {
    pushVal(record[key]);
  }
  for (const containerKey of WORKDIR_CONTAINERS) {
    const nested = record[containerKey];
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue;
    const nestedRecord = (
      /** @type {Record<string, unknown>} */
      nested
    );
    for (const key of SHELL_WORKDIR_KEYS) {
      pushVal(nestedRecord[key]);
    }
  }
  return out;
}
function canonicalizePath(targetPath) {
  const abs = resolve(targetPath);
  let cur = abs;
  const pending = [];
  const seen = /* @__PURE__ */ new Set();
  for (let guard = 0; guard < 64; guard += 1) {
    try {
      const realBase = realpathSync(cur);
      return pending.length === 0 ? realBase : join3(realBase, ...pending);
    } catch {
      if (seen.has(cur)) return abs;
      seen.add(cur);
      try {
        if (lstatSync3(cur).isSymbolicLink()) {
          cur = resolve(dirname3(cur), readlinkSync(cur));
          continue;
        }
      } catch {
      }
      const parent = dirname3(cur);
      if (parent === cur) return pending.length === 0 ? cur : join3(cur, ...pending);
      pending.unshift(basename(cur));
      cur = parent;
    }
  }
  return abs;
}
function isPathInside(childPath, parentPath) {
  if (typeof childPath !== "string" || !childPath.trim()) return false;
  if (typeof parentPath !== "string" || !parentPath.trim()) return false;
  const rel = relative(canonicalizePath(parentPath), canonicalizePath(childPath));
  return rel === "" || !rel.startsWith("..") && !isAbsolute2(rel);
}
function inspectGitCheckout(dir) {
  if (typeof dir !== "string" || !dir.trim()) return null;
  const gitEntry = join3(dir, ".git");
  let stats;
  try {
    stats = lstatSync3(gitEntry);
  } catch {
    return null;
  }
  if (stats.isDirectory()) {
    if (!existsSync2(join3(gitEntry, "HEAD"))) return null;
    const realGitDir = canonicalizePath(gitEntry);
    return { kind: "repo", gitDir: realGitDir, commonGitDir: realGitDir };
  }
  if (!stats.isFile() || stats.size > GITDIR_POINTER_MAX_BYTES) return null;
  let content;
  try {
    content = readFileSync(gitEntry, "utf8");
  } catch {
    return null;
  }
  const trimmed2 = content.trimStart();
  if (!trimmed2.startsWith("gitdir:")) return null;
  const firstLine = trimmed2.split(/\r?\n/, 1)[0];
  const rawPtr = firstLine.slice("gitdir:".length).trim();
  if (!rawPtr) return null;
  const resolvedGitDir = resolve(dir, rawPtr);
  try {
    const realGitDir = realpathSync(resolvedGitDir);
    const realDir = realpathSync(dir);
    const backRaw = readSmallRegularFile(join3(realGitDir, "gitdir"));
    const commonRaw = readSmallRegularFile(join3(realGitDir, "commondir"));
    if (backRaw && commonRaw) {
      const backTrimmed = backRaw.trim();
      const commonTrimmed = commonRaw.trim();
      if (backTrimmed && commonTrimmed) {
        const realBackDir = realpathSync(dirname3(resolve(realGitDir, backTrimmed)));
        const realCommon = realpathSync(resolve(realGitDir, commonTrimmed));
        const realWorktrees = realpathSync(join3(realCommon, "worktrees"));
        const relWt = relative(realWorktrees, realGitDir);
        const underWorktrees = relWt !== "" && !relWt.startsWith("..") && !isAbsolute2(relWt);
        if (realBackDir === realDir && underWorktrees && existsSync2(join3(realCommon, "HEAD"))) {
          return { kind: "worktree", gitDir: realGitDir, commonGitDir: realCommon };
        }
      }
      if (existsSync2(join3(realGitDir, "HEAD")) || existsSync2(join3(realGitDir, "commondir"))) {
        return { kind: "gitfile", gitDir: realGitDir, commonGitDir: null };
      }
    }
    if (existsSync2(join3(realGitDir, "HEAD")) || existsSync2(join3(realGitDir, "commondir"))) {
      return { kind: "gitfile", gitDir: realGitDir, commonGitDir: null };
    }
  } catch {
    return null;
  }
  return null;
}
function hasTicketStoreAt(dir, storeOverride = null) {
  if (typeof dir !== "string" || !dir.trim()) return false;
  if (typeof storeOverride === "string" && storeOverride.trim() && !isAbsolute2(storeOverride)) {
    return existsSync2(join3(dir, storeOverride.trim()));
  }
  return existsSync2(join3(dir, ".adlc", "tickets", ".store.json")) || existsSync2(join3(dir, ".adlc", "tickets.json"));
}
function hasExternalAbsoluteStore(storeOverride) {
  return typeof storeOverride === "string" && storeOverride.trim().length > 0 && isAbsolute2(storeOverride.trim()) && existsSync2(storeOverride.trim());
}
function findInnermostCheckoutRoot(startPath, options = {}) {
  if (typeof startPath !== "string" || !startPath.trim()) return null;
  const {
    storeOverride = null,
    homeDir = homedir(),
    pluginDir = null,
    rememberedRoots = null,
    allowFileStart = false,
    requireStore = true,
    preserveSpelling = false
  } = options;
  let startLexical = resolve(startPath);
  if (allowFileStart) {
    let isDir = false;
    try {
      isDir = statSync(startLexical).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) {
      let isSym = false;
      try {
        isSym = lstatSync3(startLexical).isSymbolicLink();
      } catch {
        isSym = false;
      }
      startLexical = isSym ? dirname3(canonicalizePath(startLexical)) : dirname3(startLexical);
    }
  }
  if (pluginDir && isPathInside(startLexical, pluginDir)) return null;
  const startCanonical = canonicalizePath(startLexical);
  const realHome = typeof homeDir === "string" && homeDir.trim() ? canonicalizePath(homeDir) : null;
  const trimmedOverride = typeof storeOverride === "string" && storeOverride.trim() ? storeOverride.trim() : null;
  const isExternalOverride = trimmedOverride !== null && isAbsolute2(trimmedOverride);
  const perDirOverride = trimmedOverride !== null && !isExternalOverride ? trimmedOverride : null;
  const chain = [];
  let rawCur = startLexical;
  for (let depth = 0; depth < 256; depth += 1) {
    const canonicalCur = canonicalizePath(rawCur);
    const atHome = realHome !== null && canonicalCur === realHome;
    const rawInfo = inspectGitCheckout(canonicalCur);
    const examine = !atHome || canonicalCur === startCanonical || rawInfo !== null;
    const info = examine ? rawInfo : null;
    chain.push({
      rawDir: rawCur,
      dir: canonicalCur,
      atHome,
      remembered: rememberedRoots ? rememberedRoots.has(canonicalCur) : false,
      store: examine && !isExternalOverride ? hasTicketStoreAt(canonicalCur, perDirOverride) : false,
      info,
      checkout: info?.kind === "repo" || info?.kind === "worktree"
    });
    const parent = dirname3(rawCur);
    if (parent === rawCur || atHome && !rememberedRoots) break;
    rawCur = parent;
  }
  const nestedWorktreeIdx = chain.findIndex(
    (entry, idx) => entry.info?.kind === "worktree" && entry.info.commonGitDir !== null && chain.slice(idx + 1).some((anc) => anc.info?.commonGitDir === entry.info?.commonGitDir)
  );
  const effectiveChain = nestedWorktreeIdx >= 0 ? chain.slice(0, nestedWorktreeIdx + 1) : chain;
  const externalStoreActive = hasExternalAbsoluteStore(storeOverride);
  const adlcRepoAbove = effectiveChain.map(() => false);
  for (let i = effectiveChain.length - 2; i >= 0; i -= 1) {
    const above = effectiveChain[i + 1];
    const aboveHasStore = above.store || above.remembered || externalStoreActive;
    adlcRepoAbove[i] = adlcRepoAbove[i + 1] || !above.atHome && above.checkout && (requireStore ? aboveHasStore : true);
  }
  let outermost = null;
  let checkoutRoot = null;
  let insideCheckout = true;
  for (let i = 0; i < effectiveChain.length; i += 1) {
    const link = effectiveChain[i];
    const picked = preserveSpelling ? link.rawDir : link.dir;
    if (link.remembered || insideCheckout && link.store) {
      outermost = picked;
    }
    if (insideCheckout && link.checkout) {
      checkoutRoot = picked;
      if (!adlcRepoAbove[i]) insideCheckout = false;
    }
  }
  if (outermost !== null) return outermost;
  if (hasExternalAbsoluteStore(storeOverride)) {
    return checkoutRoot ?? (preserveSpelling ? startLexical : startCanonical);
  }
  if (!requireStore) {
    return checkoutRoot;
  }
  return null;
}
function preferInnermostCheckout(outerRoot, dynamicCandidates = [], options = {}) {
  const hasOuter = typeof outerRoot === "string" && outerRoot.trim().length > 0;
  if (!hasOuter) {
    for (const cand of dynamicCandidates) {
      if (typeof cand !== "string" || !cand.trim()) continue;
      const resolved = findInnermostCheckoutRoot(cand, options);
      if (resolved) return resolved;
    }
    return null;
  }
  const trimmedOuter = outerRoot.trim();
  const outerInfo = inspectGitCheckout(canonicalizePath(trimmedOuter));
  for (const cand of dynamicCandidates) {
    if (typeof cand !== "string" || !cand.trim()) continue;
    if (!isPathInside(cand, trimmedOuter)) continue;
    const inner = findInnermostCheckoutRoot(cand, options);
    if (!inner) continue;
    if (!isPathInside(inner, trimmedOuter)) continue;
    if (canonicalizePath(inner) === canonicalizePath(trimmedOuter)) continue;
    const innerInfo = inspectGitCheckout(inner);
    if (innerInfo?.kind === "worktree" && innerInfo.commonGitDir !== null && (outerInfo === null || outerInfo.commonGitDir === innerInfo.commonGitDir)) {
      return inner;
    }
  }
  return options.preserveSpelling ? trimmedOuter : canonicalizePath(trimmedOuter);
}

// packages/core/lib/shell-quotes.mjs
var B_CMD_POS = 1 << 3;
var B_WORD_START = 1 << 4;
var B_CASE_PAT = 1 << 5;
var B_PAT_OPEN = 1 << 6;
var B_ARITH = 1 << 7;
var NEED_IN_SHIFT = 8;
var NEED_IN_MASK = 3 << NEED_IN_SHIFT;
var CASE_DEPTH_SHIFT = 10;
var CASE_DEPTH_UNIT = 1 << CASE_DEPTH_SHIFT;

// packages/core/lib/shell-targets.mjs
var IS_WIN32 = process.platform === "win32";

// packages/core/lib/shell-paths.mjs
function collectPatchPaths(text, out) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    for (const prefix of ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "]) {
      if (line.startsWith(prefix)) {
        const path = line.slice(prefix.length).trim();
        if (path) out.add(path);
      }
    }
  }
}

// packages/core/lib/trusted-binary.mjs
import { lstatSync as lstatSync4, realpathSync as realpathSync2, statSync as statSync2 } from "node:fs";
import { dirname as dirname4, isAbsolute as isAbsolute3, join as join4 } from "node:path";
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
  for (let d = dirname4(file); ; d = dirname4(d)) {
    out.push(d);
    if (dirname4(d) === d) return out;
  }
}
function candidateAncestors(candidate, dir, name) {
  return [...ancestorDirs(realpathSync2(candidate)), ...ancestorDirs(join4(realpathSync2(dir), name))];
}
function binaryCandidates(name, pathEnv) {
  if (typeof pathEnv !== "string" || pathEnv.length === 0) return [];
  const sep = process.platform === "win32" ? ";" : ":";
  const selfUid = typeof process.getuid === "function" ? process.getuid() : null;
  const out = [];
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    const candidate = join4(dir, name);
    let file;
    try {
      file = statSync2(candidate);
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
  const stats = { file, link: lstatSync4(candidate), dir: statSync2(dir) };
  if (file.uid === 0 && file.uid !== selfUid) {
    stats.ancestors = candidateAncestors(candidate, dir, name).map((d) => statSync2(d));
  }
  return stats;
}
function candidateRejection(dir, stats, selfUid, selfGid = null) {
  if (!isAbsolute3(dir)) return "it is reached through a relative PATH entry, which resolves inside the repository";
  if (dir.includes("node_modules")) return "it is inside node_modules, where a repository could have placed it";
  if (stats === null) return "its link or a directory above it could not be inspected";
  return selfUid === null ? null : ownershipRejection(stats, selfUid, selfGid);
}
function untrustedBinaryReason(name, pathEnv) {
  const all = binaryCandidates(name, pathEnv);
  if (all.length === 0 || all.some((c) => c.rejection === null)) return null;
  const { candidate, rejection } = all[0];
  return `${JSON.stringify(candidate)} was not run because ${rejection}. Install @adlc/cli globally (npm i -g @adlc/cli) as yourself or as root.`;
}
var HOOK_SECRET_ENV_VARS = Object.freeze([
  "ADLC_MANIFEST_KEY",
  "ADLC_MANIFEST_PRIVATE_KEY",
  "ADLC_ADMIN_KEY",
  "ADLC_SIGNING_KEY"
]);

// packages/core/lib/glob.mjs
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

// plugins/adlc-copilot/hooks/src/adlc-build-gate.mjs
function emitDeny(reason) {
  try {
    writeSync(1, `${JSON.stringify({ reason })}
`);
  } catch {
  }
  process.exit(0);
}
function fail2(message) {
  emitDeny(`adlc-build-gate: ${message}`);
}
process.on("uncaughtException", (error) => {
  emitDeny(`adlc-build-gate: internal error, denying to fail safe: ${error?.message ?? error}`);
});
process.on("unhandledRejection", (error) => {
  emitDeny(`adlc-build-gate: internal error, denying to fail safe: ${error?.message ?? error}`);
});
async function stdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}
function payloadRoot(payload, fallback) {
  const cwd = payload?.cwd;
  return typeof cwd === "string" && cwd.trim() !== "" ? resolve2(cwd) : fallback;
}
function realpathOrSelf(path) {
  try {
    return realpathSync3(path);
  } catch {
    return path;
  }
}
function resolveActiveTicketId2(root, env = process.env) {
  const resolved = resolveActiveTicketId({ root, env });
  if (!resolved.ok) fail2(resolved.message);
  return { id: resolved.value?.id ?? void 0 };
}
var TRUST_ROOT_PATHS = [".adlc/tickets.json", ".adlc/tickets/**", ".adlc/current-ticket.json"];
var MANIFEST_PATH = ".adlc/manifest.jsonl";
var HIGH_RISK_CATEGORIES = /* @__PURE__ */ new Set(["contract", "architecture"]);
function touchesAny(globs, paths) {
  return (globs ?? []).some((g) => paths.some((p) => g === p || globMatch(g, p)));
}
function deriveRiskSignals(ticket) {
  const t = ticket ?? {};
  const signals = [];
  if (t.risk === "high") signals.push("declared-risk-high");
  if (t.external === true) signals.push("external-system-effect");
  if (t.mutatesIdentity === true) signals.push("mutates-identity");
  if (t.scope !== void 0 && !Array.isArray(t.scope)) signals.push("malformed-scope");
  if (t.rails !== void 0 && !Array.isArray(t.rails)) signals.push("malformed-rails");
  const combinedGlobs = [
    ...Array.isArray(t.scope) ? t.scope : [],
    ...Array.isArray(t.rails) ? t.rails : []
  ];
  if (touchesAny(combinedGlobs, [MANIFEST_PATH])) signals.push("mutates-manifest");
  if (touchesAny(combinedGlobs, TRUST_ROOT_PATHS)) signals.push("touches-trust-root");
  if (HIGH_RISK_CATEGORIES.has(t.category)) signals.push(`high-risk-category:${t.category}`);
  return signals;
}
function computeRiskTier(ticket) {
  const signals = deriveRiskSignals(ticket);
  return { tier: signals.length > 0 ? "high" : "normal", signals };
}
var DEFAULT_DEPTH_THRESHOLD = 40;
var DEFAULT_BYTES_THRESHOLD = 8 * 1024 * 1024;
var MAX_SCAN_BYTES = 8 * 1024 * 1024;
function countToolCalls(text) {
  if (!text) return 0;
  const toolCallRecords = text.match(/"type"\s*:\s*"(?:tool_use|function_call|custom_tool_call|web_search_call|tool_search_call|image_generation_call)"/g) ?? [];
  const proseToolLines = text.match(/^[ \t]*(?:\[?(?:\d{4}-\d{2}-\d{2}[T ])?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?[ \t]+)?(?:Writing|Editing|Created)[ \t]+\S+/gim) ?? [];
  return toolCallRecords.length + proseToolLines.length;
}
function computeDepthSignal({ text, bytes } = {}) {
  const toolCallCount = countToolCalls(text ?? "");
  const resolvedBytes = typeof bytes === "number" ? bytes : Buffer.byteLength(text ?? "", "utf8");
  return { bytes: resolvedBytes, toolCallCount, depth: toolCallCount };
}
function isDegraded({ depth, sessionBytes, bytes, depthThreshold = DEFAULT_DEPTH_THRESHOLD, bytesThreshold = DEFAULT_BYTES_THRESHOLD }) {
  const resolvedBytes = typeof sessionBytes === "number" ? sessionBytes : bytes;
  const depthDegraded = typeof depth === "number" && depth >= depthThreshold;
  const bytesDegraded = typeof resolvedBytes === "number" && resolvedBytes >= bytesThreshold;
  return depthDegraded || bytesDegraded;
}
function fileSize(path) {
  let fd;
  try {
    fd = openSync3(path, "r");
    return fstatSync3(fd).size;
  } catch {
    return -1;
  } finally {
    if (fd !== void 0) {
      try {
        closeSync3(fd);
      } catch {
      }
    }
  }
}
function tailBytes(path, maxBytes) {
  let fd;
  try {
    fd = openSync3(path, "r");
    const { size } = fstatSync3(fd);
    const start = size > maxBytes ? size - maxBytes : 0;
    const len = size - start;
    const buf = Buffer.alloc(len);
    if (len > 0) readSync3(fd, buf, 0, len, start);
    let text = buf.toString("utf8");
    if (start > 0) {
      const nl = text.indexOf("\n");
      if (nl >= 0 && nl + 1 < text.length) text = text.slice(nl + 1);
    }
    return text;
  } catch {
    return null;
  } finally {
    if (fd !== void 0) {
      try {
        closeSync3(fd);
      } catch {
      }
    }
  }
}
var BYPASS_RECORD_ENV_ALLOWLIST = Object.freeze([
  "PATH",
  "HOME",
  "NODE_PATH",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "USER",
  "LOGNAME"
]);
var BYPASS_RECORD_TIMEOUT_MS = 5e3;
function allowlistedEnv(env) {
  return Object.fromEntries(
    BYPASS_RECORD_ENV_ALLOWLIST.filter((name) => env[name] !== void 0).map((name) => [name, env[name]])
  );
}
var MANIFEST_SCAN_MAX_FILES = 500;
var MANIFEST_SCAN_MAX_BYTES_PER_FILE = 1024 * 1024;
var MANIFEST_SCAN_DEADLINE_MS = 1e3;
function manifestChainIsSigned(repoRoot) {
  const startMs = Date.now();
  try {
    const files = [];
    const root = join5(repoRoot, ".adlc", "manifest.jsonl");
    if (existsSync3(root)) files.push(root);
    const segDir = join5(repoRoot, ".adlc", "manifest.d");
    if (existsSync3(segDir)) {
      if (!lstatSync5(segDir).isDirectory()) return true;
      const names = readdirSync(segDir);
      if (names.length > MANIFEST_SCAN_MAX_FILES) return true;
      for (const name of names) if (name.endsWith(".jsonl")) files.push(join5(segDir, name));
    }
    for (const file of files) {
      if (Date.now() - startMs > MANIFEST_SCAN_DEADLINE_MS) return true;
      const st = lstatSync5(file);
      if (!st.isFile() || st.size > MANIFEST_SCAN_MAX_BYTES_PER_FILE) return true;
      for (const line of readFileSync2(file, "utf8").split("\n")) {
        if (!line.trim()) continue;
        const entry = JSON.parse(line);
        if (entry && typeof entry.sig === "string" && entry.sig.length > 0) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}
function recordBuildGateBypass(ticketId, signals, depth, sessionBytes, { cwd } = {}) {
  if (manifestChainIsSigned(cwd ?? process.cwd())) return false;
  const adlcBinPath = resolveTrustedBinary("adlc", process.env.PATH);
  if (!adlcBinPath) return false;
  let binPath = adlcBinPath;
  try {
    binPath = realpathSync3(adlcBinPath);
  } catch {
  }
  const args = [
    binPath,
    "gate-manifest",
    "record",
    "build-gate-bypass",
    "--ticket",
    ticketId,
    "--data",
    JSON.stringify({ signals, depth, sessionBytes })
  ];
  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: allowlistedEnv(process.env),
    timeout: BYPASS_RECORD_TIMEOUT_MS,
    killSignal: "SIGKILL",
    ...cwd ? { cwd } : {}
  });
  return !!result && result.status === 0;
}
function decide({ ticket, transcriptPath, bypassRequested }) {
  const { tier, signals } = computeRiskTier(ticket);
  if (tier !== "high") return { decision: "allow", reason: `ticket risk tier is '${tier}'` };
  if (!transcriptPath || !existsSync3(transcriptPath)) {
    return { decision: "deny", reason: `active ticket is high-risk (${signals.join(", ")}) but no readable transcript_path was supplied \u2014 the context-fitness signal cannot be verified, failing closed` };
  }
  const sessionBytes = fileSize(transcriptPath);
  if (sessionBytes < 0) {
    return { decision: "deny", reason: `active ticket is high-risk (${signals.join(", ")}) but transcript_path could not be read \u2014 the context-fitness signal cannot be verified, failing closed` };
  }
  const windowText = sessionBytes > MAX_SCAN_BYTES ? tailBytes(transcriptPath, MAX_SCAN_BYTES) : readOptionalTranscript(transcriptPath);
  if (windowText == null) {
    return { decision: "deny", reason: `active ticket is high-risk (${signals.join(", ")}) but the transcript window could not be read \u2014 the context-fitness signal cannot be verified, failing closed` };
  }
  const depth = countToolCalls(windowText);
  const degraded = isDegraded({ depth, sessionBytes });
  if (!degraded) return { decision: "allow", reason: "high-risk ticket, but the context-fitness signal is not degraded" };
  if (bypassRequested) {
    return { decision: "pending-bypass", signals, depth, sessionBytes };
  }
  return {
    decision: "deny",
    reason: `active ticket is high-risk (${signals.join(", ")}) and this session's context-fitness signal is past threshold (depth=${depth}, sessionBytes=${sessionBytes}). Resume in a FRESH session (or an isolated subagent) rather than continuing here. To override deliberately, set ADLC_BUILD_GATE_BYPASS=1 (the bypass is recorded to the gate-manifest).`
  };
}
function readOptionalTranscript(path) {
  try {
    return readFileSync2(path, "utf8");
  } catch {
    return null;
  }
}
function collectDynamicTargets(value, baseDir, rootPayload = value, out = [], seen = /* @__PURE__ */ new Set()) {
  if (!value) return out;
  if (typeof value === "string") {
    const patches = /* @__PURE__ */ new Set();
    collectPatchPaths(value, patches);
    for (const p of patches) out.push(resolve2(baseDir, p));
    return out;
  }
  if (typeof value !== "object" || seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) collectDynamicTargets(item, baseDir, rootPayload, out, seen);
    return out;
  }
  const stripped = value === rootPayload ? (({ cwd: _envelopeCwd, ...rest }) => rest)(value) : value;
  for (const wd of extractAllToolWorkdirs(stripped)) {
    out.push(resolve2(baseDir, wd));
  }
  for (const [key, child] of Object.entries(value)) {
    if (["path", "filePath", "file_path", "target", "targetPath", "target_path"].includes(key) && typeof child === "string" && child.trim()) {
      out.push(resolve2(baseDir, child.trim()));
    } else if (["paths", "filePaths", "file_paths"].includes(key) && Array.isArray(child)) {
      for (const item of child) {
        if (typeof item === "string" && item.trim()) out.push(resolve2(baseDir, item.trim()));
        else collectDynamicTargets(item, baseDir, rootPayload, out, seen);
      }
    } else if (["command", "cmd", "patch", "input"].includes(key) && typeof child === "string") {
      const patches = /* @__PURE__ */ new Set();
      collectPatchPaths(child, patches);
      for (const p of patches) out.push(resolve2(baseDir, p));
    } else if (child && typeof child === "object") {
      collectDynamicTargets(child, baseDir, rootPayload, out, seen);
    }
  }
  return out;
}
function hasLocalDefaultTicketStore(dir) {
  return existsSync3(join5(dir, ".adlc", "tickets", ".store.json")) || existsSync3(join5(dir, ".adlc", "tickets.json"));
}
function sanitizeDiscoveryStoreOverride(rawOverride, startDir, baseCwd = startDir) {
  if (typeof rawOverride !== "string" || !rawOverride.trim()) return null;
  const trimmed2 = rawOverride.trim();
  const resolvedStart = resolve2(startDir);
  const boundary = findInnermostCheckoutRoot(resolvedStart, {
    storeOverride: null,
    requireStore: false,
    allowFileStart: true,
    preserveSpelling: true
  });
  const anchor = boundary ?? resolvedStart;
  const anchorInfo = inspectGitCheckout(canonicalizePath(anchor));
  const anchorParent = dirname5(resolve2(anchor));
  const enclosing = anchorParent !== resolve2(anchor) ? findInnermostCheckoutRoot(anchorParent, {
    storeOverride: null,
    requireStore: true,
    preserveSpelling: true
  }) : null;
  if (isAbsolute4(trimmed2)) {
    if (enclosing && isPathInside(trimmed2, enclosing) && !isPathInside(trimmed2, anchor)) {
      return null;
    }
    if ((anchorInfo?.kind === "worktree" || enclosing) && hasLocalDefaultTicketStore(anchor) && !isPathInside(trimmed2, anchor)) {
      return null;
    }
    return trimmed2;
  }
  const lexRel = relative2("/anchor", resolve2("/anchor", trimmed2));
  const escapesLexically = lexRel === ".." || lexRel.startsWith("../") || lexRel.startsWith("..\\") || isAbsolute4(lexRel);
  if (escapesLexically) {
    if (boundary && baseCwd) {
      const resolvedBase = resolve2(baseCwd);
      if (isPathInside(resolvedBase, boundary)) {
        const fromBase = resolve2(resolvedBase, trimmed2);
        if (isPathInside(fromBase, boundary) && existsSync3(fromBase)) {
          return fromBase;
        }
      }
    }
    return null;
  }
  if (boundary) {
    return isPathInside(resolve2(boundary, trimmed2), boundary) ? trimmed2 : null;
  }
  const atStart = resolve2(resolvedStart, trimmed2);
  if (existsSync3(atStart) && !isPathInside(atStart, resolvedStart)) return null;
  return trimmed2;
}
function envForCheckout(checkoutRoot, outerRoot, processCwd, baseEnv = process.env) {
  const next = { ...baseEnv };
  const sameAsPrimary = canonicalizePath(resolve2(checkoutRoot)) === canonicalizePath(resolve2(outerRoot));
  const checkoutInfo = inspectGitCheckout(canonicalizePath(resolve2(checkoutRoot)));
  const parentDir = dirname5(resolve2(checkoutRoot));
  const enclosingCheckout = parentDir !== resolve2(checkoutRoot) ? findInnermostCheckoutRoot(parentDir, {
    storeOverride: null,
    requireStore: true,
    preserveSpelling: true
  }) : null;
  const isNestedWorktree = checkoutInfo?.kind === "worktree" || enclosingCheckout !== null;
  const localStorePresent = hasLocalDefaultTicketStore(checkoutRoot);
  if (sameAsPrimary && !isNestedWorktree) {
    for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
      const val = next[key];
      if (typeof val !== "string" || !val.trim()) continue;
      const trimmed2 = val.trim();
      if (isAbsolute4(trimmed2)) continue;
      const fromCheckout = resolve2(checkoutRoot, trimmed2);
      if (isPathInside(fromCheckout, checkoutRoot)) {
        if (!existsSync3(fromCheckout) && isPathInside(processCwd, checkoutRoot) && isPathInside(resolve2(processCwd, trimmed2), checkoutRoot) && existsSync3(resolve2(processCwd, trimmed2))) {
          next[key] = resolve2(processCwd, trimmed2);
        }
        continue;
      }
      if (isPathInside(processCwd, checkoutRoot) && isPathInside(resolve2(processCwd, trimmed2), checkoutRoot) && existsSync3(resolve2(processCwd, trimmed2))) {
        next[key] = resolve2(processCwd, trimmed2);
      } else if (localStorePresent) {
        delete next[key];
      }
    }
    return next;
  }
  if (!sameAsPrimary && (!isPathInside(checkoutRoot, outerRoot) || existsSync3(join5(checkoutRoot, ".adlc", "current-ticket.json")))) {
    delete next.ADLC_TICKET;
  }
  for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
    const val = next[key];
    if (typeof val !== "string" || !val.trim()) continue;
    const trimmed2 = val.trim();
    const resolvedRel = resolve2(checkoutRoot, trimmed2);
    const keepRelative = !isAbsolute4(trimmed2) && isPathInside(resolvedRel, checkoutRoot) && existsSync3(resolvedRel);
    const fromBaseCwd = sameAsPrimary && !isAbsolute4(trimmed2) && isPathInside(processCwd, checkoutRoot) && isPathInside(resolve2(processCwd, trimmed2), checkoutRoot) && existsSync3(resolve2(processCwd, trimmed2)) ? resolve2(processCwd, trimmed2) : null;
    if (fromBaseCwd) {
      next[key] = fromBaseCwd;
      continue;
    }
    const outsideOuter = (sameAsPrimary || !isPathInside(trimmed2, outerRoot)) && (!enclosingCheckout || !isPathInside(trimmed2, enclosingCheckout) || isPathInside(trimmed2, checkoutRoot));
    const keepExternal = isAbsolute4(trimmed2) && outsideOuter && !localStorePresent;
    if (!keepRelative && !keepExternal) {
      delete next[key];
    }
  }
  return next;
}
function resolveCandidateBuildGateRoots(outerRoot, dynamicPaths, storeOverride) {
  const roots = /* @__PURE__ */ new Set();
  if (dynamicPaths.length === 0) {
    roots.add(outerRoot);
    return [...roots];
  }
  const nestedProbeStoreOverride = storeOverride && (!isAbsolute4(storeOverride) && (!isPathInside(resolve2(outerRoot, storeOverride), outerRoot) || !existsSync3(resolve2(outerRoot, storeOverride))) || isAbsolute4(storeOverride) && isPathInside(storeOverride, outerRoot)) ? null : storeOverride;
  const foreignStoreOverride = storeOverride && isAbsolute4(storeOverride) && !isPathInside(storeOverride, outerRoot) ? storeOverride : null;
  let anyOutsideNestedWorktree = false;
  for (const absTarget of dynamicPaths) {
    if (isPathInside(absTarget, outerRoot)) {
      const inner = preferInnermostCheckout(outerRoot, [absTarget], {
        storeOverride: nestedProbeStoreOverride,
        allowFileStart: true,
        preserveSpelling: true
      }) ?? outerRoot;
      roots.add(inner);
      if (inner === outerRoot) anyOutsideNestedWorktree = true;
    } else {
      anyOutsideNestedWorktree = true;
      const foreign = findInnermostCheckoutRoot(absTarget, {
        storeOverride: foreignStoreOverride,
        allowFileStart: true,
        requireStore: true,
        preserveSpelling: true
      });
      if (foreign) roots.add(foreign);
    }
  }
  if (anyOutsideNestedWorktree) roots.add(outerRoot);
  return [...roots];
}
async function main() {
  const rawPayload = await stdinJson();
  const payload = rawPayload && typeof rawPayload === "object" ? { ...rawPayload } : {};
  if (typeof payload.toolArgs === "string" && payload.tool_input === void 0) {
    try {
      payload.tool_input = JSON.parse(payload.toolArgs);
    } catch {
      payload.tool_input = payload.toolArgs;
    }
  }
  const processCwd = process.cwd();
  const toolCwd = payloadRoot(payload, processCwd);
  const rawStoreOverride = process.env.ADLC_TICKET_STORE ?? process.env.ADLC_TICKETS ?? null;
  const storeOverride = sanitizeDiscoveryStoreOverride(rawStoreOverride, toolCwd, processCwd);
  const outerRoot = findInnermostCheckoutRoot(toolCwd, { storeOverride, preserveSpelling: true }) ?? toolCwd;
  const dynamicPaths = collectDynamicTargets(payload, toolCwd, payload);
  const candidateRoots = resolveCandidateBuildGateRoots(outerRoot, dynamicPaths, storeOverride);
  const primaryDisplayRoot = candidateRoots[0] ?? outerRoot;
  if (realpathOrSelf(primaryDisplayRoot) !== realpathOrSelf(processCwd)) {
    console.error(`adlc-build-gate: resolving the repository from the payload cwd ${primaryDisplayRoot} (process cwd ${processCwd})`);
  }
  const adlcRoots = candidateRoots.filter(
    (r) => existsSync3(join5(r, ".adlc")) && ticketStoreExists(r, envForCheckout(r, outerRoot, processCwd))
  );
  if (adlcRoots.length === 0) process.exit(0);
  const bypassRequested = process.env.ADLC_BUILD_GATE_BYPASS === "1";
  const transcriptPath = payload.transcriptPath ?? payload.transcript_path ?? payload.logPath;
  for (const root of adlcRoots) {
    const checkoutEnv = envForCheckout(root, outerRoot, processCwd);
    const active = resolveActiveTicketId2(root, checkoutEnv);
    if (!active.id) continue;
    let ticket;
    try {
      ticket = loadTicketStoreReadOnly({ root, env: checkoutEnv }).tickets.find((t) => t.id === active.id);
    } catch (e) {
      fail2(`cannot read the ticket store (${e.message}) \u2014 active ticket ${active.id}'s risk cannot be verified, failing closed`);
    }
    if (!ticket) fail2(`active ticket ${active.id} not found in the ticket store \u2014 failing closed`);
    if (transcriptPath === void 0) continue;
    const result = decide({ ticket, transcriptPath, bypassRequested });
    if (result.decision === "allow") continue;
    if (result.decision === "pending-bypass") {
      if (recordBuildGateBypass(active.id, result.signals, result.depth, result.sessionBytes, { cwd: root })) continue;
      fail2("ADLC_BUILD_GATE_BYPASS is set but the override could not be recorded to the gate-manifest (is @adlc/cli installed and .adlc writable?). An unaudited bypass is refused \u2014 the build is blocked.");
    }
    fail2(result.reason);
  }
  if (transcriptPath === void 0) {
    console.error("adlc-build-gate: no session transcript exposed by Copilot (1.0.73) \u2014 context-fitness cannot be measured, so this gate is inert; allowing.");
  }
  process.exit(0);
}
function isDirectEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync3(fileURLToPath(import.meta.url)) === realpathSync3(resolve2(process.argv[1]));
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
}
var isMain = isDirectEntry();
if (isMain) {
  main().catch((err) => {
    fail2(`build-gate hook errored (${err?.message ?? "unknown"}) \u2014 failing closed`);
  });
}
export {
  BYPASS_RECORD_ENV_ALLOWLIST,
  DEFAULT_BYTES_THRESHOLD,
  DEFAULT_DEPTH_THRESHOLD,
  ancestorDirs,
  binaryCandidates,
  candidateAncestors,
  candidateRejection,
  candidateStats,
  computeDepthSignal,
  computeRiskTier,
  countToolCalls,
  decide,
  deriveRiskSignals,
  globMatch,
  isDegraded,
  manifestChainIsSigned,
  ownershipRejection,
  payloadRoot,
  recordBuildGateBypass,
  resolveTrustedBinary,
  untrustedBinaryReason
};
