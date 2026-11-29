#!/usr/bin/env node

// plugins/adlc-copilot/hooks/src/adlc-rails-guard.mjs
import { existsSync as existsSync3, realpathSync as realpathSync3, writeSync } from "node:fs";
import { isAbsolute as isAbsolute4, relative as relative3, resolve as resolve2, dirname as dirname4, basename as basename2, join as join5 } from "node:path";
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
function loadTicketStoreReadOnly({ root: root2 = ".", env = process.env } = {}) {
  const override = env.ADLC_TICKET_STORE ?? env.ADLC_TICKETS;
  if (override) {
    const path = isAbsolute(override) ? override : join(root2, override);
    return path.endsWith(".json") ? loadLegacy(path) : loadDirectory(path);
  }
  const legacy = join(root2, ".adlc/tickets.json");
  const directory = join(root2, ".adlc/tickets");
  const hasLegacy = existsSync(legacy);
  const hasDirectory = existsSync(join(directory, ".store.json"));
  if (hasLegacy === hasDirectory) throw new Error(hasLegacy ? "both legacy and directory ticket stores exist" : "no supported ticket store found");
  return hasLegacy ? loadLegacy(legacy) : loadDirectory(directory);
}

// packages/core/lib/railpath.mjs
import { lstatSync as lstatSync2, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute as isAbsolute2, join as join2, parse, relative } from "node:path";
var MAX_SYMLINK_HOPS = 40;
function realpathOr(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}
function segmentsOf(p) {
  return p.replace(/^[A-Za-z]:[\\/]?/, "").split(/[\\/]+/).filter(Boolean);
}
function lstatOrNull(p) {
  try {
    return lstatSync2(p);
  } catch {
    return null;
  }
}
function readlinkOrNull(p) {
  try {
    return readlinkSync(p);
  } catch {
    return null;
  }
}
function walk(start, segments) {
  const queue = [...segments];
  let cur = start;
  let exists = true;
  let hops = 0;
  while (queue.length > 0) {
    const seg = queue.shift();
    if (seg === ".") continue;
    if (seg === "..") {
      cur = join2(cur, "..");
      continue;
    }
    const next = join2(cur, seg);
    const st = exists ? lstatOrNull(next) : null;
    if (st?.isSymbolicLink()) {
      const target = ++hops > MAX_SYMLINK_HOPS ? null : readlinkOrNull(next);
      if (target === null) return null;
      if (isAbsolute2(target)) cur = parse(target).root;
      queue.unshift(...segmentsOf(target));
      continue;
    }
    if (!st) exists = false;
    cur = next;
  }
  return cur;
}
function resolveRailPath(filePath, root2) {
  const realRoot = realpathOr(root2);
  const start = isAbsolute2(filePath) ? parse(filePath).root : realRoot;
  const final = walk(start, segmentsOf(filePath)) ?? (isAbsolute2(filePath) ? filePath : join2(realRoot, filePath));
  return relative(realRoot, final).split("\\").join("/");
}

// packages/core/lib/workspace-root.mjs
import { existsSync as existsSync2, lstatSync as lstatSync3, readFileSync, readlinkSync as readlinkSync2, realpathSync as realpathSync2, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname as dirname2, isAbsolute as isAbsolute3, join as join3, relative as relative2, resolve } from "node:path";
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
function hasConflictingToolWorkdirs(args, baseDir = process.cwd()) {
  const candidates = extractAllToolWorkdirs(args);
  if (candidates.length <= 1) return false;
  const anchor = typeof baseDir === "string" && baseDir.trim() ? baseDir : process.cwd();
  const resolved = new Set(
    candidates.map((w) => canonicalizePath(isAbsolute3(w) ? w : resolve(anchor, w)))
  );
  return resolved.size > 1;
}
function canonicalizePath(targetPath) {
  const abs = resolve(targetPath);
  let cur = abs;
  const pending = [];
  const seen = /* @__PURE__ */ new Set();
  for (let guard = 0; guard < 64; guard += 1) {
    try {
      const realBase = realpathSync2(cur);
      return pending.length === 0 ? realBase : join3(realBase, ...pending);
    } catch {
      if (seen.has(cur)) return abs;
      seen.add(cur);
      try {
        if (lstatSync3(cur).isSymbolicLink()) {
          cur = resolve(dirname2(cur), readlinkSync2(cur));
          continue;
        }
      } catch {
      }
      const parent = dirname2(cur);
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
  const rel = relative2(canonicalizePath(parentPath), canonicalizePath(childPath));
  return rel === "" || !rel.startsWith("..") && !isAbsolute3(rel);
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
    const realGitDir = realpathSync2(resolvedGitDir);
    const realDir = realpathSync2(dir);
    const backRaw = readSmallRegularFile(join3(realGitDir, "gitdir"));
    const commonRaw = readSmallRegularFile(join3(realGitDir, "commondir"));
    if (backRaw && commonRaw) {
      const backTrimmed = backRaw.trim();
      const commonTrimmed = commonRaw.trim();
      if (backTrimmed && commonTrimmed) {
        const realBackDir = realpathSync2(dirname2(resolve(realGitDir, backTrimmed)));
        const realCommon = realpathSync2(resolve(realGitDir, commonTrimmed));
        const realWorktrees = realpathSync2(join3(realCommon, "worktrees"));
        const relWt = relative2(realWorktrees, realGitDir);
        const underWorktrees = relWt !== "" && !relWt.startsWith("..") && !isAbsolute3(relWt);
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
  if (typeof storeOverride === "string" && storeOverride.trim() && !isAbsolute3(storeOverride)) {
    return existsSync2(join3(dir, storeOverride.trim()));
  }
  return existsSync2(join3(dir, ".adlc", "tickets", ".store.json")) || existsSync2(join3(dir, ".adlc", "tickets.json"));
}
function hasExternalAbsoluteStore(storeOverride) {
  return typeof storeOverride === "string" && storeOverride.trim().length > 0 && isAbsolute3(storeOverride.trim()) && existsSync2(storeOverride.trim());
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
      startLexical = isSym ? dirname2(canonicalizePath(startLexical)) : dirname2(startLexical);
    }
  }
  if (pluginDir && isPathInside(startLexical, pluginDir)) return null;
  const startCanonical = canonicalizePath(startLexical);
  const realHome = typeof homeDir === "string" && homeDir.trim() ? canonicalizePath(homeDir) : null;
  const trimmedOverride = typeof storeOverride === "string" && storeOverride.trim() ? storeOverride.trim() : null;
  const isExternalOverride = trimmedOverride !== null && isAbsolute3(trimmedOverride);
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
    const parent = dirname2(rawCur);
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

// packages/tickets/lib/pointer.mjs
import { lstatSync as lstatSync4, openSync as openSync2, fstatSync as fstatSync2, readSync as readSync2, closeSync as closeSync2, constants as fsConstants2 } from "node:fs";
import { dirname as dirname3, join as join4 } from "node:path";
var CURRENT_TICKET_FILE = ".adlc/current-ticket.json";
var MAX_POINTER_BYTES = 64 * 1024;
var ABSENT = /* @__PURE__ */ Symbol("pointer-absent");
function readPointerFileBounded(path) {
  let parentLst;
  try {
    parentLst = lstatSync4(dirname3(path));
  } catch (err) {
    return err && err.code === "ENOENT" ? ABSENT : null;
  }
  if (!parentLst.isDirectory()) return null;
  let lst;
  try {
    lst = lstatSync4(path);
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
function readActiveTicketPointer(root2 = ".") {
  const path = join4(root2, CURRENT_TICKET_FILE);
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
function resolveActiveTicketId({ root: root2 = ".", env = process.env } = {}) {
  const pointer = readActiveTicketPointer(root2);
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
function resolveActiveTicketAgainst(snapshot2, { root: root2 = ".", env = process.env, allowLegacyPointer = false } = {}) {
  const resolved = resolveActiveTicketId({ root: root2, env });
  if (!resolved.ok) return resolved;
  if (resolved.value === null) return ok(null);
  const { id, pointerPresent, ticketHash: ticketHash2, legacyString, deprecatedAlias } = resolved.value;
  const ticket = snapshot2.get(id);
  if (!ticket) {
    return invalid("ACTIVE_TICKET_MISSING", `active ticket "${id}" is not in the ticket store`);
  }
  const expected = snapshot2.ticketHashes[id];
  const warnings = [];
  if (deprecatedAlias) {
    warnings.push(
      `${CURRENT_TICKET_FILE} uses the deprecated "${deprecatedAlias}" key; rewrite it as {"id":"${id}","ticketHash":"${expected}"} ("${deprecatedAlias}" is removed in 2.0).`
    );
  }
  if (pointerPresent) {
    if (!ticketHash2) {
      const detail = legacyString ? "a legacy bare-string pointer pins no ticketHash" : `${CURRENT_TICKET_FILE} pins no ticketHash`;
      if (!allowLegacyPointer) {
        return invalid(
          "ACTIVE_TICKET_HASH_MISSING",
          `${detail}; it must pin ticketHash so a ticket changing after selection is detectable. Expected {"id":"${id}","ticketHash":"${expected}"}.`
        );
      }
      warnings.push(`${detail}; a ticket changing after selection cannot be detected. Expected ticketHash "${expected}". Strict in 2.0.`);
    } else if (ticketHash2 !== expected) {
      return conflict(
        "ACTIVE_TICKET_STALE",
        `active ticket "${id}" changed after selection (pointer pins ${ticketHash2}, store has ${expected}). Re-select the ticket to confirm you intend to build against the new contract.`
      );
    }
  }
  return ok({
    id,
    ticket,
    ticketHash: expected,
    storeHash: snapshot2.hash,
    warnings,
    ...deprecatedAlias ? { deprecatedAlias } : {}
  });
}

// packages/core/lib/shell.mjs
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
function shellTokens(text) {
  const tokens = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([^\s;&|<>]+)/g;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}
function looksPathLike(value) {
  return !value.startsWith("-") && !value.includes("=") && /^[A-Za-z0-9_./@+-]+$/.test(value) && (/[/\\]/.test(value) || /\.[A-Za-z0-9]+$/.test(value));
}
function looksBarePathLike(value) {
  return !value.startsWith("-") && !value.includes("=") && /^[A-Za-z0-9_./@+-]+$/.test(value);
}
function keyValuePath(value) {
  const match = value.match(/^(?:--?[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)=(.+)$/);
  if (!match) return null;
  const path = match[1].replace(/^["']|["']$/g, "");
  return looksPathLike(path) ? path : null;
}
function hasUnquotedFileRedirect(text) {
  const s = String(text ?? "");
  let quote = null;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === null && c === "\\") {
      i += 1;
      continue;
    }
    if (quote === null && (c === "'" || c === '"')) {
      quote = c;
      continue;
    }
    if (quote !== null) {
      if (quote === '"' && c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === ">") {
      let j = s[i + 1] === ">" ? i + 2 : i + 1;
      while (s[j] === " " || s[j] === "	") j += 1;
      if (s[j] !== void 0 && s[j] !== "&") return true;
    }
  }
  return false;
}
function shellHasMutation(text) {
  return /(^|[\s;&|])(?:>>?|[0-9]>>?|[0-9]>)\s*\S+/.test(text) || hasUnquotedFileRedirect(text) || /\b(?:tee|touch|rm|mv|cp|install|dd|truncate|rsync|chmod|chown|ln|mkdir|mktemp|shred)\b/.test(text) || /\bcurl\b[^;&|]*(?:\s-[oO]\b|\s--output\b|\s--remote-name\b)/.test(text) || /\bwget\b[^;&|]*(?:\s-O\b|\s--output-document\b)/.test(text) || /\bgit\s+(?:apply|am|checkout|restore|reset|clean|merge|rebase|cherry-pick|stash|commit)\b/.test(text) || /\b(?:patch|tar|unzip)\b/.test(text) || /\bfind\b[^;&|]*(?:-delete|-exec(?:dir)?\b|-ok(?:dir)?\b)/.test(text) || /\b(?:sed|perl)\s+[^;&|]*-(?:i|p?i)\b/.test(text) || // GNU sed's `w` command accepts the filename with no space (verified
  // against the real binary). `\s*` deliberately over-matches some ordinary
  // substitution text in exchange — this classifier already errs toward
  // "mutating" on ambiguity. The boundary before `w` accepts a digit too
  // (`(?<=[0-9])`, not just `\b`): a line-address write (`1w file`, `1,5w
  // file` — real sed syntax, verified against the real binary) has a DIGIT
  // immediately before `w`, and digits are word characters, so plain `\b`
  // never fires there. Every other address form (`$w`, `/re/w`, `!w`) is
  // already a non-word character before `w`, where `\b` already matches.
  /\bsed\b[^;&|]*(?:"[^"\n]*(?:\b|(?<=[0-9]))w\s*\S+[^"\n]*"|'[^'\n]*(?:\b|(?<=[0-9]))w\s*\S+[^'\n]*')/.test(text) || /\bawk\b[^;&|]*(?:\s-i(?:\s|=)|\s--in-place\b)/.test(text) || /\b(?:node|python3?|ruby)\b[^;&|]*(?:writeFile|appendFile|rmSync|renameSync|copyFile|truncateSync|mkdirSync|write_text|write_bytes)/.test(text) || /\bopen\s*\([^)]*,\s*['"][^'"]*[wax+][^'"]*['"]/.test(text) || /\bFile\.(?:write|open)\b/.test(text);
}
var SINGLE_LITERAL_INTERPRETER_WRITES = [
  /^\s*node\s+(?:-[ep]|--eval|--print)\s+"require\('(?:node:)?fs'\)\.(?:writeFileSync|appendFileSync)\('([A-Za-z0-9_./-]+)',\s*'[^'"\\$`\r\n]*'\);?"\s*$/,
  /^\s*node\s+(?:-[ep]|--eval|--print)\s+'require\("(?:node:)?fs"\)\.(?:writeFileSync|appendFileSync)\("([A-Za-z0-9_./-]+)",\s*"[^'"\\$`\r\n]*"\);?'\s*$/,
  /^\s*python3?\s+-c\s+"open\('([A-Za-z0-9_./-]+)',\s*'[wa]'\)\.write\('[^'"\\$`\r\n]*'\)"\s*$/,
  /^\s*python3?\s+-c\s+'open\("([A-Za-z0-9_./-]+)",\s*"[wa]"\)\.write\("[^'"\\$`\r\n]*"\)'\s*$/,
  /^\s*ruby\s+-e\s+"File\.write\('([A-Za-z0-9_./-]+)',\s*'[^'"\\$`\r\n]*'\)"\s*$/,
  /^\s*ruby\s+-e\s+'File\.write\("([A-Za-z0-9_./-]+)",\s*"[^'"\\$`\r\n]*"\)'\s*$/
];
function singleLiteralInterpreterWriteTarget(text) {
  for (const re of SINGLE_LITERAL_INTERPRETER_WRITES) {
    const m = re.exec(text);
    if (m) return m[1];
  }
  return null;
}
function shellHasOpaqueMutation(text) {
  const cmd = String(text ?? "");
  const hasSingleLiteralWrite = singleLiteralInterpreterWriteTarget(cmd) !== null;
  return /\bgit\s+(?:apply|am|checkout|restore|reset|clean|merge|rebase|cherry-pick|stash|commit)\b/.test(cmd) || /\b(?:patch|tar|unzip)\b/.test(cmd) || /\b(?:sh|bash|dash|zsh|ksh)\b[^;&|]*\s-[a-zA-Z]*c\b/.test(cmd) || /(?:^|[;&|()\n]\s*)(?:eval|exec|source)\s+\S+/.test(cmd) || /(?:^|[;&|()\n]\s*)\.\s+\S+/.test(cmd) || /\bnode\b[^;&|]*\s(?:-r|--require|--import|--loader)(?:=|\s|$)/.test(cmd) || /\bperl\b[^;&|]*\s-[a-zA-Z]*[ei]\b/.test(cmd) || /\blua\b[^;&|]*\s-e\b/.test(cmd) || /\bphp\b[^;&|]*\s-r\b/.test(cmd) || /\bdeno\s+eval\b/.test(cmd) || /\bbun\b[^;&|]*\s-e\b/.test(cmd) || !hasSingleLiteralWrite && (/\bnode\b[^;&|]*\s(?:-[ep]|--eval|--print)(?:=|\s|$)/.test(cmd) || /\bpython3?\b[^;&|]*\s-c\b/.test(cmd) || /\bruby\b[^;&|]*\s-e\b/.test(cmd));
}
function splitOnUnquotedSeparators(text) {
  const segments = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote === null && c === "\\") {
      current += c + (text[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (quote === null && (c === "'" || c === '"')) {
      quote = c;
      current += c;
      continue;
    }
    if (quote !== null) {
      if (quote === '"' && c === "\\") {
        current += c + (text[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      current += c;
      continue;
    }
    if (c === "&" && text[i + 1] === "&" || c === "|" && text[i + 1] === "|") {
      segments.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (c === ";" || c === "&" || c === "|" || c === "\n") {
      segments.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  if (quote !== null) return null;
  segments.push(current);
  return segments;
}
var MUTATING_BRANCH_FLAGS = /* @__PURE__ */ new Set([
  "-d",
  "-D",
  "--delete",
  "-m",
  "-M",
  "--move",
  "-c",
  "-C",
  "--copy",
  "-f",
  "--force",
  "-u",
  "--set-upstream-to",
  "--unset-upstream",
  "--edit-description"
]);
var READONLY_BRANCH_FLAGS = /* @__PURE__ */ new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--show-current",
  "--color",
  "--no-color"
]);
var LISTING_BRANCH_FLAGS = /* @__PURE__ */ new Set([
  "-l",
  "--list",
  "--contains",
  "--no-contains",
  "--merged",
  "--no-merged"
]);
function isReadOnlyGitBranch(segment) {
  const tokens = shellTokens(segment);
  if (tokens[0] !== "git" || tokens[1] !== "branch") return false;
  const args = tokens.slice(2);
  if (args.some((token) => MUTATING_BRANCH_FLAGS.has(token) || token.startsWith("--set-upstream-to="))) {
    return false;
  }
  const everyReadOnly = args.every((token) => READONLY_BRANCH_FLAGS.has(token) || READONLY_BRANCH_FLAGS.has(token.split("=")[0]));
  const hasListing = args.some((token) => LISTING_BRANCH_FLAGS.has(token) || LISTING_BRANCH_FLAGS.has(token.split("=")[0]));
  return everyReadOnly || hasListing;
}
var NODE_TEST_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "--test-reporter",
  "--test-reporter-destination",
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-shard"
]);
var NODE_TEST_FORBIDDEN_FLAGS = /^(?:-[epr]|--(?:eval|print|require|import|loader|experimental-loader))(?:=|$)/;
var SAFE_TEST_TARGET_RE = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)|\.(?:test|spec)\.[^/]+$/i;
function isReadOnlyNodeTest(segment) {
  const tokens = shellTokens(segment);
  if (tokens[0] !== "node" || tokens[1] !== "--test") return false;
  const rest = tokens.slice(2);
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i];
    if (NODE_TEST_FORBIDDEN_FLAGS.test(tok)) return false;
    if (NODE_TEST_VALUE_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (tok.startsWith("-")) continue;
    if (!SAFE_TEST_TARGET_RE.test(tok.replace(/\\/g, "/"))) return false;
  }
  return true;
}
function shellIsPositivelyReadOnly(text) {
  const normalized = String(text ?? "").trim();
  if (normalized === "") return true;
  const readOnlyPrefix = /^(?:git\s+(?:status|diff|show|log|rev-parse|ls-files)\b|pwd\b|ls\b|rg\b|grep\b|cat\b|sed\s+-n\b|head\b|tail\b|wc\b|nl\b|node\s+--check\b|npm\s+(?:test|run\s+test)\b|adlc\s+(?:hollow-test|rails-guard|flail-detector|preflight|run\s+p[34])\b)/;
  const adlcRecordOption = /^adlc\s+.*(?:^|[\s"'])--record(?:$|=[\s\S]*|[\s"'])/;
  const segments = splitOnUnquotedSeparators(normalized);
  if (segments === null) return false;
  return segments.map((s) => s.trim()).filter((s) => s !== "").every((segment) => {
    if (/(?:^|[;&|()\s])GIT_EXTERNAL_DIFF=/.test(segment)) return false;
    if (/^git\s+.*(?:^|[\s"'])--(?:ext-diff|textconv)(?:$|[\s"'])/.test(segment)) return false;
    if (adlcRecordOption.test(segment)) return false;
    return isReadOnlyGitBranch(segment) || isReadOnlyNodeTest(segment) || readOnlyPrefix.test(segment);
  });
}
function shellHasWriteOption(text) {
  return /(?:^|[\s"'])--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob)['"]?(?:=|\s+)\S+/.test(text);
}
function shellChangesCwd(text) {
  return /(^|[\s;&|()])(?:cd|pushd|popd)\b/.test(text);
}
function shellHasExpansion(text) {
  return /(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$\(|`|[*?]|\[[^\]\n]+\])/.test(text);
}
function collectShellPaths(text, out) {
  const interpTarget = singleLiteralInterpreterWriteTarget(text);
  if (interpTarget) out.add(interpTarget);
  const redirectPattern = /(?:[0-9])?>>?\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))/g;
  let redirect;
  while ((redirect = redirectPattern.exec(text)) !== null) {
    out.add(redirect[1] ?? redirect[2] ?? redirect[3]);
  }
  const quotedPathPattern = /["'`]([^"'`\n]*[/\\][^"'`\n]*)["'`]/g;
  let quoted;
  while ((quoted = quotedPathPattern.exec(text)) !== null) {
    const value = quoted[1];
    if (looksPathLike(value)) out.add(value);
  }
  const sedWritePattern = /\bsed\b[^;&|]*(?:"[^"\n]*(?:\b|(?<=[0-9]))w\s*([A-Za-z0-9_./@+-]+)[^"\n]*"|'[^'\n]*(?:\b|(?<=[0-9]))w\s*([A-Za-z0-9_./@+-]+)[^'\n]*')/g;
  let sedWrite;
  while ((sedWrite = sedWritePattern.exec(text)) !== null) {
    const value = sedWrite[1] ?? sedWrite[2];
    if (value && looksPathLike(value)) out.add(value);
  }
  for (const token of shellTokens(text)) {
    const path = keyValuePath(token);
    if (path) out.add(path);
    else if (looksPathLike(token)) out.add(token);
    else if (looksBarePathLike(token)) out.add(token);
  }
}
function classifyShellCommand(text) {
  const command = String(text ?? "");
  const readOnly = shellIsPositivelyReadOnly(command);
  const mutating = shellHasMutation(command);
  const paths = /* @__PURE__ */ new Set();
  if (mutating) collectShellPaths(command, paths);
  return {
    readOnly: readOnly && !mutating,
    mutating,
    opaque: shellHasOpaqueMutation(command),
    changesCwd: shellChangesCwd(command),
    expands: shellHasExpansion(command),
    writeOption: shellHasWriteOption(command),
    paths: [...paths]
  };
}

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

// plugins/adlc-copilot/hooks/src/adlc-rails-guard.mjs
function emitDeny(reason) {
  try {
    writeSync(1, `${JSON.stringify({ reason })}
`);
  } catch {
  }
  process.exit(0);
}
function fail2(message) {
  emitDeny(`adlc-rails-guard: ${message}`);
}
function notice(message) {
  console.error(`adlc-rails-guard: ${message}`);
}
process.on("uncaughtException", (error) => {
  emitDeny(`adlc-rails-guard: internal error, denying to fail safe: ${error?.message ?? error}`);
});
process.on("unhandledRejection", (error) => {
  emitDeny(`adlc-rails-guard: internal error, denying to fail safe: ${error?.message ?? error}`);
});
function normalizeCopilotPayload(raw) {
  if (!raw || typeof raw !== "object") return {};
  const payload = { ...raw };
  const name = raw.toolName ?? raw.tool_name ?? raw.tool ?? raw.name;
  if (name && !payload.tool_name) payload.tool_name = name;
  let args = raw.toolArgs ?? raw.tool_input ?? raw.arguments ?? raw.input;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
    }
  }
  if (args !== void 0 && payload.tool_input === void 0) payload.tool_input = args;
  return payload;
}
function collectStructuredTargets(value, defaultBase, rootPayload = value, inheritedWorkdirs = [], out = []) {
  const emitWithWorkdirs = (raw, workdirs) => {
    if (!raw.trim()) return;
    const [firstWorkdir] = workdirs;
    const base = firstWorkdir ? resolve2(defaultBase, firstWorkdir) : defaultBase;
    const candidateBases = workdirs.length > 0 ? workdirs.map((wd) => resolve2(defaultBase, wd)) : [defaultBase];
    out.push({
      raw,
      base,
      abs: resolve2(base, raw),
      probeAbs: candidateBases.map((b) => resolve2(b, raw)),
      isShellVerb: false
    });
  };
  if (typeof value === "string") {
    const patches = /* @__PURE__ */ new Set();
    collectPatchPaths(value, patches);
    for (const p of patches) emitWithWorkdirs(p, inheritedWorkdirs);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStructuredTargets(item, defaultBase, rootPayload, inheritedWorkdirs, out);
    }
    return out;
  }
  const directWorkdirs = extractAllToolWorkdirs(stripEnvelopeCwd(value, rootPayload));
  const activeWorkdirs = directWorkdirs.length > 0 ? directWorkdirs : inheritedWorkdirs;
  const emitFromNode = (raw) => emitWithWorkdirs(raw, activeWorkdirs);
  for (const [key, child] of Object.entries(value)) {
    if (["path", "filePath", "file_path", "target", "targetPath", "target_path"].includes(key) && typeof child === "string") {
      emitFromNode(child);
    } else if (["paths", "filePaths", "file_paths"].includes(key) && Array.isArray(child)) {
      for (const item of child) {
        if (typeof item === "string") emitFromNode(item);
        else collectStructuredTargets(item, defaultBase, rootPayload, activeWorkdirs, out);
      }
    } else if (key === "input" && typeof child === "string") {
      const patches = /* @__PURE__ */ new Set();
      collectPatchPaths(child, patches);
      for (const p of patches) emitFromNode(p);
      if (looksPathLike(child) || looksBarePathLike(child)) emitFromNode(child);
    } else if (["command", "cmd", "patch"].includes(key) && typeof child === "string") {
      const patches = /* @__PURE__ */ new Set();
      collectPatchPaths(child, patches);
      for (const p of patches) emitFromNode(p);
    } else {
      collectStructuredTargets(child, defaultBase, rootPayload, activeWorkdirs, out);
    }
  }
  return out;
}
function collectCommandText(value, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectCommandText(item, out);
    return out;
  }
  for (const [key, child] of Object.entries(value)) {
    if (["command", "cmd", "input", "script", "chars"].includes(key) && typeof child === "string") {
      out.push(child);
    } else {
      collectCommandText(child, out);
    }
  }
  return out;
}
function stripEnvelopeCwd(value, rootPayload) {
  if (value !== rootPayload || !value || typeof value !== "object" || Array.isArray(value)) return value;
  const { cwd: _envelopeCwd, ...rest } = value;
  return rest;
}
function hasShellWorkdirConflict(value, baseDir, rootPayload = value) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasShellWorkdirConflict(item, baseDir, rootPayload));
  }
  if (hasConflictingToolWorkdirs(stripEnvelopeCwd(value, rootPayload), baseDir)) {
    return true;
  }
  for (const child of Object.values(value)) {
    if (child && typeof child === "object" && hasShellWorkdirConflict(child, baseDir, rootPayload)) {
      return true;
    }
  }
  return false;
}
function allShellWorkdirs(value, rootPayload = value, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) allShellWorkdirs(item, rootPayload, out);
    return out;
  }
  for (const wd of extractAllToolWorkdirs(stripEnvelopeCwd(value, rootPayload))) {
    if (!out.includes(wd)) out.push(wd);
  }
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") allShellWorkdirs(child, rootPayload, out);
  }
  return out;
}
function railMatchesPath(rail, path) {
  if (path === "" || path === ".") return true;
  if (path === ".." || path.startsWith("../")) return true;
  if (globMatch(rail, path)) return true;
  if (rail === path || rail.startsWith(`${path}/`)) return true;
  const railSegs = rail.split("/");
  for (let i = 1; i < railSegs.length; i += 1) {
    if (globMatch(railSegs.slice(0, i).join("/"), path)) return true;
  }
  return false;
}
function toolName(payload) {
  return payload.tool_name ?? payload.toolName ?? payload.tool ?? payload.name ?? payload.recipient_name ?? "";
}
var NON_MUTATING_TOOL_NAMES = /* @__PURE__ */ new Set(["adlc_gate", "adlc_prosecute", "todo_write", "fetch"]);
var NON_FS_UI_TOOL_NAMES = /* @__PURE__ */ new Set(["update_steps", "todo_write", "task_boundary", "enter_plan_mode", "exit_plan_mode"]);
function isShellToolName(name) {
  return /(^|\.)(bash|shell|exec|exec_command|run_command|run_shell_command|run_terminal_cmd|write_stdin)$/i.test(String(name));
}
function collectShellInvocations(value, out = [], rootPayload = value) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectShellInvocations(item, out, rootPayload);
    return out;
  }
  if (isShellToolName(toolName(value))) {
    const name = String(toolName(value));
    const workdirs = allShellWorkdirs(value, rootPayload);
    const workdir = workdirs[0] ?? null;
    for (const commandText of collectCommandText(value)) {
      out.push({ commandText, workdir, workdirs, name });
    }
    return out;
  }
  for (const child of Object.values(value)) collectShellInvocations(child, out, rootPayload);
  return out;
}
async function stdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
function resolveActiveTicketId2(root2, env = process.env) {
  const resolved = resolveActiveTicketId({ root: root2, env });
  if (!resolved.ok) fail2(resolved.message);
  return { id: resolved.value?.id ?? void 0 };
}
function payloadRoot(payload, fallback) {
  const cwd = payload?.cwd;
  return typeof cwd === "string" && cwd.trim() !== "" ? resolve2(cwd) : fallback;
}
function safeRealpath(fp) {
  try {
    return realpathSync3(fp);
  } catch {
    const parent = dirname4(fp);
    if (parent === fp) return fp;
    try {
      return resolve2(safeRealpath(parent), basename2(fp));
    } catch {
      return fp;
    }
  }
}
var MAX_PAYLOAD_DEPTH = 64;
function exceedsDepth(rootNode, maxDepth) {
  const stack = [{ node: rootNode, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (depth >= maxDepth) return true;
    const children = Array.isArray(node) ? node : Object.values(node);
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (child && typeof child === "object") {
        stack.push({ node: child, depth: depth + 1 });
      }
    }
  }
  return false;
}
function normalizePath(path, baseCwd = root, repoRoot = root) {
  const normalized = path.replaceAll("\\", "/");
  const candidate = resolve2(baseCwd, normalized);
  const projectRelative = resolveRailPath(candidate, repoRoot);
  if (!projectRelative.startsWith("..")) return projectRelative;
  return isAbsolute4(normalized) || isPathInside(baseCwd, repoRoot) ? normalized : projectRelative;
}
async function main() {
  let payload = {};
  const raw = await stdinText();
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      fail2(`malformed hook payload JSON: ${err.message}`);
    }
  }
  payload = normalizeCopilotPayload(payload);
  if (exceedsDepth(payload, MAX_PAYLOAD_DEPTH)) {
    fail2(`hook payload nesting exceeds ${MAX_PAYLOAD_DEPTH} levels \u2014 refusing to classify it`);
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
    const anchorParent = dirname4(resolve2(anchor));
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
    const lexRel = relative3("/anchor", resolve2("/anchor", trimmed2));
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
  const processCwd = process.cwd();
  const toolCwd = payloadRoot(payload, processCwd);
  const rawStoreOverride = process.env.ADLC_TICKET_STORE ?? process.env.ADLC_TICKETS ?? null;
  const storeOverride = sanitizeDiscoveryStoreOverride(rawStoreOverride, toolCwd, processCwd);
  const root2 = findInnermostCheckoutRoot(toolCwd, { storeOverride, preserveSpelling: true }) ?? toolCwd;
  if (safeRealpath(root2) !== safeRealpath(processCwd)) {
    notice(`resolving the repository from the payload cwd ${root2} (process cwd ${processCwd})`);
  }
  const explicitEnforcement = process.env.ADLC_P4_ENFORCEMENT;
  if (explicitEnforcement === "0") {
    notice("P4 rail hook explicitly disabled");
    process.exit(0);
  }
  if (explicitEnforcement !== void 0 && explicitEnforcement !== "1") {
    fail2("ADLC_P4_ENFORCEMENT must be 0, 1, or unset");
  }
  const structuredTargets = collectStructuredTargets(payload, toolCwd, payload);
  const allPayloadWorkdirs = allShellWorkdirs(payload, payload).map((wd) => resolve2(toolCwd, wd));
  const shellInvocations = collectShellInvocations(payload);
  const shellTool = shellInvocations.length > 0;
  const nestedProbeStoreOverride = storeOverride && (!isAbsolute4(storeOverride) && (!isPathInside(resolve2(root2, storeOverride), root2) || !existsSync3(resolve2(root2, storeOverride))) || isAbsolute4(storeOverride) && isPathInside(storeOverride, root2)) ? null : storeOverride;
  const foreignStoreOverride = storeOverride && isAbsolute4(storeOverride) && !isPathInside(storeOverride, root2) ? storeOverride : null;
  function envForCheckout(checkoutRoot) {
    const next = { ...process.env };
    const sameAsPrimary = canonicalizePath(resolve2(checkoutRoot)) === canonicalizePath(resolve2(root2));
    const checkoutInfo = inspectGitCheckout(canonicalizePath(resolve2(checkoutRoot)));
    const parentDir = dirname4(resolve2(checkoutRoot));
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
    if (!sameAsPrimary && (!isPathInside(checkoutRoot, root2) || existsSync3(join5(checkoutRoot, ".adlc", "current-ticket.json")))) {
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
      const outsideOuter = (sameAsPrimary || !isPathInside(trimmed2, root2)) && (!enclosingCheckout || !isPathInside(trimmed2, enclosingCheckout) || isPathInside(trimmed2, checkoutRoot));
      const keepExternal = isAbsolute4(trimmed2) && outsideOuter && !localStorePresent;
      if (!keepRelative && !keepExternal) {
        delete next[key];
      }
    }
    return next;
  }
  function loadCheckoutRails(checkoutRoot) {
    const checkoutEnv = envForCheckout(checkoutRoot);
    const activeTicket = resolveActiveTicketId2(checkoutRoot, checkoutEnv);
    const ticketId = activeTicket.id;
    if (!ticketId) return { active: false, reason: "no-ticket" };
    let snapshot2;
    try {
      snapshot2 = loadTicketStoreReadOnly({ root: checkoutRoot, env: checkoutEnv });
    } catch (error) {
      fail2(`ticket store failed to load: ${error.message}`);
    }
    const ticket = snapshot2.tickets.find((t) => t.id === ticketId);
    if (!ticket) fail2(`unknown active ticket: ${ticketId}`);
    const activeAgainstStore = resolveActiveTicketAgainst(snapshot2, { root: checkoutRoot, env: checkoutEnv, allowLegacyPointer: true });
    if (!activeAgainstStore.ok) fail2(activeAgainstStore.message);
    const ticketsPath = checkoutEnv.ADLC_TICKET_STORE ?? checkoutEnv.ADLC_TICKETS ?? (snapshot2.backend === "directory" ? ".adlc/tickets" : ".adlc/tickets.json");
    const declaredRails = ticket.rails ?? [];
    if (explicitEnforcement !== "1" && ticket.completed === true) {
      return { active: false, reason: "completed", ticketId };
    }
    if (declaredRails.length === 0) {
      return { active: false, reason: "no-rails", ticketId };
    }
    const rails = [
      ...declaredRails,
      snapshot2.backend === "directory" ? ".adlc/tickets/**" : normalizePath(ticketsPath, checkoutRoot, checkoutRoot),
      ".adlc/current-ticket.json"
    ];
    return { active: true, ticketId, rails };
  }
  const primaryState = loadCheckoutRails(root2);
  const shellProbePaths = [];
  for (const { commandText, workdirs } of shellInvocations) {
    const sp = /* @__PURE__ */ new Set();
    collectShellPaths(commandText, sp);
    const candidateWorkdirs = workdirs && workdirs.length > 0 ? workdirs : [null];
    for (const wd of candidateWorkdirs) {
      const shellBase = wd ? resolve2(toolCwd, wd) : toolCwd;
      shellProbePaths.push(shellBase);
      for (const p of sp) shellProbePaths.push(resolve2(shellBase, p));
    }
  }
  const absProbeTargets = [
    ...structuredTargets.flatMap((t) => t.probeAbs),
    ...allPayloadWorkdirs,
    ...shellProbePaths
  ];
  const nestedRoots = /* @__PURE__ */ new Set();
  for (const absTarget of absProbeTargets) {
    const candidateRoot = isPathInside(absTarget, root2) ? preferInnermostCheckout(root2, [absTarget], {
      storeOverride: nestedProbeStoreOverride,
      allowFileStart: true,
      preserveSpelling: true
    }) : findInnermostCheckoutRoot(absTarget, {
      storeOverride: foreignStoreOverride,
      allowFileStart: true,
      requireStore: true,
      preserveSpelling: true
    });
    if (candidateRoot && candidateRoot !== root2) nestedRoots.add(candidateRoot);
  }
  const allNestedStates = /* @__PURE__ */ new Map();
  const nestedStates = /* @__PURE__ */ new Map();
  for (const nr of nestedRoots) {
    const st = loadCheckoutRails(nr);
    allNestedStates.set(nr, st);
    if (st.active) nestedStates.set(nr, st);
  }
  if (!primaryState.active && nestedStates.size === 0) {
    if (!shellTool && structuredTargets.length === 0 && !hasShellWorkdirConflict(payload, toolCwd) && NON_FS_UI_TOOL_NAMES.has(String(toolName(payload)).trim().toLowerCase()) && primaryState.reason === "no-ticket" && [...allNestedStates.values()].every((st) => st.reason === "no-ticket")) {
      process.exit(0);
    }
    if (explicitEnforcement === "1") {
      for (const st of allNestedStates.values()) {
        if (st.reason === "no-ticket") fail2("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
        if (st.reason === "no-rails") fail2(`ticket ${st.ticketId} has no rails`);
      }
    }
    if (primaryState.reason === "no-ticket") {
      if (explicitEnforcement === "1") fail2("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
      notice("P4 rail hook inactive: no current ticket selected");
      process.exit(0);
    }
    if (primaryState.reason === "completed") {
      notice(`P4 rail hook inactive: ticket ${primaryState.ticketId} is completed`);
      process.exit(0);
    }
    if (explicitEnforcement === "1") fail2(`ticket ${primaryState.ticketId} has no rails`);
    notice(`P4 rail hook inactive: ticket ${primaryState.ticketId} has no rails`);
    process.exit(0);
  }
  if (hasShellWorkdirConflict(payload, toolCwd)) {
    fail2("shell payload specifies conflicting working directories");
  }
  const seenStructured = /* @__PURE__ */ new Set();
  const resolvedTargets = [];
  for (const entry of structuredTargets) {
    const key = `${entry.base}\0${entry.raw}`;
    if (seenStructured.has(key)) continue;
    seenStructured.add(key);
    resolvedTargets.push({
      raw: entry.raw,
      base: entry.base,
      abs: entry.abs,
      isShellVerb: false
    });
  }
  let shellMutating = false;
  let cwdChangingShellMutation = false;
  let expandingShellMutation = false;
  if (shellTool) {
    for (const { commandText, workdir, name } of shellInvocations) {
      if (/(^|\.)write_stdin$/i.test(name)) {
        if (commandText.trim() === "") continue;
        fail2("interactive shell stdin payload cannot be verified during active P4");
      }
      const commandMutating = shellHasMutation(commandText);
      if (!commandMutating && shellIsPositivelyReadOnly(commandText)) {
        if (shellHasWriteOption(commandText)) {
          fail2("read-only shell payload uses an output option; use a structured edit tool or literal path-transparent mutation");
        }
        continue;
      }
      if (!commandMutating) {
        fail2("shell payload is neither a known read-only command nor a path-transparent mutation");
      }
      if (shellHasOpaqueMutation(commandText)) {
        fail2("mutating shell payload uses an opaque command; use a structured edit tool or literal path-transparent mutation");
      }
      shellMutating = true;
      if (shellChangesCwd(commandText)) cwdChangingShellMutation = true;
      if (shellHasExpansion(commandText)) expandingShellMutation = true;
      const commandPaths = /* @__PURE__ */ new Set();
      collectShellPaths(commandText, commandPaths);
      if (commandPaths.size === 0) {
        fail2("mutating shell payload did not include literal editable paths");
      }
      const firstVerb = shellTokens(commandText)[0] ?? "";
      const shellBaseCwd = workdir ? resolve2(toolCwd, workdir) : toolCwd;
      for (const path of commandPaths) {
        resolvedTargets.push({
          raw: path,
          base: shellBaseCwd,
          abs: resolve2(shellBaseCwd, path),
          isShellVerb: path === firstVerb && !looksPathLike(path)
        });
      }
    }
  }
  if (cwdChangingShellMutation) {
    fail2("mutating shell payload changes cwd; use a structured edit tool or project-relative shell target paths");
  }
  if (expandingShellMutation) {
    fail2("mutating shell payload uses shell expansion; use a structured edit tool or literal project-relative shell target paths");
  }
  if (resolvedTargets.length === 0) {
    if (shellTool && !shellMutating && shellInvocations.length > 0 && shellInvocations.every(({ commandText }) => shellIsPositivelyReadOnly(commandText))) {
      notice("shell command has no editable rail targets");
      process.exit(0);
    }
    if (!shellTool && NON_MUTATING_TOOL_NAMES.has(String(toolName(payload)))) {
      notice(`non-mutating tool "${toolName(payload)}" has no editable rail targets`);
      process.exit(0);
    }
    fail2(shellTool ? "shell payload did not include literal editable paths or a known read-only command" : "active hook payload did not include any editable paths");
  }
  const delegatedRoots = Array.from(nestedRoots).filter(
    (nr) => isPathInside(nr, root2) || nestedStates.has(nr)
  );
  const primaryTargets = resolvedTargets.filter(({ abs }) => !delegatedRoots.some((nr) => isPathInside(abs, nr)));
  if (primaryState.active) {
    const primaryPaths = primaryTargets.map(({ raw: raw2, base }) => normalizePath(raw2, base, root2));
    const blocked = primaryPaths.filter((path) => primaryState.rails.some((rail) => railMatchesPath(rail, path)));
    if (blocked.length > 0) fail2(`blocked rail edit for ${primaryState.ticketId}: ${blocked.join(", ")}`);
  }
  for (const [nr, st] of allNestedStates.entries()) {
    const nestedTargets = resolvedTargets.filter(({ abs }) => isPathInside(abs, nr));
    if (nestedTargets.length === 0) continue;
    if (st.active) {
      const nestedPaths = nestedTargets.map(({ raw: raw2, base }) => normalizePath(raw2, base, nr));
      const blocked = nestedPaths.filter((path) => st.rails.some((rail) => railMatchesPath(rail, path)));
      if (blocked.length > 0) fail2(`blocked rail edit for ${st.ticketId}: ${blocked.join(", ")}`);
    } else if (explicitEnforcement === "1" && nestedTargets.some((t) => !t.isShellVerb)) {
      if (st.reason === "no-ticket") fail2("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
      if (st.reason === "no-rails") fail2(`ticket ${st.ticketId} has no rails`);
    }
  }
  if (primaryTargets.some((t) => !t.isShellVerb) && !primaryState.active && explicitEnforcement === "1") {
    if (primaryState.reason === "no-ticket") fail2("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
    if (primaryState.reason === "no-rails") fail2(`ticket ${primaryState.ticketId} has no rails`);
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
  await main();
}
export {
  classifyShellCommand,
  collectPatchPaths,
  collectShellPaths,
  hasUnquotedFileRedirect,
  keyValuePath,
  looksBarePathLike,
  looksPathLike,
  shellChangesCwd,
  shellHasExpansion,
  shellHasMutation,
  shellHasOpaqueMutation,
  shellHasWriteOption,
  shellIsPositivelyReadOnly,
  shellTokens
};
