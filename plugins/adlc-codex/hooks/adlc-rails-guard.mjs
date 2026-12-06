#!/usr/bin/env node

// plugins/adlc-codex/hooks/src/adlc-rails-guard.mjs
import { existsSync as existsSync6 } from "node:fs";
import { isAbsolute as isAbsolute7, relative as relative5, resolve as resolve4, dirname as dirname8, join as join9 } from "node:path";
import { fileURLToPath as fileURLToPath4, pathToFileURL as pathToFileURL4 } from "node:url";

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

// packages/core/lib/railpath.mjs
import { lstatSync as lstatSync2, readlinkSync, realpathSync as realpathSync2 } from "node:fs";
import { isAbsolute as isAbsolute2, join as join2, parse, relative, sep } from "node:path";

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

// packages/core/lib/railpath.mjs
var MAX_SYMLINK_HOPS = 40;
var IS_WIN32 = process.platform === "win32";
function realpathOr(p) {
  try {
    return realpathSync2(p);
  } catch {
    return p;
  }
}
function segmentsOf(p) {
  return p.replace(/^[A-Za-z]:[\\/]?/, "").split(/[\\/]+/).filter(Boolean);
}
function nativeSegmentsOf(p) {
  return IS_WIN32 ? segmentsOf(p) : p.split("/").filter(Boolean);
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
  const stack = [];
  for (let i = segments.length - 1; i >= 0; i -= 1) stack.push(segments[i]);
  let rootPrefix = parse(start).root;
  const curParts = nativeSegmentsOf(start);
  let missingDepth = 0;
  let hops = 0;
  const curPathAt = (len) => len === 0 ? rootPrefix : join2(rootPrefix, curParts.slice(0, len).join(sep));
  const curPath = () => curParts.length === 0 ? rootPrefix : join2(rootPrefix, curParts.join(sep));
  while (stack.length > 0) {
    const seg = stack.pop();
    if (seg === ".") continue;
    if (seg === "..") {
      if (curParts.length > 0) curParts.pop();
      if (missingDepth > 0) missingDepth -= 1;
      continue;
    }
    curParts.push(seg);
    if (missingDepth > 0) {
      missingDepth += 1;
      continue;
    }
    const next = curPath();
    const st = lstatOrNull(next);
    if (st === null) {
      missingDepth = 1;
      continue;
    }
    if (st.isSymbolicLink()) {
      const target = ++hops > MAX_SYMLINK_HOPS ? null : readlinkOrNull(next);
      if (target === null) return null;
      curParts.pop();
      if (isAbsolute2(target)) {
        rootPrefix = parse(target).root;
        curParts.length = 0;
      }
      const targetSegs = nativeSegmentsOf(target);
      for (let i = targetSegs.length - 1; i >= 0; i -= 1) stack.push(targetSegs[i]);
    }
  }
  const existingPath = missingDepth === 0 ? curPath() : curPathAt(curParts.length - missingDepth);
  return { path: curPath(), existingPath };
}
function resolveRailPath(filePath, root) {
  const realRoot = realpathOr(root);
  const start = isAbsolute2(filePath) ? parse(filePath).root : realRoot;
  const walked = walk(start, nativeSegmentsOf(filePath));
  const final = walked?.path ?? (isAbsolute2(filePath) ? filePath : join2(realRoot, filePath));
  const rel = relative(realRoot, final);
  if (IS_WIN32) return rel.split("\\").join("/");
  if (!rel.includes("\\")) return rel;
  const backedByDisk = walked !== null ? relative(realRoot, walked.existingPath).includes("\\") : lstatOrNull(final) !== null;
  if (!backedByDisk && !rel.includes("/")) {
    const winSegs = rel.split("\\");
    if (!winSegs.some((s) => s === "" || s === "." || s === "..") && lstatOrNull(join2(realRoot, ...winSegs)) !== null) {
      return winSegs.join("/");
    }
  }
  return rel;
}

// packages/core/lib/workspace-root.mjs
import { existsSync as existsSync2, lstatSync as lstatSync3, readFileSync, readlinkSync as readlinkSync2, realpathSync as realpathSync3, statSync } from "node:fs";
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
      const realBase = realpathSync3(cur);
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
    const realGitDir = realpathSync3(resolvedGitDir);
    const realDir = realpathSync3(dir);
    const backRaw = readSmallRegularFile(join3(realGitDir, "gitdir"));
    const commonRaw = readSmallRegularFile(join3(realGitDir, "commondir"));
    if (backRaw && commonRaw) {
      const backTrimmed = backRaw.trim();
      const commonTrimmed = commonRaw.trim();
      if (backTrimmed && commonTrimmed) {
        const realBackDir = realpathSync3(dirname2(resolve(realGitDir, backTrimmed)));
        const realCommon = realpathSync3(resolve(realGitDir, commonTrimmed));
        const realWorktrees = realpathSync3(join3(realCommon, "worktrees"));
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
function readActiveTicketPointer(root = ".") {
  const path = join4(root, CURRENT_TICKET_FILE);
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
function resolveActiveTicketAgainst(snapshot2, { root = ".", env = process.env, allowLegacyPointer = false } = {}) {
  const resolved = resolveActiveTicketId({ root, env });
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

// packages/core/lib/shell-quotes.mjs
var F_SQ = 0;
var F_ANSIC = 1;
var F_BT = 2;
var F_DQ = 3;
var F_PARAM = 4;
var F_CMDSUB = 5;
var F_PAREN = 6;
var KIND_MASK = 7;
var B_WORD_START = 1 << 3;
var B_DQ_PARAM = 1 << 4;
var B_EXTGLOB = 1 << 5;
function isWordSeparator(ch) {
  return ch === " " || ch === "	" || ch === "\n" || ch === ";" || ch === "&" || ch === "|" || ch === "<" || ch === ">" || ch === "(" || ch === ")";
}
function isCommentBoundary(ch) {
  return ch === " " || ch === "	" || ch === "\n" || ch === ";" || ch === "&" || ch === "|";
}
var isIdentChar = (ch) => ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9" || ch === "_";
var isLineCont = (s, i) => s[i + 1] === "\n" || s[i + 1] === "\r" && s[i + 2] === "\n";
function skipLineContinuations(s, i) {
  let p = i;
  while (s[p] === "\\" && s[p + 1] === "\n") p += 2;
  return p;
}
function scanBacktickSpan(s, start, stripContinuations = false) {
  let out = "", chunkStart = start, hadLineContinuation = false;
  for (let i = start + 1; i < s.length; i += 1) {
    if (s[i] === "\\") {
      if (stripContinuations && s[i + 1] === "\n") {
        out += s.slice(chunkStart, i);
        hadLineContinuation = true;
        i += 1;
        chunkStart = i + 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (s[i] === "`") {
      const end = i + 1;
      const text2 = stripContinuations ? hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end) : "";
      return { end, closed: true, text: text2, hadLineContinuation, opaque: true };
    }
  }
  const text = stripContinuations ? hadLineContinuation ? out + s.slice(chunkStart, s.length) : s.slice(start, s.length) : "";
  return { end: s.length, closed: false, text, hadLineContinuation, opaque: true };
}
function scanDoubleQuotedSubst(s, start, stripContinuations = false) {
  const c0 = s[start];
  if (c0 === "`") return scanBacktickSpan(s, start, stripContinuations);
  if (c0 !== "$") return null;
  const openPos = stripContinuations ? skipLineContinuations(s, start + 1) : start + 1;
  const opener = s[openPos];
  if (opener !== "(" && opener !== "{") return null;
  let out = "", chunkStart = start, hadLineContinuation = false;
  if (openPos > start + 1) {
    out += "$";
    hadLineContinuation = true;
    chunkStart = openPos;
  }
  let opaque = opener === "(";
  const buildResult = (endPos, closed) => {
    const end = Math.min(endPos, s.length);
    const text = stripContinuations ? hadLineContinuation ? out + s.slice(chunkStart, end) : s.slice(start, end) : "";
    return { end, closed, text, hadLineContinuation, opaque: opaque || !closed };
  };
  if (opener === "(" && s[skipLineContinuations(s, openPos + 1)] === "#") return buildResult(s.length, false);
  const frames = [opener === "(" ? F_CMDSUB | B_WORD_START : F_PARAM | B_DQ_PARAM];
  let i = openPos + 1;
  while (i < s.length && frames.length > 0) {
    const topIdx = frames.length - 1;
    const f = frames[topIdx];
    const kind = f & KIND_MASK;
    const c = s[i];
    if (kind === F_SQ) {
      if (c === "'") frames.pop();
      i += 1;
      continue;
    }
    if (kind === F_ANSIC) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "'") frames.pop();
      i += 1;
      continue;
    }
    if (kind === F_BT) {
      if (c === "\\") {
        if (isLineCont(s, i)) return buildResult(s.length, false);
        i += 2;
        continue;
      }
      if (c === "`") frames.pop();
      i += 1;
      continue;
    }
    if (kind === F_DQ) {
      if (c === "\\") {
        if (stripContinuations && s[i + 1] === "\n") {
          out += s.slice(chunkStart, i);
          hadLineContinuation = true;
          i += 2;
          chunkStart = i;
          continue;
        }
        i += 2;
        continue;
      }
      if (c === '"') {
        frames.pop();
        i += 1;
        continue;
      }
      if (c === "`") {
        opaque = true;
        frames.push(F_BT);
        i += 1;
        continue;
      }
      if (c === "$") {
        const p = stripContinuations ? skipLineContinuations(s, i + 1) : i + 1;
        if (s[p] === "(" || s[p] === "{") {
          if (p > i + 1) {
            out += s.slice(chunkStart, i + 1);
            hadLineContinuation = true;
            chunkStart = p;
          }
          opaque = true;
          if (s[p] === "(" && s[skipLineContinuations(s, p + 1)] === "#") return buildResult(s.length, false);
          frames.push(s[p] === "(" ? F_CMDSUB | B_WORD_START : F_PARAM | B_DQ_PARAM);
          i = p + 1;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (kind === F_PARAM) {
      if (c === "\\") {
        if (isLineCont(s, i)) return buildResult(s.length, false);
        opaque = true;
        i += 2;
        continue;
      }
      if (c === "}") {
        frames.pop();
        i += 1;
        continue;
      }
      if (c === "\n") {
        opaque = true;
        i += 1;
        continue;
      }
      if (c === "'") {
        if ((f & B_DQ_PARAM) !== 0) return buildResult(s.length, false);
        opaque = true;
        frames.push(F_SQ);
        i += 1;
        continue;
      }
      if (c === '"' || c === "`") {
        opaque = true;
        frames.push(c === '"' ? F_DQ : F_BT);
        i += 1;
        continue;
      }
      if (c === "$") {
        opaque = true;
        const next = s[i + 1];
        if (next === "'") {
          if ((f & B_DQ_PARAM) !== 0) return buildResult(s.length, false);
          frames.push(F_ANSIC);
          i += 2;
          continue;
        }
        if (next === "(" || next === "{") {
          if (next === "(" && s[skipLineContinuations(s, i + 2)] === "#") return buildResult(s.length, false);
          frames.push(next === "(" ? F_CMDSUB | B_WORD_START | f & B_EXTGLOB : F_PARAM | f & (B_DQ_PARAM | B_EXTGLOB));
          i += 2;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (c === "\\") {
      if (isLineCont(s, i)) return buildResult(s.length, false);
      frames[topIdx] = f & ~B_WORD_START;
      i += 2;
      continue;
    }
    if (c === "#") {
      if ((f & B_EXTGLOB) !== 0) return buildResult(s.length, false);
      if ((f & B_WORD_START) !== 0) {
        const nl = s.indexOf("\n", i + 1);
        i = nl === -1 ? s.length : nl;
        continue;
      }
    }
    if (c === "'" || c === '"' || c === "`") {
      frames[topIdx] = f & ~B_WORD_START;
      frames.push(c === "'" ? F_SQ : c === '"' ? F_DQ : F_BT);
      i += 1;
      continue;
    }
    if (c === "$") {
      const next = s[i + 1];
      frames[topIdx] = f & ~B_WORD_START;
      if (next === "(" || next === "{" || next === "'") {
        if (next === "(" && s[skipLineContinuations(s, i + 2)] === "#") return buildResult(s.length, false);
        frames.push(next === "(" ? F_CMDSUB | B_WORD_START | f & B_EXTGLOB : next === "{" ? F_PARAM | f & B_EXTGLOB : F_ANSIC);
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (c === "<" && s[i + 1] === "<") {
      if (s[i + 2] === "<") {
        frames[topIdx] = f & ~B_WORD_START;
        i += 3;
        continue;
      }
      return buildResult(s.length, false);
    }
    if (c === "(") {
      if (s[skipLineContinuations(s, i + 1)] === "#") return buildResult(s.length, false);
      const prev = s[i - 1];
      const isExt = (f & B_EXTGLOB) !== 0 || prev === "@" || prev === "+" || prev === "*" || prev === "?" || prev === "!";
      frames[topIdx] = f & ~B_WORD_START;
      frames.push(F_PAREN | (isExt ? B_EXTGLOB : B_WORD_START));
      i += 1;
      continue;
    }
    if (c === ")") {
      frames.pop();
      const pIdx = frames.length - 1;
      const pKind = pIdx >= 0 ? frames[pIdx] & KIND_MASK : -1;
      if (pKind !== -1 && pKind !== F_DQ && s[skipLineContinuations(s, i + 1)] === "#") {
        return buildResult(s.length, false);
      }
      if (pKind === F_CMDSUB || pKind === F_PAREN) frames[pIdx] &= ~B_WORD_START;
      i += 1;
      continue;
    }
    if (c === "c" && !isIdentChar(s[i - 1]) && s.startsWith("case", i) && !isIdentChar(s[i + 4])) return buildResult(s.length, false);
    frames[topIdx] = isCommentBoundary(c) ? f | B_WORD_START : f & ~B_WORD_START;
    i += 1;
  }
  return buildResult(i, frames.length === 0);
}
function createCommentState() {
  return { atWordStart: true, prevChar: "", extglobDepth: 0 };
}
function resetCommentLine(st) {
  st.atWordStart = true;
  st.prevChar = "\n";
}
function markCommentWordChar(st, ch = "a") {
  st.atWordStart = false;
  st.prevChar = ch;
}
function markCommentWord(st, s, start, end) {
  if (end <= start) return;
  st.atWordStart = false;
  st.prevChar = s[end - 1];
}
function stepCommentChar(st, c, s, i) {
  if (c === "#") {
    if (st.extglobDepth > 0) return "fail-closed";
    st.atWordStart = false;
    st.prevChar = "#";
    return "ok";
  }
  if (c === "(") {
    if (st.extglobDepth > 0 || st.prevChar === "@" || st.prevChar === "+" || st.prevChar === "*" || st.prevChar === "?" || st.prevChar === "!") {
      st.extglobDepth += 1;
    }
    st.atWordStart = false;
    st.prevChar = "(";
    if (s[skipLineContinuations(s, i + 1)] === "#") return "fail-closed";
    return "ok";
  }
  if (c === ")") {
    if (st.extglobDepth > 0) st.extglobDepth -= 1;
    st.atWordStart = false;
    st.prevChar = ")";
    if (s[skipLineContinuations(s, i + 1)] === "#") return "fail-closed";
    return "ok";
  }
  if (c === "\n") {
    resetCommentLine(st);
    return "ok";
  }
  st.atWordStart = isCommentBoundary(c);
  st.prevChar = c;
  return "ok";
}

// packages/core/lib/shell-expansions.mjs
var EXPANSION_DOLLAR_NEXT = /^[A-Za-z_@*#?$!0-9-]$/;
function hasClosingBracket(s, openIdx, memo = null) {
  if (memo && openIdx < memo.noCloseBracketUntil) return false;
  let inner = 0;
  let quote = null;
  for (let j = openIdx + 1; j < s.length; j += 1) {
    const ch = s[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === "\\") {
        j += 1;
        inner += 1;
        continue;
      }
      if (quote === '"' && (ch === "$" || ch === "`")) {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) {
          j = sub.end - 1;
          inner += 1;
          continue;
        }
      }
      if (ch === (quote === "$'" ? "'" : quote)) {
        quote = null;
        continue;
      }
      inner += 1;
      continue;
    }
    if (ch === "\n") {
      if (memo && j > memo.noCloseBracketUntil) memo.noCloseBracketUntil = j;
      return false;
    }
    if (ch === "\\") {
      j += 1;
      inner += 1;
      continue;
    }
    if (ch === "$" && s[j + 1] === "'") {
      quote = "$'";
      j += 1;
      inner += 1;
      continue;
    }
    if (ch === "`") {
      j = scanBacktickSpan(s, j, false).end - 1;
      inner += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "]" && inner > 0) return true;
    inner += 1;
  }
  if (memo && s.length > memo.noCloseBracketUntil) memo.noCloseBracketUntil = s.length;
  return false;
}
function hasAnyBraceExpansion(s, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < s.length; j += 1) {
    const ch = s[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === "\\") {
        j += 1;
        continue;
      }
      if (quote === '"' && (ch === "$" || ch === "`")) {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) {
          j = sub.end - 1;
          continue;
        }
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === "\n") {
      stack.length = 0;
      continue;
    }
    if (ch === "\\") {
      j += 1;
      continue;
    }
    if (ch === "$" && s[j + 1] === "'") {
      quote = "$'";
      j += 1;
      continue;
    }
    if (ch === "`") {
      j = scanBacktickSpan(s, j, false).end - 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      stack.push(false);
      continue;
    }
    if (ch === "}") {
      if (stack.length > 0 && stack.pop()) return true;
      continue;
    }
    if (stack.length > 0 && (ch === "," || ch === "." && s[j + 1] === ".")) stack[stack.length - 1] = true;
  }
  return false;
}
function hasUnquotedHeredocExpansion(body) {
  for (let k = 0; k < body.length; k += 1) {
    const ch = body[k];
    if (ch === "\\") {
      k += 1;
      continue;
    }
    if (ch === "`") return true;
    if (ch === "$") {
      const next = body[k + 1];
      if (next === "(" || next === "{" || next === "[" || next !== void 0 && EXPANSION_DOLLAR_NEXT.test(next)) {
        return true;
      }
    }
  }
  return false;
}
function endsWithOddBackslashes(line) {
  let count = 0;
  for (let p = line.length - 1; p >= 0 && line[p] === "\\"; p -= 1) count += 1;
  return (count & 1) === 1;
}
function stripUnquotedLineContinuations(text) {
  const s = String(text ?? "");
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "\\") {
      if (s[i + 1] === "\n") {
        i += 1;
        continue;
      }
      out += s[i] + (s[i + 1] ?? "");
      i += 1;
      continue;
    }
    out += s[i];
  }
  return out;
}
function consumeHeredocBody(s, startIdx, { delim, stripTabs, quoted }) {
  const bodyLines = [];
  const contParts = [];
  let idx = startIdx, inCont = false, matched = false, hasOpaqueSyntax = false, hasExpansion = false;
  while (idx < s.length) {
    const nlIdx = s.indexOf("\n", idx);
    const rawLine = s.slice(idx, nlIdx === -1 ? s.length : nlIdx);
    idx = nlIdx === -1 ? s.length : nlIdx + 1;
    const part = stripTabs && contParts.length === 0 ? rawLine.replace(/^\t+/, "") : rawLine;
    if (!quoted && nlIdx !== -1 && endsWithOddBackslashes(rawLine)) {
      hasOpaqueSyntax = true;
      inCont = true;
      if (part.length > 1) contParts.push(part.slice(0, -1));
      bodyLines.push(rawLine);
      continue;
    }
    const hadCont = inCont;
    const checkLine = hadCont ? `${contParts.join("")}${part}` : part;
    contParts.length = 0;
    inCont = false;
    if (checkLine === delim) {
      if (hadCont) return { idx, matched: false, failedClosed: true, hasOpaqueSyntax: true, hasExpansion: true };
      matched = true;
      break;
    }
    if (hadCont && (stripTabs ? rawLine.replace(/^\t+/, "") : rawLine) === delim) {
      return { idx, matched: false, failedClosed: true, hasOpaqueSyntax: true, hasExpansion: true };
    }
    if (!quoted) bodyLines.push(rawLine);
  }
  if (!quoted && bodyLines.length > 0) {
    if (hasUnquotedHeredocExpansion(stripUnquotedLineContinuations(bodyLines.join("\n")))) hasExpansion = true;
  }
  return { idx, matched, failedClosed: false, hasOpaqueSyntax, hasExpansion };
}
function hasAnyVarFdRedirect(line, startIdx = 0) {
  const stack = [];
  let quote = null;
  for (let j = startIdx; j < line.length; j += 1) {
    const ch = line[j];
    if (quote !== null) {
      if ((quote === '"' || quote === "$'") && ch === "\\") {
        j += 1;
        continue;
      }
      if (quote === '"' && (ch === "$" || ch === "`")) {
        const sub = scanDoubleQuotedSubst(line, j, false);
        if (sub) {
          j = sub.end - 1;
          continue;
        }
      }
      if (ch === (quote === "$'" ? "'" : quote)) quote = null;
      continue;
    }
    if (ch === "\\") {
      j += 1;
      continue;
    }
    if (ch === "$" && line[j + 1] === "'") {
      quote = "$'";
      j += 1;
      continue;
    }
    if (ch === "`") {
      j = scanBacktickSpan(line, j, false).end - 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      let k = j + 1;
      const c0 = line.charCodeAt(k);
      if (c0 >= 65 && c0 <= 90 || c0 >= 97 && c0 <= 122 || c0 === 95) {
        k += 1;
        while (k < line.length) {
          const code = line.charCodeAt(k);
          if (code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95) k += 1;
          else break;
        }
        if (line[k] === "}" && (line[k + 1] === "<" || line[k + 1] === ">")) return true;
        if (line[k] === "[") {
          stack.push(true);
          j = k;
          continue;
        }
        j = k - 1;
      }
      continue;
    }
    if (ch === "[") {
      stack.push(false);
      continue;
    }
    if (ch === "]" && stack.length > 0 && stack.pop()) {
      if (line[j + 1] === "}" && (line[j + 2] === "<" || line[j + 2] === ">")) return true;
    }
  }
  return false;
}
function isUnsafeHeredocDelim(rawDelim, line, nextIndex) {
  if (rawDelim.length === 0) return true;
  const nextCh = line[nextIndex];
  if (nextCh === "(" || (nextCh === "<" || nextCh === ">") && line[nextIndex + 1] === "(") return true;
  return rawDelim.includes("$'") || rawDelim.includes('$"') || rawDelim.includes("$(") || rawDelim.includes("${") || rawDelim.includes("$[") || rawDelim.includes("`");
}
function isPrecededByFor(line, pos) {
  let p = pos - 1;
  while (p >= 0 && (line[p] === " " || line[p] === "	")) p -= 1;
  if (p < 2 || line[p] !== "r" || line[p - 1] !== "o" || line[p - 2] !== "f") return false;
  const b = p - 3 >= 0 ? line[p - 3] : "";
  return b === "" || b === " " || b === "	" || b === "\n" || b === ";" || b === "&" || b === "|" || b === "(" || b === "{";
}
function findMatchedArithOpens(line) {
  const opens = /* @__PURE__ */ new Set();
  const stack = [];
  let quote = null;
  const F_DIRTY = 1, F_SEMI = 2;
  const mark = (bit) => {
    if (stack.length > 0) stack[stack.length - 1].flags |= bit;
  };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(line, i, false);
        if (sub) {
          i = sub.end - 1;
          continue;
        }
      }
      if (c === '"') quote = null;
      continue;
    }
    if (c === "\\") {
      i += 1;
      continue;
    }
    if (c === "$" && line[i + 1] === "'") {
      mark(F_DIRTY);
      quote = "$'";
      i += 1;
      continue;
    }
    if (c === "`") {
      mark(F_DIRTY);
      i = scanBacktickSpan(line, i, false).end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      mark(F_DIRTY);
      quote = c;
      continue;
    }
    if ((c === "<" || c === ">") && line[i + 1] === "(") {
      mark(F_DIRTY);
      stack.push({ pos: i + 1, flags: F_DIRTY, innerClose: -1 });
      i += 1;
      continue;
    }
    if (c === "$" && (line[i + 1] === "(" || line[i + 1] === "{" || line[i + 1] === "[")) {
      if (line[i + 1] === "(" && line[i + 2] === "(") continue;
      mark(F_DIRTY);
      if (line[i + 1] === "(") {
        stack.push({ pos: i + 1, flags: F_DIRTY, innerClose: -1 });
        i += 1;
      }
      continue;
    }
    if (c === "|") {
      mark(F_DIRTY);
      continue;
    }
    if (c === ";") {
      mark(F_SEMI);
      continue;
    }
    if (c === "(") {
      stack.push({ pos: i, flags: 0, innerClose: -1 });
      continue;
    }
    if (c === ")" && stack.length > 0) {
      const top = stack.pop();
      if (stack.length > 0) {
        const parent = stack[stack.length - 1];
        parent.flags |= top.flags;
        if (top.pos === parent.pos + 1) parent.innerClose = i;
      }
      if (top.innerClose === i - 1 && (top.flags & F_DIRTY) === 0) {
        if ((top.flags & F_SEMI) === 0 || isPrecededByFor(line, top.pos)) opens.add(top.pos);
      }
    }
  }
  return opens;
}

// packages/core/lib/shell-words.mjs
var NON_POSIX_WHITESPACE_RE = /[\r\v\f\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]/;
function trimPosix(text) {
  const s = String(text ?? "");
  let start = 0;
  let end = s.length;
  while (start < end && (s[start] === " " || s[start] === "	" || s[start] === "\n")) start += 1;
  while (end > start && (s[end - 1] === " " || s[end - 1] === "	" || s[end - 1] === "\n")) end -= 1;
  return start === 0 && end === s.length ? s : s.slice(start, end);
}
function readShellWordAt(s, start, { allowLeadingHash = false } = {}) {
  if (!allowLeadingHash && start < s.length && s[start] === "#") return { word: "", nextIndex: start, obfuscated: false };
  let j = start;
  let chunkStart = start;
  let word = "";
  let quote = null;
  let obfuscated = false;
  while (j < s.length) {
    const ch = s[j];
    if (quote === "'") {
      if (ch === "'") {
        word += s.slice(chunkStart, j);
        quote = null;
        chunkStart = j + 1;
      }
      j += 1;
      continue;
    }
    if (quote === "$'") {
      if (ch === "\\" && j + 1 < s.length) {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        const next = s[j + 1];
        word += next === "'" || next === "\\" || next === '"' ? next : "\\" + next;
        j += 2;
        chunkStart = j;
        continue;
      }
      if (ch === "'") {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        quote = null;
        chunkStart = j + 1;
      }
      j += 1;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && j + 1 < s.length) {
        if (j > chunkStart) word += s.slice(chunkStart, j);
        const next = s[j + 1];
        if (next === '"' || next === "\\" || next === "$" || next === "`") word += next;
        else if (next !== "\n") word += "\\" + next;
        j += 2;
        chunkStart = j;
        continue;
      }
      if (ch === "$" || ch === "`") {
        const sub = scanDoubleQuotedSubst(s, j, false);
        if (sub) {
          j = sub.end;
          continue;
        }
      }
      if (ch === '"') {
        word += s.slice(chunkStart, j);
        quote = null;
        chunkStart = j + 1;
      }
      j += 1;
      continue;
    }
    if (isWordSeparator(ch)) break;
    if (ch === "\\" && j + 1 < s.length) {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      if (s[j + 1] !== "\n") word += s[j + 1];
      j += 2;
      chunkStart = j;
      continue;
    }
    if (ch === "$" && s[j + 1] === "'") {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      quote = "$'";
      j += 2;
      chunkStart = j;
      continue;
    }
    if (ch === "`") {
      obfuscated = true;
      j = scanBacktickSpan(s, j, false).end;
      continue;
    }
    if (ch === "'" || ch === '"') {
      word += s.slice(chunkStart, j);
      obfuscated = true;
      quote = ch;
      j += 1;
      chunkStart = j;
      continue;
    }
    j += 1;
  }
  if (j > chunkStart) word += s.slice(chunkStart, j);
  return { word, nextIndex: j, obfuscated };
}
function stripShellLineContinuations(text) {
  const s = String(text ?? "");
  if (!s.includes("\\\n")) return s;
  let out = "";
  let quote = null;
  const cs = createCommentState();
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      out += c;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        out += c + (s[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === "'") quote = null;
      out += c;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        if (s[i + 1] === "\n") {
          i += 1;
          continue;
        }
        out += c + (s[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(s, i, true);
        if (sub) {
          out += sub.text;
          i = sub.end - 1;
          continue;
        }
      }
      if (c === '"') quote = null;
      out += c;
      continue;
    }
    if (c === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      const nl = s.indexOf("\n", i + 1);
      const end = nl === -1 ? s.length : nl + 1;
      out += s.slice(i, end);
      i = end - 1;
      resetCommentLine(cs);
      continue;
    }
    if (c === "\\") {
      if (s[i + 1] === "\n") {
        i += 1;
        continue;
      }
      markCommentWordChar(cs);
      out += c + (s[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (c === "$") {
      const p = skipLineContinuations(s, i + 1);
      if (s[p] === "'") {
        markCommentWordChar(cs, "'");
        quote = "$'";
        out += "$'";
        i = p;
        continue;
      }
    }
    if (c === "`") {
      markCommentWordChar(cs, "`");
      const bt = scanBacktickSpan(s, i, true);
      out += bt.text;
      i = bt.end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      markCommentWordChar(cs, c);
      quote = c;
      out += c;
      continue;
    }
    stepCommentChar(cs, c, s, i);
    out += c;
  }
  return out;
}
function readLogicalCommandLine(s, start, commentState = null) {
  let out = "";
  let chunkStart = start;
  let quote = null;
  const cs = commentState ?? createCommentState();
  resetCommentLine(cs);
  let hadLineContinuation = false;
  let i = start;
  while (i < s.length) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      i += 1;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "'") quote = null;
      i += 1;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        if (s[i + 1] === "\n") {
          out += s.slice(chunkStart, i);
          hadLineContinuation = true;
          i += 2;
          chunkStart = i;
          continue;
        }
        i += 2;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(s, i, true);
        if (sub) {
          if (sub.hadLineContinuation) {
            out += s.slice(chunkStart, i) + sub.text;
            hadLineContinuation = true;
            chunkStart = sub.end;
          }
          i = sub.end;
          if (!sub.closed) {
            return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, failedClosed: true, hadLineContinuation };
          }
          continue;
        }
      }
      if (c === '"') quote = null;
      i += 1;
      continue;
    }
    if (c === "#") {
      if (cs.extglobDepth > 0) {
        return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, failedClosed: true, hadLineContinuation };
      }
      if (cs.atWordStart) {
        const line = out + s.slice(chunkStart, i);
        const nl = s.indexOf("\n", i + 1);
        if (nl === -1) return { line, nextIndex: s.length, endedWithNewline: false, unterminatedQuote: false, hadLineContinuation };
        return { line, nextIndex: nl + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
      }
    }
    if (c === "\\") {
      if (s[i + 1] === "\n") {
        out += s.slice(chunkStart, i);
        hadLineContinuation = true;
        i += 2;
        chunkStart = i;
        continue;
      }
      markCommentWordChar(cs);
      i += 2;
      continue;
    }
    if (c === "$") {
      const p = skipLineContinuations(s, i + 1);
      if (s[p] === "'") {
        if (p > i + 1) {
          out += s.slice(chunkStart, i + 1);
          hadLineContinuation = true;
          chunkStart = p;
        }
        markCommentWordChar(cs, "'");
        quote = "$'";
        i = p + 1;
        continue;
      }
    }
    if (c === "`") {
      markCommentWordChar(cs, "`");
      const bt = scanBacktickSpan(s, i, true);
      if (bt.hadLineContinuation) {
        out += s.slice(chunkStart, i) + bt.text;
        hadLineContinuation = true;
        chunkStart = bt.end;
      }
      i = bt.end;
      if (!bt.closed) {
        return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, hadLineContinuation };
      }
      continue;
    }
    if (c === "'" || c === '"') {
      markCommentWordChar(cs, c);
      quote = c;
      i += 1;
      continue;
    }
    if (c === "\n") {
      return { line: out + s.slice(chunkStart, i), nextIndex: i + 1, endedWithNewline: true, unterminatedQuote: false, hadLineContinuation };
    }
    if (stepCommentChar(cs, c, s, i) === "fail-closed") {
      return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: true, failedClosed: true, hadLineContinuation };
    }
    i += 1;
  }
  return { line: out + s.slice(chunkStart, s.length), nextIndex: s.length, endedWithNewline: false, unterminatedQuote: quote !== null, hadLineContinuation };
}
function commentEnd(s, hashIdx) {
  const nl = s.indexOf("\n", hashIdx + 1);
  return nl === -1 ? s.length : nl;
}
function tokenizeShellWords(text, { keepEmpty = false } = {}) {
  const s = stripShellLineContinuations(text);
  const words = [];
  const cs = createCommentState();
  for (let i = 0; i < s.length; ) {
    while (i < s.length && isWordSeparator(s[i]) && s[i] !== "(" && s[i] !== ")") {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
    }
    if (i >= s.length) break;
    if (s[i] === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      i = commentEnd(s, i) + 1;
      resetCommentLine(cs);
      continue;
    }
    if (s[i] === "(" || s[i] === ")") {
      stepCommentChar(cs, s[i], s, i);
      words.push(s[i]);
      i += 1;
      continue;
    }
    const { word, nextIndex } = readShellWordAt(s, i, { allowLeadingHash: !cs.atWordStart || cs.extglobDepth > 0 });
    if (nextIndex === i) {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
      continue;
    }
    if (keepEmpty || word.length > 0) words.push(word);
    markCommentWord(cs, s, i, nextIndex);
    i = nextIndex;
  }
  return words;
}
function redirectOpLength(s, pos) {
  const c = s[pos];
  const n1 = s[pos + 1];
  if (c === "&" && n1 === ">") return s[pos + 2] === ">" ? 3 : 2;
  if (c === ">" && n1 !== "(") return n1 === ">" || n1 === "|" || n1 === "&" ? 2 : 1;
  if (c === "<" && n1 !== "(") {
    if (n1 === "<" && (s[pos + 2] === "<" || s[pos + 2] === "-")) return 3;
    return n1 === "<" || n1 === "&" || n1 === ">" ? 2 : 1;
  }
  return 0;
}
function tokenizeCommandWordsDetailed(text, { keepEmpty = false } = {}) {
  const s = stripShellLineContinuations(text);
  const words = [];
  const cs = createCommentState();
  for (let i = 0; i < s.length; ) {
    while (i < s.length && (s[i] === " " || s[i] === "	" || s[i] === "\n" || s[i] === ";" || s[i] === "|")) {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
    }
    if (i >= s.length) break;
    if (s[i] === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      i = commentEnd(s, i) + 1;
      resetCommentLine(cs);
      continue;
    }
    if (s[i] === "(" && s[i + 1] === "(") {
      stepCommentChar(cs, "(", s, i);
      stepCommentChar(cs, "(", s, i + 1);
      words.push({ word: "((", obfuscated: false });
      i += 2;
      continue;
    }
    if (s[i] === "(" || s[i] === ")") {
      stepCommentChar(cs, s[i], s, i);
      words.push({ word: s[i], obfuscated: false });
      i += 1;
      continue;
    }
    let r = i;
    while (r < s.length && s[r] >= "0" && s[r] <= "9") r += 1;
    const opPos = r === i && s[i] === "&" && s[i + 1] === ">" ? i : r;
    const opLen = opPos === i && s[i] === "&" || s[r] === ">" || s[r] === "<" ? redirectOpLength(s, opPos) : 0;
    if (opLen > 0) {
      let targetPos = opPos + opLen;
      const hadSpace = s[targetPos] === " " || s[targetPos] === "	";
      while (s[targetPos] === " " || s[targetPos] === "	") targetPos += 1;
      const { nextIndex: nextIndex2 } = readShellWordAt(s, targetPos, { allowLeadingHash: !hadSpace });
      if (nextIndex2 > targetPos) markCommentWordChar(cs, s[nextIndex2 - 1]);
      else if (hadSpace) stepCommentChar(cs, " ", s, targetPos - 1);
      else markCommentWordChar(cs, s[opPos + opLen - 1]);
      i = nextIndex2 > targetPos ? nextIndex2 : targetPos;
      continue;
    }
    if (s[i] === "&" || s[i] === "<" || s[i] === ">") {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
      continue;
    }
    const { word, nextIndex, obfuscated } = readShellWordAt(s, i, { allowLeadingHash: !cs.atWordStart || cs.extglobDepth > 0 });
    if (nextIndex === i) {
      stepCommentChar(cs, s[i], s, i);
      i += 1;
      continue;
    }
    if (keepEmpty || word.length > 0) words.push({ word, obfuscated });
    markCommentWord(cs, s, i, nextIndex);
    i = nextIndex;
  }
  return words;
}
function tokenizeCommandWords(text, { keepEmpty = false } = {}) {
  return tokenizeCommandWordsDetailed(text, { keepEmpty }).map((entry) => entry.word);
}

// packages/core/lib/shell-lexer.mjs
var FD_DUP_WORD_RE = /^(?:[0-9]+-?|-)$/;
var N_PAREN = 0;
var N_PARAM = 1;
var N_BRACKET = 2;
var N_BRACE = 3;
var isIdentChar2 = (ch) => ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch >= "0" && ch <= "9" || ch === "_";
function scanCommandLine(line, segments, pendingHeredocs, state, caseBreakBeforeSeg) {
  const { nestStack } = state;
  const arithOpens = line.includes("((") ? findMatchedArithOpens(line) : null;
  let arithDepth = -1, arithBare = false;
  let current = "", quote = null, atWordStart = true;
  let hasFileRedirect = false, hasInputRedirect = false, hasPipe = false, hasProcessSubstitution = false;
  let hasExpansion = false, hasOpaqueSyntax = false, sawBareArithShift = false;
  const memo = { noCloseBracketUntil: -1, checkedVarFd: false, checkedBraces: false };
  const finish = (unterminated) => ({
    unterminated,
    hasFileRedirect,
    hasInputRedirect,
    hasPipe,
    hasProcessSubstitution,
    hasExpansion,
    hasOpaqueSyntax,
    sawBareArithShift
  });
  const failClosedFrom = (pos) => {
    hasExpansion = true;
    hasOpaqueSyntax = true;
    current += line.slice(pos);
    segments.push(current);
    return finish(true);
  };
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      current += c;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        current += c + (line[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (c === '"') {
        quote = null;
        current += c;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(line, i, false);
        if (sub) {
          hasExpansion = true;
          if (sub.opaque) hasOpaqueSyntax = true;
          current += line.slice(i, sub.end);
          if (!sub.closed) {
            segments.push(current);
            return finish(true);
          }
          i = sub.end - 1;
          continue;
        }
        const next = line[i + 1];
        if (next === "[") {
          hasExpansion = true;
          hasOpaqueSyntax = true;
        } else if (next !== void 0 && EXPANSION_DOLLAR_NEXT.test(next)) hasExpansion = true;
      }
      current += c;
      continue;
    }
    if (c === "\\") {
      atWordStart = false;
      current += c + (line[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (c === "$" && line[i + 1] === "'") {
      hasExpansion = true;
      atWordStart = false;
      let k = i + 2;
      let closed = false;
      while (k < line.length) {
        if (line[k] === "\\") {
          k += 2;
          continue;
        }
        if (line[k] === "'") {
          k += 1;
          closed = true;
          break;
        }
        k += 1;
      }
      current += line.slice(i, Math.min(k, line.length));
      if (!closed) {
        segments.push(current);
        return finish(true);
      }
      i = k - 1;
      continue;
    }
    if (c === "`") {
      hasExpansion = true;
      hasOpaqueSyntax = true;
      atWordStart = false;
      const bt = scanBacktickSpan(line, i, false);
      current += line.slice(i, bt.end);
      if (!bt.closed) {
        segments.push(current);
        return finish(true);
      }
      i = bt.end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      atWordStart = false;
      quote = c;
      current += c;
      continue;
    }
    if ((c === "<" || c === ">") && line[i + 1] === "(") {
      hasProcessSubstitution = true;
      hasExpansion = true;
      if (arithDepth === -1) nestStack.push(N_PAREN);
      atWordStart = true;
      current += c + "(";
      i += 1;
      continue;
    }
    if (c === "(") {
      if (line[i + 1] === "(") {
        hasExpansion = true;
        hasOpaqueSyntax = true;
        if (arithDepth === -1 && arithOpens?.has(i)) {
          arithDepth = 0;
          arithBare = true;
          atWordStart = true;
          current += "((";
          i += 1;
          continue;
        }
      }
      if (arithDepth >= 0) arithDepth += 1;
      else nestStack.push(N_PAREN);
      atWordStart = true;
      current += c;
      continue;
    }
    if (c === ")") {
      if (arithDepth >= 0) {
        if (arithDepth > 0) {
          arithDepth -= 1;
          atWordStart = true;
          current += c;
          continue;
        }
        arithDepth = -1;
        arithBare = false;
        atWordStart = true;
        if (line[i + 1] === ")") {
          current += "))";
          i += 1;
          continue;
        }
        current += c;
        continue;
      }
      if (nestStack.length > 0 && nestStack[nestStack.length - 1] === N_PAREN) nestStack.pop();
      atWordStart = true;
      current += c;
      continue;
    }
    if (c === "&" && line[i + 1] === ">") {
      const append = line[i + 2] === ">";
      const opEnd = append ? i + 3 : i + 2;
      let j = opEnd;
      while (line[j] === " " || line[j] === "	") j += 1;
      if (line[j] !== void 0 && line[j] !== "&" && (line[j] !== "#" || j === opEnd)) hasFileRedirect = true;
      atWordStart = true;
      current += append ? "&>>" : "&>";
      i = opEnd - 1;
      continue;
    }
    if (c === ">") {
      if (line[i + 1] === "&") {
        const opEnd2 = i + 2;
        let j2 = opEnd2;
        while (line[j2] === " " || line[j2] === "	") j2 += 1;
        const { word, obfuscated } = readShellWordAt(line, j2, { allowLeadingHash: j2 === opEnd2 });
        if (word.length > 0 && (obfuscated || !FD_DUP_WORD_RE.test(word))) hasFileRedirect = true;
        atWordStart = true;
        current += ">&";
        i += 1;
        continue;
      }
      const twoChar = line[i + 1] === ">" || line[i + 1] === "|";
      const opEnd = twoChar ? i + 2 : i + 1;
      let j = opEnd;
      while (line[j] === " " || line[j] === "	") j += 1;
      if (line[j] !== void 0 && line[j] !== "&" && (line[j] !== "#" || j === opEnd)) hasFileRedirect = true;
      atWordStart = true;
      current += twoChar ? line.slice(i, opEnd) : ">";
      if (twoChar) i += 1;
      continue;
    }
    if (c === "$") {
      const next = line[i + 1];
      if (arithDepth === -1 && next === "(" && line[i + 2] === "(" && arithOpens?.has(i + 1)) {
        hasExpansion = true;
        hasOpaqueSyntax = true;
        arithDepth = 0;
        arithBare = false;
        atWordStart = true;
        current += "$((";
        i += 2;
        continue;
      }
      if (next === "(" || next === "{" || next === "[" || next === "'" || next === '"' || next !== void 0 && EXPANSION_DOLLAR_NEXT.test(next)) {
        hasExpansion = true;
        if (next === "(" || next === "[") hasOpaqueSyntax = true;
        if (arithDepth === -1) {
          if (next === "(") {
            nestStack.push(N_PAREN);
            atWordStart = true;
            current += "$(";
            i += 1;
            continue;
          }
          if (next === "{") {
            nestStack.push(N_PARAM);
            atWordStart = false;
            current += "${";
            i += 1;
            continue;
          }
          if (next === "[") {
            nestStack.push(N_BRACKET);
            atWordStart = false;
            current += "$[";
            i += 1;
            continue;
          }
        }
      }
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "~" && (i === 0 || isWordSeparator(line[i - 1]) || line[i - 1] === "=" || line[i - 1] === ":")) {
      hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "*" || c === "?" || arithDepth === -1 && (c === "@" || c === "+" || c === "!") && line[i + 1] === "(") {
      hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "[") {
      if (arithDepth === -1) nestStack.push(N_BRACKET);
      if (!hasExpansion && hasClosingBracket(line, i, memo)) hasExpansion = true;
      atWordStart = false;
      current += c;
      continue;
    }
    if (c === "]" && arithDepth === -1 && nestStack.length > 0 && nestStack[nestStack.length - 1] === N_BRACKET) nestStack.pop();
    if (c === "}" && arithDepth === -1 && nestStack.length > 0 && (nestStack[nestStack.length - 1] === N_PARAM || nestStack[nestStack.length - 1] === N_BRACE)) nestStack.pop();
    if (c === "{") {
      if (arithDepth === -1 && nestStack.length > 0) nestStack.push(N_BRACE);
      if ((!hasOpaqueSyntax || !hasExpansion) && !memo.checkedVarFd) {
        memo.checkedVarFd = true;
        if (hasAnyVarFdRedirect(line, i)) {
          hasExpansion = true;
          hasOpaqueSyntax = true;
          atWordStart = false;
          current += c;
          continue;
        }
      }
      if (!hasExpansion && !memo.checkedBraces) {
        memo.checkedBraces = true;
        if (hasAnyBraceExpansion(line, i)) {
          hasExpansion = true;
          atWordStart = false;
          current += c;
          continue;
        }
      }
    }
    if (arithDepth === -1 && nestStack.length > 0 && atWordStart && c === "c" && line.startsWith("case", i) && !isIdentChar2(line[i + 4])) {
      state.sawCaseInNest = true;
    }
    if (c === "<" && line[i + 1] === "<" && line[i + 2] === "<") {
      hasInputRedirect = true;
      atWordStart = true;
      current += "<<<";
      i += 2;
      continue;
    }
    if (c === "<" && line[i + 1] === "<") {
      if (arithDepth >= 0) {
        if (nestStack.length > 0 || state.sawCaseInNest) return failClosedFrom(i);
        if (arithBare) sawBareArithShift = true;
        atWordStart = true;
        current += "<<";
        i += 1;
        continue;
      }
      if (nestStack.length > 0 || state.sawCaseInNest) return failClosedFrom(i);
      hasInputRedirect = true;
      let k = i + 2;
      const stripTabs = line[k] === "-";
      if (stripTabs) k += 1;
      while (line[k] === " " || line[k] === "	") k += 1;
      const { word, nextIndex } = readShellWordAt(line, k);
      const rawDelim = line.slice(k, nextIndex);
      if (isUnsafeHeredocDelim(rawDelim, line, nextIndex)) return failClosedFrom(i);
      const quoted = /['"\\]/.test(rawDelim);
      if (word.includes("\r")) hasOpaqueSyntax = true;
      pendingHeredocs.push({ delim: word, stripTabs, quoted });
      atWordStart = true;
      current += "<<";
      i += 1;
      continue;
    }
    if (c === "<" && arithDepth === -1) hasInputRedirect = true;
    if (c === "&" && line[i + 1] === "&" || c === "|" && line[i + 1] === "|") {
      segments.push(current);
      current = "";
      atWordStart = true;
      i += 1;
      continue;
    }
    if (arithDepth === -1 && c === ";" && (line[i + 1] === ";" || line[i + 1] === "&")) {
      segments.push(current);
      current = "";
      atWordStart = true;
      const len = line[i + 1] === ";" && line[i + 2] === "&" ? 3 : 2;
      caseBreakBeforeSeg.add(segments.length);
      for (let k = 1; k < len; k += 1) segments.push("");
      i += len - 1;
      continue;
    }
    if (c === ";" || c === "&" || c === "|" || c === "\n") {
      if (c === "|") hasPipe = true;
      segments.push(current);
      current = "";
      atWordStart = true;
      continue;
    }
    atWordStart = isWordSeparator(c);
    current += c;
  }
  segments.push(current);
  return finish(quote !== null);
}
function scanShellStructure(text) {
  const s = String(text ?? "");
  const segments = [];
  const caseBreakBeforeSeg = /* @__PURE__ */ new Set();
  const strippedLines = [];
  let hasFileRedirect = false, hasInputRedirect = false, hasPipe = false, hasProcessSubstitution = false;
  let hasExpansion = false, hasOpaqueSyntax = s.includes("\0"), hadLineContinuation = false;
  const hasNonPosixWhitespace = NON_POSIX_WHITESPACE_RE.test(s);
  const scanState = { nestStack: [], sawCaseInNest: false };
  const commentState = createCommentState();
  let idx = 0;
  const makeResult = (unterminated) => {
    if (unterminated && idx < s.length) strippedLines.push(s.slice(idx));
    return {
      segments: unterminated ? null : segments,
      caseBreakBeforeSeg: unterminated ? null : caseBreakBeforeSeg,
      stripped: strippedLines.join("\n"),
      unterminated,
      hasFileRedirect,
      hasInputRedirect,
      hasPipe,
      hasProcessSubstitution,
      hasExpansion,
      hasOpaqueSyntax,
      hadLineContinuation,
      hasNonPosixWhitespace
    };
  };
  while (idx < s.length) {
    const logical = readLogicalCommandLine(s, idx, commentState);
    idx = logical.nextIndex;
    if (logical.hadLineContinuation) hadLineContinuation = true;
    strippedLines.push(logical.line);
    const pendingHeredocs = [];
    const scanned = scanCommandLine(logical.line, segments, pendingHeredocs, scanState, caseBreakBeforeSeg);
    if (scanned.hasFileRedirect) hasFileRedirect = true;
    if (scanned.hasInputRedirect) hasInputRedirect = true;
    if (scanned.hasPipe) hasPipe = true;
    if (scanned.hasProcessSubstitution) hasProcessSubstitution = true;
    if (scanned.hasExpansion) hasExpansion = true;
    if (scanned.hasOpaqueSyntax) hasOpaqueSyntax = true;
    if (logical.failedClosed || scanned.sawBareArithShift && logical.endedWithNewline && idx < s.length) {
      hasExpansion = true;
      hasOpaqueSyntax = true;
      return makeResult(true);
    }
    if (logical.unterminatedQuote || scanned.unterminated) return makeResult(true);
    if (pendingHeredocs.length > 0) {
      if (!logical.endedWithNewline) return makeResult(true);
      for (let h = 0; h < pendingHeredocs.length; h += 1) {
        const body = consumeHeredocBody(s, idx, pendingHeredocs[h]);
        idx = body.idx;
        if (body.hasOpaqueSyntax) hasOpaqueSyntax = true;
        if (body.hasExpansion) hasExpansion = true;
        if (body.failedClosed || !body.matched) return makeResult(true);
      }
    }
  }
  if (segments.length === 0) segments.push("");
  return makeResult(false);
}
function extractRedirectTargets(text, { alreadyStripped = false } = {}) {
  const s = alreadyStripped ? String(text ?? "") : scanShellStructure(text).stripped;
  const targets = [];
  let quote = null;
  const cs = createCommentState();
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      continue;
    }
    if (quote === "$'") {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "$" || c === "`") {
        const sub = scanDoubleQuotedSubst(s, i, false);
        if (sub) {
          i = sub.end - 1;
          continue;
        }
      }
      if (c === '"') quote = null;
      continue;
    }
    if (c === "#" && cs.atWordStart && cs.extglobDepth === 0) {
      const nl = s.indexOf("\n", i + 1);
      i = nl === -1 ? s.length - 1 : nl;
      resetCommentLine(cs);
      continue;
    }
    if (c === "\\") {
      markCommentWordChar(cs);
      i += 1;
      continue;
    }
    if (c === "$" && s[i + 1] === "'") {
      markCommentWordChar(cs, "'");
      quote = "$'";
      i += 1;
      continue;
    }
    if (c === "`") {
      markCommentWordChar(cs, "`");
      i = scanBacktickSpan(s, i, false).end - 1;
      continue;
    }
    if (c === "'" || c === '"') {
      markCommentWordChar(cs, c);
      quote = c;
      continue;
    }
    if ((c === "<" || c === ">") && s[i + 1] === "(") {
      stepCommentChar(cs, c, s, i);
      stepCommentChar(cs, "(", s, i + 1);
      i += 1;
      continue;
    }
    let j = -1;
    if (c === "&" && s[i + 1] === ">") {
      j = s[i + 2] === ">" ? i + 3 : i + 2;
    } else if (c === ">") {
      if (s[i + 1] === "&") {
        const opEnd2 = i + 2;
        let k = opEnd2;
        while (s[k] === " " || s[k] === "	") k += 1;
        const { word: word2, nextIndex: nextIndex2, obfuscated } = readShellWordAt(s, k, { allowLeadingHash: k === opEnd2 });
        if (word2.length === 0 || !obfuscated && FD_DUP_WORD_RE.test(word2)) {
          if (word2.length > 0) markCommentWordChar(cs, s[nextIndex2 - 1]);
          else if (k > opEnd2) stepCommentChar(cs, " ", s, k - 1);
          else markCommentWordChar(cs, "&");
          i += 1;
          continue;
        }
        targets.push(word2);
        markCommentWordChar(cs, s[nextIndex2 - 1]);
        i = Math.max(i + 1, nextIndex2 - 1);
        continue;
      }
      j = s[i + 1] === ">" || s[i + 1] === "|" ? i + 2 : i + 1;
    }
    if (j === -1) {
      stepCommentChar(cs, c, s, i);
      continue;
    }
    const opEnd = j;
    while (s[j] === " " || s[j] === "	") j += 1;
    const { word, nextIndex } = readShellWordAt(s, j, { allowLeadingHash: j === opEnd });
    if (word.length > 0) {
      targets.push(word);
      markCommentWordChar(cs, s[nextIndex - 1]);
      i = Math.max(i, nextIndex - 1);
    } else if (j > opEnd) stepCommentChar(cs, " ", s, j - 1);
    else markCommentWordChar(cs, s[opEnd - 1]);
  }
  return targets;
}

// packages/core/lib/shell-keywords.mjs
var SHELL_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
var COPROC_COMPOUND_OPENERS = /* @__PURE__ */ new Set(["(", "{", "((", "[[", "if", "for", "while", "until", "case", "select"]);
var SHELL_CONTROL_KEYWORDS = /* @__PURE__ */ new Set(["if", "then", "elif", "else", "while", "until", "do", "in"]);
var SHELL_COMPOUND_CLOSERS = /* @__PURE__ */ new Set(["}", "fi", "done", "esac"]);
var ARITH_BODY_OPENERS = /* @__PURE__ */ new Set(["then", "do", "{"]);
var COND_BODY_OPENERS = /* @__PURE__ */ new Set(["then", "do"]);
var INNER_CASE_PRECEDERS = /* @__PURE__ */ new Set([
  "(",
  "((",
  "{",
  ")",
  "!",
  "if",
  "then",
  "elif",
  "else",
  "while",
  "until",
  "do",
  "time",
  "coproc"
]);
var INNER_ESAC_PRECEDERS = /* @__PURE__ */ new Set([")", "}", "fi", "done", "esac", "]]", "in"]);
var MAX_ARITH_DEPTH = 64;
function createKeywordState(carry = null) {
  return {
    checkedTail: false,
    checkedCaseSubject: false,
    checkedCaseArm: false,
    inDoubleBracket: carry?.inDoubleBracket ?? false,
    inCaseBody: carry?.inCaseBody ?? false,
    arithDepth: carry?.arithDepth ?? 0,
    caseDepth: carry?.caseDepth ?? 0,
    caseSubjectDepth: carry?.caseSubjectDepth ?? 0,
    caseArmDepth: carry?.caseArmDepth ?? 0,
    innerCaseDepth: carry?.innerCaseDepth ?? 0,
    innerParenDepth: carry?.innerParenDepth ?? 0
  };
}
function snapshotKeywordState(s) {
  return {
    inDoubleBracket: s.inDoubleBracket,
    inCaseBody: s.inCaseBody,
    arithDepth: s.arithDepth,
    caseDepth: s.caseDepth,
    caseSubjectDepth: s.caseSubjectDepth,
    caseArmDepth: s.caseArmDepth,
    innerCaseDepth: s.innerCaseDepth,
    innerParenDepth: s.innerParenDepth
  };
}
function keywordStateKey(c) {
  return `${c.inDoubleBracket ? 1 : 0}:${c.inCaseBody ? 1 : 0}:${c.arithDepth}:${c.caseDepth}:${c.caseSubjectDepth}:${c.caseArmDepth}:${c.innerCaseDepth}:${c.innerParenDepth}`;
}
function scanDoubleParen(words, openIdx, isObf) {
  let depth = 2;
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (w === "((") {
      depth = Math.min(depth + 2, MAX_ARITH_DEPTH);
      continue;
    }
    if (w === "(") {
      depth = Math.min(depth + 1, MAX_ARITH_DEPTH);
      continue;
    }
    if (w === ")") {
      depth -= 1;
      if (depth === 0) {
        return { end: k > openIdx + 1 && words[k - 1] === ")" && !isObf(k - 1) ? k : -1, depth: 0 };
      }
    }
  }
  return { end: -1, depth };
}
function findDoubleBracketEnd(words, openIdx, isObf) {
  for (let k = openIdx + 1; k < words.length; k += 1) {
    if (!isObf(k) && words[k] === "]]") return k;
  }
  return -1;
}
function canPrecedeInnerCase(words, k, isObf) {
  if (k === 0 || !isObf(k - 1) && INNER_CASE_PRECEDERS.has(words[k - 1])) return true;
  if (k >= 2 && !isObf(k - 2) && (k === 2 || !isObf(k - 3) && INNER_CASE_PRECEDERS.has(words[k - 3]))) {
    const w2 = words[k - 2], w1 = words[k - 1];
    if (w2 === "time" && !isObf(k - 1) && (w1 === "-p" || w1 === "--")) return true;
    if (w2 === "coproc" && SHELL_IDENT_RE.test(w1) || w2 === "function" && !isObf(k - 1) && w1.length > 0 && w1 !== "(" && w1 !== ")" && w1 !== "((") return true;
  }
  return k >= 3 && !isObf(k - 3) && !isObf(k - 2) && !isObf(k - 1) && (k === 3 || !isObf(k - 4) && INNER_CASE_PRECEDERS.has(words[k - 4])) && words[k - 3] === "time" && words[k - 2] === "-p" && words[k - 1] === "--";
}
function stepCaseDepth(words, k, isObf, baseCaseDepth, st) {
  const w = words[k];
  if (w === "((" || w === "(") {
    const inc = w === "((" ? 2 : 1;
    if (st.innerCase > 0) st.innerParen = Math.min(st.innerParen + inc, MAX_ARITH_DEPTH);
    else st.depth = Math.min(st.depth + inc, MAX_ARITH_DEPTH);
    return 0;
  }
  if (st.depth > baseCaseDepth && w === "case" && canPrecedeInnerCase(words, k, isObf)) {
    st.innerCase = Math.min(st.innerCase + 1, MAX_ARITH_DEPTH);
    return 0;
  }
  if (st.innerCase > 0 && st.innerParen === 0 && w === "esac" && (k === 0 || !isObf(k - 1) && INNER_ESAC_PRECEDERS.has(words[k - 1]))) {
    st.innerCase -= 1;
    return 0;
  }
  if (w === ")") {
    if (st.innerCase > 0) {
      if (st.innerParen > 0) st.innerParen -= 1;
      return 0;
    }
    if (st.depth === 0) return -1;
    st.depth -= 1;
    return st.depth === 0 ? 1 : 0;
  }
  return 0;
}
function scanCaseSubjectIn(words, startIdx, isObf, startDepth = 0, minInIdx = startIdx, startInnerCase = 0, startInnerParen = 0) {
  const st = { depth: startDepth, innerCase: startInnerCase, innerParen: startInnerParen };
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    if (st.depth === 0 && st.innerCase === 0 && k >= minInIdx && words[k] === "in") {
      return { inIdx: k, depth: 0, innerCase: 0, innerParen: 0 };
    }
    if (stepCaseDepth(words, k, isObf, 0, st) === -1) return { inIdx: -1, depth: 0, innerCase: 0, innerParen: 0 };
  }
  return { inIdx: -1, ...st };
}
function scanCaseArmClose(words, startIdx, isObf, startDepth = 1, startInnerCase = 0, startInnerParen = 0) {
  const st = { depth: startDepth, innerCase: startInnerCase, innerParen: startInnerParen };
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    if (stepCaseDepth(words, k, isObf, 1, st) === 1) return { end: k, depth: 0, innerCase: 0, innerParen: 0 };
  }
  return { end: -1, ...st };
}
function enterCaseAfterIn(words, inIdx, isObf, state) {
  let patStart = inIdx + 1;
  if (patStart >= words.length) return { action: "break", opaque: true };
  if (words[patStart] === "esac" && !isObf(patStart)) {
    if (state.caseDepth > 0) {
      state.caseDepth -= 1;
      state.inCaseBody = state.caseDepth > 0;
    }
    return patStart + 1 < words.length ? { action: "continue", nextIdx: patStart + 1, opaque: true } : { action: "break", opaque: true };
  }
  if (words[patStart] === "(" && !isObf(patStart)) patStart += 1;
  const { end: closeIdx, depth, innerCase, innerParen } = scanCaseArmClose(words, patStart, isObf, 1);
  if (closeIdx !== -1) {
    state.inCaseBody = true;
    return closeIdx + 1 < words.length ? { action: "continue", nextIdx: closeIdx + 1, opaque: true } : { action: "break", opaque: true };
  }
  state.caseArmDepth = depth;
  state.innerCaseDepth = innerCase;
  state.innerParenDepth = innerParen;
  return { action: "break", opaque: true };
}
function findSplitCompoundTail(words, startIdx, isObf, inDoubleBracket, arithDepth) {
  let aDepth = arithDepth;
  let bDepth = 0;
  for (let k = startIdx; k < words.length; k += 1) {
    if (isObf(k)) continue;
    const w = words[k];
    if (aDepth > 0) {
      if (w === "((") {
        aDepth = Math.min(aDepth + 2, MAX_ARITH_DEPTH);
        continue;
      }
      if (w === "(") {
        aDepth = Math.min(aDepth + 1, MAX_ARITH_DEPTH);
        continue;
      }
      if (w === ")") {
        aDepth -= 1;
        if (aDepth === 0) {
          let end = k + 1;
          while (end < words.length && words[end] === ")" && !isObf(end)) end += 1;
          if (end >= startIdx + 2 && words[end - 1] === ")" && !isObf(end - 1) && words[end - 2] === ")" && !isObf(end - 2) && end < words.length && !isObf(end) && ARITH_BODY_OPENERS.has(words[end])) {
            return { kind: "arith", nextIdx: end, arithDepth: 0 };
          }
          return { kind: "arith-close", arithDepth: 0 };
        }
      }
      continue;
    }
    if (inDoubleBracket) {
      if (w === "((") {
        bDepth += 2;
        continue;
      }
      if (w === "(") {
        bDepth += 1;
        continue;
      }
      if (w === ")") {
        if (bDepth > 0) bDepth -= 1;
        continue;
      }
      if (bDepth === 0 && w === "]]") {
        if (k + 1 < words.length && !isObf(k + 1) && COND_BODY_OPENERS.has(words[k + 1])) {
          return { kind: "bracket", nextIdx: k + 1 };
        }
        return { kind: "bracket-close" };
      }
    }
  }
  return aDepth > 0 ? { kind: "arith-cont", arithDepth: aDepth } : null;
}
function tryUnwrapShellKeyword(words, idx, isObf, state) {
  const tok = words[idx];
  const unquoted = !isObf(idx);
  if (unquoted && tok === "esac" && state.caseArmDepth === 0 && state.caseSubjectDepth === 0) {
    if (state.caseDepth > 0) {
      state.caseDepth -= 1;
      state.inCaseBody = state.caseDepth > 0;
    }
  }
  if (!state.checkedTail && (state.inDoubleBracket || state.arithDepth > 0)) {
    const hit = findSplitCompoundTail(words, idx, isObf, state.inDoubleBracket, state.arithDepth);
    if (hit?.kind === "arith") {
      state.arithDepth = 0;
      return { action: "continue", nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === "bracket") {
      state.inDoubleBracket = false;
      return { action: "continue", nextIdx: hit.nextIdx, opaque: true };
    }
    if (hit?.kind === "arith-close") state.arithDepth = 0;
    else if (hit?.kind === "arith-cont") state.arithDepth = hit.arithDepth;
    else if (hit?.kind === "bracket-close") state.inDoubleBracket = false;
    state.checkedTail = true;
  }
  if (!state.checkedCaseSubject && state.caseSubjectDepth > 0) {
    const { inIdx, depth, innerCase, innerParen } = scanCaseSubjectIn(
      words,
      idx,
      isObf,
      state.caseSubjectDepth,
      idx,
      state.innerCaseDepth,
      state.innerParenDepth
    );
    if (inIdx !== -1) {
      state.caseSubjectDepth = 0;
      state.innerCaseDepth = 0;
      state.innerParenDepth = 0;
      return enterCaseAfterIn(words, inIdx, isObf, state);
    }
    state.caseSubjectDepth = depth;
    state.innerCaseDepth = depth > 0 ? innerCase : 0;
    state.innerParenDepth = depth > 0 ? innerParen : 0;
    state.checkedCaseSubject = true;
    return { action: "break", opaque: true };
  }
  if (!state.checkedCaseArm && state.caseArmDepth > 0) {
    const { end, depth, innerCase, innerParen } = scanCaseArmClose(
      words,
      idx,
      isObf,
      state.caseArmDepth,
      state.innerCaseDepth,
      state.innerParenDepth
    );
    if (end !== -1) {
      state.caseArmDepth = 0;
      state.innerCaseDepth = 0;
      state.innerParenDepth = 0;
      state.inCaseBody = true;
      return end + 1 < words.length ? { action: "continue", nextIdx: end + 1, opaque: true } : { action: "break", opaque: true };
    }
    state.caseArmDepth = depth;
    state.innerCaseDepth = innerCase;
    state.innerParenDepth = innerParen;
    state.checkedCaseArm = true;
  }
  if (state.caseArmDepth === 0 && state.caseSubjectDepth === 0 && !state.inCaseBody && (tok !== "(" && tok !== ")" || !unquoted) && words[idx + 1] === ")" && !isObf(idx + 1)) {
    if (idx + 2 < words.length && words[idx + 2] !== ")") {
      if (state.caseDepth > 0) state.inCaseBody = true;
      return { action: "continue", nextIdx: idx + 2, opaque: true };
    }
    if (idx + 2 === words.length && state.caseDepth > 0) {
      state.inCaseBody = true;
      return { action: "break", opaque: true };
    }
  }
  if (!state.checkedCaseArm && state.caseArmDepth === 0 && state.caseSubjectDepth === 0 && !state.inCaseBody && /[$@!+*?]$/.test(tok) && (words[idx + 1] === "(" || words[idx + 1] === "((") && !isObf(idx + 1)) {
    const { end: closeIdx, depth, innerCase, innerParen } = scanCaseArmClose(words, idx, isObf, 1);
    if (closeIdx !== -1) {
      if (closeIdx + 1 < words.length && words[closeIdx + 1] !== ")") {
        if (state.caseDepth > 0) state.inCaseBody = true;
        return { action: "continue", nextIdx: closeIdx + 1, opaque: true };
      }
      if (closeIdx + 1 === words.length && state.caseDepth > 0) {
        state.inCaseBody = true;
        return { action: "break", opaque: true };
      }
    }
    if (closeIdx === -1 && state.caseDepth > 0 && depth >= 2) {
      state.caseArmDepth = depth;
      state.innerCaseDepth = innerCase;
      state.innerParenDepth = innerParen;
    }
    state.checkedCaseArm = true;
  }
  if (unquoted) {
    if (tok === "(" || tok === "{" || tok === "!") {
      return { action: "continue", nextIdx: idx + 1, opaque: false };
    }
    if (SHELL_CONTROL_KEYWORDS.has(tok)) {
      return { action: "continue", nextIdx: idx + 1, opaque: true };
    }
    if (SHELL_COMPOUND_CLOSERS.has(tok) && idx + 1 < words.length) {
      return { action: "continue", nextIdx: idx + 1, opaque: true };
    }
    if (tok === "((") {
      const { end, depth } = scanDoubleParen(words, idx, isObf);
      if (end === -1) {
        if (state.arithDepth === 0) state.arithDepth = depth;
        return { action: "break", opaque: true };
      }
      if (end + 1 < words.length && !isObf(end + 1) && ARITH_BODY_OPENERS.has(words[end + 1])) {
        return { action: "continue", nextIdx: end + 1, opaque: true };
      }
      return { action: "break", opaque: true };
    }
    if (tok === "[[") {
      const end = findDoubleBracketEnd(words, idx, isObf);
      if (end === -1) {
        state.inDoubleBracket = true;
        return { action: "break", opaque: true };
      }
      if (end + 1 < words.length && !isObf(end + 1) && COND_BODY_OPENERS.has(words[end + 1])) {
        return { action: "continue", nextIdx: end + 1, opaque: true };
      }
      return { action: "break", opaque: true };
    }
    if (tok === "coproc") {
      let next = idx + 1;
      if (next + 1 < words.length && SHELL_IDENT_RE.test(words[next]) && !isObf(next + 1) && COPROC_COMPOUND_OPENERS.has(words[next + 1])) {
        next += 1;
      }
      return { action: "continue", nextIdx: next, opaque: true };
    }
    if (tok === "function") {
      let next = idx + (idx + 1 < words.length ? 2 : 1);
      if (words[next] === "(" && words[next + 1] === ")" && !isObf(next) && !isObf(next + 1)) next += 2;
      return { action: "continue", nextIdx: next, opaque: true };
    }
    if (tok === "for" || tok === "select") {
      if (tok === "for" && words[idx + 1] === "((" && !isObf(idx + 1)) {
        const { end, depth } = scanDoubleParen(words, idx + 1, isObf);
        if (end === -1) {
          if (state.arithDepth === 0) state.arithDepth = depth;
          return { action: "break", opaque: true };
        }
        if (end + 1 < words.length && !isObf(end + 1) && (words[end + 1] === "do" || words[end + 1] === "{")) {
          return { action: "continue", nextIdx: end + 1, opaque: true };
        }
        return { action: "break", opaque: true };
      }
      if (idx + 2 < words.length && SHELL_IDENT_RE.test(words[idx + 1]) && !isObf(idx + 1) && words[idx + 2] === "do" && !isObf(idx + 2)) {
        return { action: "continue", nextIdx: idx + 3, opaque: true };
      }
      return { action: "break", opaque: true };
    }
    if (tok === "case" && state.caseArmDepth === 0 && state.caseSubjectDepth === 0) {
      state.caseDepth = Math.min(state.caseDepth + 1, MAX_ARITH_DEPTH);
      state.inCaseBody = false;
      const { inIdx, depth, innerCase, innerParen } = scanCaseSubjectIn(words, idx + 1, isObf, 0, idx + 2);
      if (inIdx === -1) {
        if (depth > 0) {
          state.caseSubjectDepth = depth;
          state.innerCaseDepth = innerCase;
          state.innerParenDepth = innerParen;
        }
        return { action: "break", opaque: true };
      }
      return enterCaseAfterIn(words, inIdx, isObf, state);
    }
    if (!tok.includes("$") && words[idx + 1] === "(" && words[idx + 2] === ")" && !isObf(idx + 1) && !isObf(idx + 2)) {
      return { action: "continue", nextIdx: idx + 3, opaque: true };
    }
  }
  return null;
}

// packages/core/lib/shell-prefix.mjs
var ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
var SYSTEM_BIN_PATH_RE = /^\/(?:usr\/(?:local\/)?)?s?bin\/[A-Za-z0-9._+-]+$/;
var SAFE_ENV_VARS = /* @__PURE__ */ new Set([
  "NODE_ENV",
  "CI",
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "FORCE_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_COLLATE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LC_TIME",
  "TZ",
  "COLUMNS",
  "LINES",
  "DEBUG",
  "VERBOSE",
  "ADLC_TICKET",
  "ADLC_LIVE_AGY"
]);
var CWD_ENV_VARS = /* @__PURE__ */ new Set(["CDPATH", "GIT_DIR", "GIT_WORK_TREE"]);
var SUDO_VAL_OPTS = [
  ["--user", 3],
  ["--group", 3],
  ["--host", 4],
  ["--prompt", 5],
  ["--close-from", 4],
  ["--command-timeout", 4],
  ["--role", 4, true],
  ["--type", 3, true],
  ["--other-user", 3, true]
];
var isDangerousEnvVar = (name) => !SAFE_ENV_VARS.has(name);
var isBenignLocalAssignVar = (name) => typeof name === "string" && name.length > 0 && !/[A-Z]/.test(name) && !name.startsWith("npm_config_");
var isCwdEnvVar = (name) => CWD_ENV_VARS.has(name);
function isTrustedVerbPath(rawVerb) {
  if (!rawVerb || !rawVerb.includes("/")) return true;
  if (rawVerb.endsWith("/.") || rawVerb.endsWith("/..")) return false;
  return SYSTEM_BIN_PATH_RE.test(rawVerb);
}
function baseVerb(word) {
  if (!word) return "";
  const idx = word.lastIndexOf("/");
  return idx === -1 ? word : word.slice(idx + 1);
}
function unwrapCommandPrefix(words, wordMeta = null, state = null) {
  const envAssignments = [];
  const wrapperWriteTargets = [];
  const wrapperCwdTargets = [];
  let changesCwd = false, opaque = false, usedEnvWrapper = false, mutating = false, allowShellPrefix = true, idx = 0;
  const kwState = state ?? createKeywordState();
  const isObf = (i) => Boolean(wordMeta?.[i]?.obfuscated);
  const recordEnvAssign = (token) => {
    const eq = token.indexOf("=");
    const name = token.slice(0, eq);
    envAssignments.push(name);
    const val = token.slice(eq + 1);
    if (!val) return;
    if (name === "GIT_DIR" || name === "GIT_WORK_TREE") wrapperCwdTargets.push(val);
    else if (name === "CDPATH") {
      for (const p of val.split(":")) if (p) wrapperCwdTargets.push(p);
    }
  };
  while (idx < words.length) {
    const tok = words[idx];
    const unquoted = !isObf(idx);
    if (allowShellPrefix) {
      const kw = tryUnwrapShellKeyword(words, idx, isObf, kwState);
      if (kw) {
        if (kw.opaque) opaque = true;
        if (kw.action === "continue") {
          idx = kw.nextIdx;
          continue;
        }
        break;
      }
    }
    if (ENV_ASSIGNMENT_RE.test(tok)) {
      allowShellPrefix = false;
      recordEnvAssign(tok);
      idx += 1;
      continue;
    }
    const v = baseVerb(tok);
    if (v === "env") {
      allowShellPrefix = false;
      usedEnvWrapper = true;
      if (!isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      let afterOpts = false;
      while (idx < words.length) {
        const arg = words[idx];
        if (!afterOpts && (arg === "--" || arg === "-")) {
          if (isObf(idx)) opaque = true;
          afterOpts = true;
          idx += 1;
          if (arg === "--" && words[idx] === "-") {
            if (isObf(idx)) opaque = true;
            idx += 1;
          }
          continue;
        }
        if (afterOpts) {
          if (arg.includes("=")) {
            recordEnvAssign(arg);
            idx += 1;
            continue;
          }
          break;
        }
        if (!arg.startsWith("-")) {
          if (arg.includes("=")) {
            afterOpts = true;
            recordEnvAssign(arg);
            idx += 1;
            continue;
          }
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq), hasEq = eq !== -1;
          if (opt.length >= 3 && "--chdir".startsWith(opt)) {
            changesCwd = true;
            const dir = hasEq ? arg.slice(eq + 1) : words[idx + 1];
            if (dir) wrapperCwdTargets.push(dir);
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && "--split-string".startsWith(opt)) {
            opaque = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && "--unset".startsWith(opt)) {
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 3 && !hasEq && ("--ignore-environment".startsWith(opt) || "--null".startsWith(opt))) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === "i" || ch === "0") continue;
          if (ch === "v") {
            opaque = true;
            continue;
          }
          if (ch === "C") {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            const dir = consumedNext ? words[idx + 1] : arg.slice(j + 1);
            if (dir) wrapperCwdTargets.push(dir);
            break;
          }
          if (ch === "S") {
            opaque = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if (ch === "u") {
            consumedNext = j === arg.length - 1;
            break;
          }
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === "command" || v === "builtin" || v === "time" || v === "nohup") {
      const isTimeKeyword = tok === "time" && unquoted && allowShellPrefix;
      if (!isTimeKeyword) allowShellPrefix = false;
      if (!isTrustedVerbPath(tok) || !unquoted || v === "time" && !isTimeKeyword) opaque = true;
      idx += 1;
      if (isTimeKeyword) {
        if (words[idx] === "-p" && !isObf(idx)) idx += 1;
        if (words[idx] === "--" && !isObf(idx)) idx += 1;
      } else if (v === "time") {
        while (idx < words.length && words[idx].startsWith("-")) {
          const arg = words[idx];
          if (arg === "--") {
            idx += 1;
            break;
          }
          if (arg.startsWith("--")) {
            const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq);
            const isOut = opt.length >= 3 && "--output".startsWith(opt);
            const isFmt = opt.length >= 3 && "--format".startsWith(opt);
            if (isOut) {
              mutating = true;
              const target = eq !== -1 ? arg.slice(eq + 1) : words[idx + 1];
              if (target) wrapperWriteTargets.push(target);
            }
            idx += (isOut || isFmt) && eq === -1 ? 2 : 1;
            continue;
          }
          let consumedNext = false;
          for (let j = 1; j < arg.length; j += 1) {
            if (arg[j] === "o") {
              mutating = true;
              const target = j === arg.length - 1 ? words[idx + 1] : arg.slice(j + 1);
              if (target) wrapperWriteTargets.push(target);
              consumedNext = j === arg.length - 1;
              break;
            }
            if (arg[j] === "f") {
              consumedNext = j === arg.length - 1;
              break;
            }
            if (!"pvqa".includes(arg[j])) break;
          }
          idx += consumedNext ? 2 : 1;
        }
      } else {
        while (idx < words.length && (words[idx] === "--" || v === "command" && /^-p+$/.test(words[idx]))) {
          if (isObf(idx)) opaque = true;
          const stop = words[idx] === "--";
          idx += 1;
          if (stop) break;
        }
      }
      continue;
    }
    if (tok === "exec") {
      allowShellPrefix = false;
      opaque = true;
      idx += 1;
      while (idx < words.length && words[idx].startsWith("-")) {
        const arg = words[idx];
        if (arg === "--") {
          idx += 1;
          break;
        }
        if (arg === "-") break;
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          if (arg[j] === "c" || arg[j] === "l") continue;
          if (arg[j] === "a") {
            consumedNext = j === arg.length - 1;
            break;
          }
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      continue;
    }
    if (v === "nice") {
      allowShellPrefix = false;
      if (!isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      while (idx < words.length && words[idx].startsWith("-")) {
        const arg = words[idx];
        if (arg === "--") {
          if (isObf(idx)) opaque = true;
          idx += 1;
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg === "-n") {
          idx += 2;
          continue;
        }
        if (/^-n?[+-]?\d+$/.test(arg)) {
          idx += 1;
          continue;
        }
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq);
          if (opt.length >= 3 && "--adjustment".startsWith(opt)) {
            idx += eq === -1 ? 2 : 1;
            continue;
          }
        }
        opaque = true;
        idx += 1;
      }
      continue;
    }
    if (v === "sudo" || v === "sudoedit") {
      allowShellPrefix = false;
      let sudoEdit = v === "sudoedit";
      if (sudoEdit || !isTrustedVerbPath(tok) || !unquoted) opaque = true;
      idx += 1;
      while (idx < words.length) {
        const arg = words[idx];
        if (arg === "--") {
          if (isObf(idx)) opaque = true;
          idx += 1;
          break;
        }
        if (!arg.startsWith("-")) {
          if (!sudoEdit && arg.indexOf("=") > 0) {
            recordEnvAssign(arg);
            idx += 1;
            continue;
          }
          break;
        }
        if (isObf(idx)) opaque = true;
        if (arg.startsWith("--")) {
          const eq = arg.indexOf("="), opt = eq === -1 ? arg : arg.slice(0, eq), hasEq = eq !== -1;
          if (opt.length >= 4 && "--chdir".startsWith(opt) || opt.length >= 5 && "--chroot".startsWith(opt)) {
            changesCwd = true;
            const dir = hasEq ? arg.slice(eq + 1) : words[idx + 1];
            if (dir) wrapperCwdTargets.push(dir);
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (opt.length >= 4 && "--login".startsWith(opt)) {
            changesCwd = true;
            opaque = true;
            idx += 1;
            continue;
          }
          if (opt.length >= 4 && "--shell".startsWith(opt)) {
            opaque = true;
            idx += 1;
            continue;
          }
          if (!hasEq && opt.length >= 3 && "--edit".startsWith(opt)) {
            sudoEdit = true;
            opaque = true;
            idx += 1;
            continue;
          }
          const valMatch = SUDO_VAL_OPTS.find(([f, n]) => opt.length >= n && f.startsWith(opt));
          if (valMatch) {
            if (valMatch[2]) opaque = true;
            idx += hasEq ? 1 : 2;
            continue;
          }
          if (!hasEq && (opt === "--non-interactive" || opt === "--preserve-env" || opt === "--stdin" || opt === "--background")) {
            idx += 1;
            continue;
          }
          opaque = true;
          idx += 1;
          continue;
        }
        let consumedNext = false;
        for (let j = 1; j < arg.length; j += 1) {
          const ch = arg[j];
          if (ch === "D" || ch === "R") {
            changesCwd = true;
            consumedNext = j === arg.length - 1;
            const dir = consumedNext ? words[idx + 1] : arg.slice(j + 1);
            if (dir) wrapperCwdTargets.push(dir);
            break;
          }
          if (ch === "i") {
            changesCwd = true;
            opaque = true;
            continue;
          }
          if (ch === "s") {
            opaque = true;
            continue;
          }
          if (ch === "e") {
            sudoEdit = true;
            opaque = true;
            continue;
          }
          if ("ughpCTrtU".includes(ch)) {
            if ("rtU".includes(ch)) opaque = true;
            consumedNext = j === arg.length - 1;
            break;
          }
          if ("nNESbBHPkKA".includes(ch)) continue;
          opaque = true;
          break;
        }
        idx += consumedNext ? 2 : 1;
      }
      if (sudoEdit) {
        mutating = true;
        opaque = true;
        for (let k = idx; k < words.length; k += 1) {
          if (words[k] && (words[k] !== "(" && words[k] !== ")" || isObf(k))) wrapperWriteTargets.push(words[k]);
        }
        break;
      }
      continue;
    }
    break;
  }
  const rawVerb = words[idx] ?? "";
  return {
    rawVerb,
    verb: baseVerb(rawVerb),
    args: words.slice(idx + 1),
    envAssignments,
    changesCwd,
    opaque,
    usedEnvWrapper,
    mutating,
    wrapperWriteTargets,
    wrapperCwdTargets,
    kwCarry: snapshotKeywordState(kwState),
    verbObfuscated: isObf(idx),
    argObfuscated: wordMeta ? wordMeta.slice(idx + 1).map((m) => Boolean(m.obfuscated)) : []
  };
}
var SHELL_BIN_VERBS = /* @__PURE__ */ new Set(["sh", "bash", "dash", "zsh", "ksh", "fish"]);
var INTERPRETER_VERBS = /* @__PURE__ */ new Set(["python", "python3", "perl", "ruby", "php", "lua", "deno", "bun"]);
var INTERPRETER_MUTATION_API_RE = /(?:writeFile|appendFile|rmSync|renameSync|copyFile|truncateSync|mkdirSync|write_text|write_bytes)/;
var FILE_RUBY_WRITE_RE = /\bFile\.(?:write|open)\b/;
var NODE_OPAQUE_LOADER_RE = /^(?:-r(?:=|$|\S)|--(?:require|import|loader|experimental-loader|test-global-setup)(?:=|$))/;
var NODE_EVAL_FLAG_RE = /^(?:-[a-zA-Z]*[ep]|--eval|--print)(?:=|$)/;
var SHORT_C_FLAG_RE = /^-[a-zA-Z]*c$/;
var SHORT_E_FLAG_RE = /^-[a-zA-Z]*e$/;
var VERSION_HELP_LONG_ONLY = /* @__PURE__ */ new Set(["--version", "--help"]);
var VERSION_HELP_PY_NET = /* @__PURE__ */ new Set(["-V", "--version", "-h", "--help"]);
var VERSION_HELP_NODE_NPM = /* @__PURE__ */ new Set(["-v", "--version", "-h", "--help"]);
var VERSION_HELP_FILE = /* @__PURE__ */ new Set(["-v", "--version", "--help"]);
var SAFE_VERSION_HELP_FLAGS = /* @__PURE__ */ new Map([
  ["sh", VERSION_HELP_LONG_ONLY],
  ["bash", VERSION_HELP_LONG_ONLY],
  ["dash", VERSION_HELP_LONG_ONLY],
  ["zsh", VERSION_HELP_LONG_ONLY],
  ["ksh", VERSION_HELP_LONG_ONLY],
  ["fish", VERSION_HELP_LONG_ONLY],
  ["python", VERSION_HELP_PY_NET],
  ["python3", VERSION_HELP_PY_NET],
  ["node", VERSION_HELP_NODE_NPM],
  ["npm", VERSION_HELP_NODE_NPM],
  ["ruby", VERSION_HELP_LONG_ONLY],
  ["perl", VERSION_HELP_LONG_ONLY],
  ["php", VERSION_HELP_LONG_ONLY],
  ["lua", VERSION_HELP_LONG_ONLY],
  ["deno", VERSION_HELP_LONG_ONLY],
  ["bun", VERSION_HELP_LONG_ONLY],
  ["curl", VERSION_HELP_PY_NET],
  ["wget", VERSION_HELP_PY_NET],
  ["sort", VERSION_HELP_LONG_ONLY],
  ["file", VERSION_HELP_FILE]
]);
function isSafeVersionOrHelpOnly(verb, args, {
  hasInputRedirect = false,
  hasPipe = false,
  hasEnvAssignments = false,
  hasObfuscatedArgs = false
} = {}) {
  if (hasInputRedirect || hasPipe || hasEnvAssignments || hasObfuscatedArgs) return false;
  const allowed = SAFE_VERSION_HELP_FLAGS.get(verb);
  if (!allowed) return false;
  const clean = args.filter((a) => a !== "(" && a !== ")");
  return clean.length === 1 && allowed.has(clean[0]);
}
function hasPythonOpenWriteCall(s) {
  if (!s.includes("open") || !s.includes(",")) return false;
  const modeRe = /,[ \t\n]*['"][^'"\nwax+]*[wax+][^'"\n]*['"]/g;
  let m, lastChecked = 0, sawOpenSinceClose = false;
  while ((m = modeRe.exec(s)) !== null) {
    const slice = s.slice(lastChecked, m.index);
    const lastClose = slice.lastIndexOf(")");
    const searchFrom = lastClose === -1 ? slice : slice.slice(lastClose + 1);
    if (lastClose !== -1) sawOpenSinceClose = false;
    if (/\bopen[ \t]*\(/.test(searchFrom)) sawOpenSinceClose = true;
    if (sawOpenSinceClose) return true;
    lastChecked = m.index;
  }
  return false;
}
function hasInterpreterArgMutation(u) {
  if (u.verb === "python" || u.verb === "python3") {
    return u.args.some((arg) => hasPythonOpenWriteCall(arg) || INTERPRETER_MUTATION_API_RE.test(arg));
  }
  if (u.verb === "ruby") return u.args.some((arg) => FILE_RUBY_WRITE_RE.test(arg) || INTERPRETER_MUTATION_API_RE.test(arg));
  if (u.verb === "node") return u.args.some((arg) => INTERPRETER_MUTATION_API_RE.test(arg));
  return false;
}
function segmentHasOpaqueInterpreterFlag(words, hasSingleLiteralWrite) {
  let sawShell = false, sawNode = false, sawPython = false, sawRuby = false;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (sawShell && SHORT_C_FLAG_RE.test(w)) return true;
    if (sawNode && NODE_OPAQUE_LOADER_RE.test(w)) return true;
    if (!hasSingleLiteralWrite) {
      if (sawNode && NODE_EVAL_FLAG_RE.test(w)) return true;
      if (sawPython && SHORT_C_FLAG_RE.test(w)) return true;
      if (sawRuby && SHORT_E_FLAG_RE.test(w)) return true;
    }
    const base = baseVerb(w);
    if (SHELL_BIN_VERBS.has(base)) sawShell = true;
    else if (base === "node") sawNode = true;
    else if (base === "python" || base === "python3") sawPython = true;
    else if (base === "ruby") sawRuby = true;
  }
  return false;
}
function isSafeRepoRelativePath(raw) {
  if (typeof raw !== "string") return false;
  const trimmed2 = raw.trim();
  if (!trimmed2 || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  const norm = trimmed2.replace(/\\/g, "/");
  if (norm.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(norm)) return false;
  return !norm.split("/").includes("..");
}
var SAFE_TEST_DIR_RE = /(?:^|\/)(?:tests?|specs?|__tests__)(?:\/|$)/i;
function isSafeTestTargetPath(tok) {
  const norm = tok.replace(/\\/g, "/");
  if (SAFE_TEST_DIR_RE.test(norm)) return true;
  const base = norm.slice(norm.lastIndexOf("/") + 1).toLowerCase();
  const testIdx = base.indexOf(".test.");
  if (testIdx !== -1 && testIdx + 6 < base.length) return true;
  const specIdx = base.indexOf(".spec.");
  return specIdx !== -1 && specIdx + 6 < base.length;
}

// packages/core/lib/shell-sed.mjs
function skipBracketClass(script, openIdx) {
  let i = openIdx + 1;
  if (i >= script.length) return -1;
  if (script[i] === "^") i += 1;
  if (i < script.length && script[i] === "]") i += 1;
  while (i < script.length) {
    const ch = script[i];
    if (ch === "]") return i + 1;
    if (ch === "[" && i + 1 < script.length && (script[i + 1] === ":" || script[i + 1] === "=" || script[i + 1] === ".")) {
      const closeIdx = script.indexOf(`${script[i + 1]}]`, i + 2);
      if (closeIdx === -1) return -1;
      i = closeIdx + 2;
      continue;
    }
    i += 1;
  }
  return -1;
}
function skipDelimited(script, pos, delim, regexMode = false) {
  let i = pos;
  while (i < script.length) {
    if (script[i] === "\\") {
      i += 2;
      continue;
    }
    if (script[i] === delim) return i + 1;
    if (regexMode && script[i] === "[") {
      const next = skipBracketClass(script, i);
      if (next === -1) return -1;
      i = next;
      continue;
    }
    i += 1;
  }
  return -1;
}
function skipSedAddress(script, pos) {
  let i = pos;
  while (i < script.length && (script[i] === " " || script[i] === "	")) i += 1;
  if (i >= script.length) return i;
  const ch = script[i];
  if (ch >= "0" && ch <= "9") {
    while (i < script.length && script[i] >= "0" && script[i] <= "9") i += 1;
    if (script[i] === "~") {
      i += 1;
      while (i < script.length && script[i] >= "0" && script[i] <= "9") i += 1;
    }
    return i;
  }
  if (ch === "$") return i + 1;
  if (ch === "+" || ch === "~") {
    i += 1;
    while (i < script.length && script[i] >= "0" && script[i] <= "9") i += 1;
    return i;
  }
  if (ch === "/" || ch === "\\" && i + 1 < script.length) {
    const start = ch === "/" ? i + 1 : i + 2;
    const delim = ch === "/" ? "/" : script[i + 1];
    const end = skipDelimited(script, start, delim, true);
    if (end === -1) return -1;
    let k = end;
    while (k < script.length && (script[k] === "I" || script[k] === "M")) k += 1;
    return k;
  }
  return pos;
}
var SED_SAFE_LONG_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--quiet",
  "--silent",
  "--regexp-extended",
  "--posix",
  "--unbuffered",
  "--separate",
  "--null-data",
  "--sandbox"
]);
var SED_SAFE_SHORT_BOOL_FLAGS = /* @__PURE__ */ new Set(["n", "r", "E", "u", "s", "z"]);
var SED_SAFE_SUB_FLAGS = /* @__PURE__ */ new Set(["g", "p", "i", "I", "m", "M", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
var SED_SUBST_SCRIPT_RE = /^[0-9$,/\\!\s]*[sy]([^\w\s\\]).*\1/;
function scanSedScript(script) {
  let mutating = false;
  let opaque = false;
  let hasExec = false;
  const writeTargets = [];
  let pos = 0;
  while (pos < script.length) {
    while (pos < script.length && /[\s;{}\n\r]/.test(script[pos])) pos += 1;
    if (pos >= script.length) break;
    if (script[pos] === "#") {
      const nl = script.indexOf("\n", pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    pos = skipSedAddress(script, pos);
    if (pos === -1) {
      mutating = true;
      opaque = true;
      break;
    }
    while (pos < script.length && (script[pos] === " " || script[pos] === "	")) pos += 1;
    if (pos < script.length && script[pos] === ",") {
      pos = skipSedAddress(script, pos + 1);
      if (pos === -1) {
        mutating = true;
        opaque = true;
        break;
      }
    }
    while (pos < script.length && (script[pos] === " " || script[pos] === "	" || script[pos] === "!")) pos += 1;
    if (pos >= script.length) break;
    const cmd = script[pos++];
    if (cmd === "{" || cmd === "}" || cmd === ";") continue;
    if (cmd === "w" || cmd === "W") {
      mutating = true;
      const nl = script.indexOf("\n", pos);
      const rawTarget = (nl === -1 ? script.slice(pos) : script.slice(pos, nl)).trim();
      if (rawTarget) writeTargets.push(rawTarget);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (cmd === "e") {
      mutating = true;
      opaque = true;
      hasExec = true;
      const nl = script.indexOf("\n", pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (cmd === "s") {
      if (pos >= script.length) {
        mutating = true;
        opaque = true;
        break;
      }
      const delim = script[pos];
      const afterPat = skipDelimited(script, pos + 1, delim, true);
      if (afterPat === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      const afterRep = skipDelimited(script, afterPat, delim, false);
      if (afterRep === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      pos = afterRep;
      while (pos < script.length && script[pos] !== ";" && script[pos] !== "}" && script[pos] !== "\n" && script[pos] !== "\r") {
        const flag = script[pos++];
        if (flag === " " || flag === "	") continue;
        if (flag === "e") {
          mutating = true;
          opaque = true;
          hasExec = true;
        } else if (flag === "w" || flag === "W") {
          mutating = true;
          const nl = script.indexOf("\n", pos);
          const rawTarget = (nl === -1 ? script.slice(pos) : script.slice(pos, nl)).trim();
          if (rawTarget) writeTargets.push(rawTarget);
          pos = nl === -1 ? script.length : nl + 1;
          break;
        } else if (!SED_SAFE_SUB_FLAGS.has(flag)) {
          mutating = true;
          opaque = true;
        }
      }
      continue;
    }
    if (cmd === "y") {
      if (pos >= script.length) {
        mutating = true;
        opaque = true;
        break;
      }
      const delim = script[pos];
      const afterSrc = skipDelimited(script, pos + 1, delim, false);
      if (afterSrc === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      const afterDst = skipDelimited(script, afterSrc, delim, false);
      if (afterDst === -1) {
        mutating = true;
        opaque = true;
        break;
      }
      pos = afterDst;
      continue;
    }
    if ("aicrR".includes(cmd)) {
      const nl = script.indexOf("\n", pos);
      pos = nl === -1 ? script.length : nl + 1;
      continue;
    }
    if (":btTqQlv".includes(cmd)) {
      while (pos < script.length && (script[pos] === " " || script[pos] === "	" || script[pos] === "\v" || script[pos] === "\f" || script[pos] === "\r")) {
        pos += 1;
      }
      while (pos < script.length && !/[\s;{}\n\r#]/.test(script[pos])) {
        pos += 1;
      }
      continue;
    }
    if ("pPdDnNhHgGx=zF".includes(cmd)) continue;
    mutating = true;
    opaque = true;
    break;
  }
  return { mutating, opaque, hasExec, writeTargets };
}
function analyzeSedSegment(args) {
  let quiet = false;
  let inPlace = false;
  let bareInPlace = false;
  let mutating = false;
  let opaque = false;
  let hasExplicitScript = false;
  const scripts = [];
  const positionals = [];
  const writeTargets = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") {
      for (let k = i + 1; k < args.length; k += 1) positionals.push(args[k]);
      break;
    }
    if (tok.startsWith("-") && tok.length > 1 && positionals.length > 0) {
      mutating = true;
      opaque = true;
    }
    if (tok === "--in-place") {
      inPlace = true;
      bareInPlace = true;
      mutating = true;
      if (args[i + 1] === "") opaque = true;
      continue;
    }
    if (tok.startsWith("--in-place=")) {
      inPlace = true;
      mutating = true;
      opaque = true;
      continue;
    }
    if (tok === "--file" || tok.startsWith("--file=")) {
      mutating = true;
      opaque = true;
      hasExplicitScript = true;
      if (tok === "--file") i += 1;
      continue;
    }
    if (tok === "--expression") {
      hasExplicitScript = true;
      if (i + 1 < args.length) scripts.push(args[++i]);
      else {
        mutating = true;
        opaque = true;
      }
      continue;
    }
    if (tok.startsWith("--expression=")) {
      hasExplicitScript = true;
      scripts.push(tok.slice("--expression=".length));
      continue;
    }
    if (tok === "--line-length") {
      if (i + 1 < args.length) i += 1;
      else {
        mutating = true;
        opaque = true;
      }
      continue;
    }
    if (tok.startsWith("--line-length=")) continue;
    if (SED_SAFE_LONG_BOOL_FLAGS.has(tok)) {
      if (tok === "--quiet" || tok === "--silent") quiet = true;
      continue;
    }
    if (tok.startsWith("--")) {
      mutating = true;
      opaque = true;
      continue;
    }
    if (tok.startsWith("-") && tok.length > 1) {
      for (let j = 1; j < tok.length; j += 1) {
        const fl = tok[j];
        if (fl === "i") {
          inPlace = true;
          mutating = true;
          if (j < tok.length - 1) {
            opaque = true;
          } else {
            bareInPlace = true;
            if (args[i + 1] === "") opaque = true;
          }
          break;
        }
        if (fl === "f") {
          mutating = true;
          opaque = true;
          hasExplicitScript = true;
          if (j === tok.length - 1) i += 1;
          break;
        }
        if (fl === "e") {
          hasExplicitScript = true;
          const inline = tok.slice(j + 1);
          if (inline.length > 0) scripts.push(inline);
          else if (i + 1 < args.length) scripts.push(args[++i]);
          else {
            mutating = true;
            opaque = true;
          }
          break;
        }
        if (fl === "l") {
          if (j === tok.length - 1) {
            if (i + 1 < args.length) i += 1;
            else {
              mutating = true;
              opaque = true;
            }
          }
          break;
        }
        if (SED_SAFE_SHORT_BOOL_FLAGS.has(fl)) {
          if (fl === "n") quiet = true;
          continue;
        }
        mutating = true;
        opaque = true;
        break;
      }
      continue;
    }
    positionals.push(tok);
  }
  if (bareInPlace && !hasExplicitScript) {
    if (positionals.length === 0) {
      opaque = true;
    } else if (positionals[0] === "") {
      opaque = true;
      positionals.shift();
      if (positionals.length > 0) scripts.push(positionals.shift());
    } else if (positionals.length >= 3) {
      const first = positionals.shift();
      scripts.push(first);
      if (/^\./.test(first) || first.includes("*") || !SED_SUBST_SCRIPT_RE.test(first)) {
        opaque = true;
      }
      const bsdCandidate = scanSedScript(positionals[0]);
      if (bsdCandidate.hasExec || bsdCandidate.writeTargets.length > 0) {
        opaque = true;
        for (const t of bsdCandidate.writeTargets) writeTargets.push(t);
      }
    } else {
      scripts.push(positionals.shift());
    }
  } else if (!hasExplicitScript && positionals.length > 0) {
    scripts.push(positionals.shift());
  } else if (bareInPlace) {
    if (positionals.length === 0 || positionals.length >= 2 || positionals[0] === "" || positionals[0].startsWith(".") && !positionals[0].startsWith("./") || positionals[0].includes("*")) {
      opaque = true;
    }
  }
  for (const script of scripts) {
    const res = scanSedScript(script);
    if (res.mutating) mutating = true;
    if (res.opaque) opaque = true;
    for (const t of res.writeTargets) writeTargets.push(t);
  }
  return { quiet, inPlace, mutating, opaque, writeTargets, files: [...positionals] };
}

// packages/core/lib/shell-commands.mjs
var GIT_VALUE_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
  "--attr-source"
]);
var GIT_SAFE_GLOBAL_FLAGS = /* @__PURE__ */ new Set([
  "--no-pager",
  "--no-replace-objects",
  "--literal-pathspecs",
  "--glob-pathspecs",
  "--noglob-pathspecs",
  "--icase-pathspecs",
  "--no-optional-locks",
  "--no-advice"
]);
var HOLLOW_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set(["--json", "--dry-run", "--help", "-h", "--version"]);
var HOLLOW_TEST_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base", "--max", "--files", "--timeout-ms"]);
var PREFLIGHT_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--json",
  "--gh",
  "--llm",
  "--help",
  "-h",
  "--version",
  "--no-mutation",
  "--skip-mutation"
]);
var PREFLIGHT_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base"]);
var RAILS_GUARD_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--json",
  "--help",
  "-h",
  "--version",
  "--quiet",
  "-q",
  "--strict"
]);
var RAILS_GUARD_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--base", "--ticket", "--tickets", "--rails"]);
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
var NODE_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--test",
  "--test-only",
  "--test-force-exit",
  "--experimental-test-coverage",
  "--no-warnings",
  "--enable-source-maps"
]);
var NODE_TEST_SAFE_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-shard"
]);
var SAFE_TEST_REPORTERS = /* @__PURE__ */ new Set(["spec", "tap", "dot", "junit", "lcov"]);
var NODE_CHECK_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--check",
  "-c",
  "--no-warnings",
  "--experimental-strip-types"
]);
var NODE_CHECK_SAFE_INPUT_TYPES = /* @__PURE__ */ new Set(["module", "commonjs"]);
var NPM_TEST_SAFE_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--silent",
  "-s",
  "--if-present",
  "--workspaces",
  "-ws",
  "--no-audit",
  "--no-fund"
]);
var NPM_TEST_PASSTHROUGH_BOOL_FLAGS = /* @__PURE__ */ new Set([
  "--test",
  "--test-only",
  "--test-force-exit",
  "--experimental-test-coverage",
  "--no-warnings",
  "--enable-source-maps",
  "--bail",
  "--silent",
  "--verbose",
  "--color",
  "--no-color",
  "--no-watch"
]);
var NPM_TEST_PASSTHROUGH_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-concurrency",
  "--test-timeout",
  "--test-shard",
  "--grep",
  "-g",
  "-t",
  "--testNamePattern"
]);
var GIT_READONLY_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "status",
  "diff",
  "show",
  "log",
  "rev-parse",
  "ls-files"
]);
var SAFE_STDOUT_VERBS = /* @__PURE__ */ new Set([
  "echo",
  "printf",
  "cat",
  "head",
  "tail",
  "wc",
  "nl",
  "ls",
  "pwd",
  "rg",
  "grep",
  "egrep",
  "fgrep",
  "base64",
  "tr",
  "cut",
  "jq",
  "rev",
  "true",
  "false",
  "date",
  "uname",
  "whoami",
  "id",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "stat",
  "diff",
  "cmp",
  "comm",
  "paste",
  "fold",
  "fmt",
  "od",
  "hexdump",
  "sha256sum",
  "md5sum",
  "shasum",
  "cksum",
  "seq",
  "yes",
  "sleep",
  "which"
]);
function isOpaqueTestArgs(args) {
  return args.some((a) => a === "-v" || a === "-R");
}
function gitSubcommand(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") return "";
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (tok.startsWith("-")) continue;
    return tok;
  }
  return "";
}
function gitHasCwdFlag(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") return false;
    if (tok === "-C" || tok.startsWith("-C") || tok === "--work-tree" || tok.startsWith("--work-tree=")) {
      return true;
    }
    if (GIT_VALUE_GLOBAL_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (!tok.startsWith("-")) return false;
  }
  return false;
}
function gitHasDangerousGlobalFlag(args) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "--") return false;
    if (!tok.startsWith("-")) return false;
    if (GIT_SAFE_GLOBAL_FLAGS.has(tok)) continue;
    return true;
  }
  return false;
}
function isReadOnlyGitBranch(segment) {
  if (!/^git[ \t]+branch(?=$|[ \t])/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
  if (tokens[0] !== "git" || tokens[1] !== "branch") return false;
  const args = tokens.slice(2);
  let hasListing = false;
  let hasPositional = false;
  let afterDoubleDash = false;
  for (const t of args) {
    if (!afterDoubleDash && t === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && t.startsWith("-")) {
      if (MUTATING_BRANCH_FLAGS.has(t) || t.startsWith("--set-upstream-to=")) return false;
      if (/^-[a-zA-Z]*[dDmMcCfu]/.test(t)) return false;
      const base = t.split("=")[0];
      if (LISTING_BRANCH_FLAGS.has(base)) {
        hasListing = true;
        continue;
      }
      if (READONLY_BRANCH_FLAGS.has(base)) continue;
      if (/^-[arvl]+$/.test(t)) {
        if (t.includes("l")) hasListing = true;
        continue;
      }
      return false;
    }
    hasPositional = true;
  }
  return hasPositional ? hasListing : true;
}
function isReadOnlyGitSegment(segment, unwrap) {
  if (unwrap.verb !== "git") return false;
  if (gitHasDangerousGlobalFlag(unwrap.args) || gitHasCwdFlag(unwrap.args)) return false;
  if (unwrap.args.some((w) => w === "--ext-diff" || w === "--textconv" || w === "--output" || w.startsWith("--output="))) {
    return false;
  }
  const sub = gitSubcommand(unwrap.args);
  if (sub === "branch") return isReadOnlyGitBranch(segment);
  return GIT_READONLY_SUBCOMMANDS.has(sub);
}
function isReadOnlyNodeTest(segment) {
  if (!/^node[ \t]+--test(?=$|[ \t])/.test(segment)) return false;
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== "node" || tokens[1] !== "--test" || detailed[0]?.obfuscated || detailed[1]?.obfuscated) return false;
  let sawPositional = false;
  let afterDoubleDash = false;
  for (let i = 2; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!sawPositional && !afterDoubleDash && tok === "--") {
      if (detailed[i]?.obfuscated) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!sawPositional && !afterDoubleDash && tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (inlineVal === null && detailed[i]?.obfuscated) return false;
      if (NODE_TEST_SAFE_BOOL_FLAGS.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (flag === "--test-reporter") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val || !SAFE_TEST_REPORTERS.has(val)) return false;
        continue;
      }
      if (flag === "--test-reporter-destination") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val) return false;
        continue;
      }
      if (NODE_TEST_SAFE_VALUE_FLAGS.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (val === void 0 || val === "") return false;
        continue;
      }
      return false;
    }
    if (!afterDoubleDash && tok.startsWith("-")) return false;
    if (!isSafeRepoRelativePath(tok) || !isSafeTestTargetPath(tok)) return false;
    sawPositional = true;
  }
  return true;
}
function isReadOnlyNodeCheck(segment) {
  if (!/^node[ \t]+/.test(segment)) return false;
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== "node" || detailed[0]?.obfuscated) return false;
  let sawCheck = false;
  let sawPositional = false;
  let afterDoubleDash = false;
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!sawPositional && !afterDoubleDash && tok === "--") {
      if (detailed[i]?.obfuscated || !sawCheck) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!sawPositional && !afterDoubleDash && tok.startsWith("-")) {
      if (NODE_CHECK_SAFE_BOOL_FLAGS.has(tok)) {
        if (detailed[i]?.obfuscated) return false;
        if (tok === "--check" || tok === "-c") sawCheck = true;
        continue;
      }
      if (tok === "--input-type") {
        if (detailed[i]?.obfuscated) return false;
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(tokens[++i])) return false;
        continue;
      }
      if (tok.startsWith("--input-type=")) {
        if (!NODE_CHECK_SAFE_INPUT_TYPES.has(tok.slice("--input-type=".length))) return false;
        continue;
      }
      return false;
    }
    if (!sawCheck) return false;
    if (!afterDoubleDash && tok.startsWith("-")) return false;
    if (!isSafeRepoRelativePath(tok)) return false;
    sawPositional = true;
  }
  return sawCheck;
}
function isReadOnlyNpmTest(segment) {
  if (!/^npm[ \t]+(?:test|run[ \t]+test)(?=$|[ \t])/.test(segment)) return false;
  const tokens = tokenizeCommandWords(segment, { keepEmpty: true });
  if (tokens[0] !== "npm") return false;
  let startIdx = -1;
  if (tokens[1] === "test") startIdx = 2;
  else if (tokens[1] === "run" && tokens[2] === "test") startIdx = 3;
  if (startIdx === -1) return false;
  let afterDoubleDash = false;
  for (let i = startIdx; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!afterDoubleDash && tok === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash) {
      if (NPM_TEST_SAFE_BOOL_FLAGS.has(tok)) continue;
      if (tok === "--workspace" || tok === "-w") {
        const val = tokens[++i];
        if (!val || val.startsWith("-") || !isSafeRepoRelativePath(val)) return false;
        continue;
      }
      if (tok.startsWith("--workspace=")) {
        const val = tok.slice("--workspace=".length);
        if (!val || val.startsWith("-") || !isSafeRepoRelativePath(val)) return false;
        continue;
      }
      return false;
    }
    if (tok === "--watch=false") continue;
    if (tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (NPM_TEST_PASSTHROUGH_BOOL_FLAGS.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (flag === "--test-reporter") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!val || !SAFE_TEST_REPORTERS.has(val)) return false;
        continue;
      }
      if (NPM_TEST_PASSTHROUGH_VALUE_FLAGS.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (val === void 0 || val === "") return false;
        continue;
      }
      return false;
    }
    if (!isSafeRepoRelativePath(tok) || !isSafeTestTargetPath(tok)) return false;
  }
  return true;
}
function isSafeNestedTestCmd(rawCmd) {
  const cmd = trimPosix(rawCmd);
  if (!cmd) return false;
  const scan = scanShellStructure(cmd);
  if (scan.unterminated || scan.segments === null || scan.hasProcessSubstitution || scan.hasExpansion || scan.hasFileRedirect || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) {
    return false;
  }
  const segs = scan.segments.map((s) => trimPosix(s)).filter((s) => s !== "");
  if (segs.length === 0) return false;
  for (const seg of segs) {
    const detailed = tokenizeCommandWordsDetailed(seg, { keepEmpty: true });
    const words = detailed.map((d) => d.word);
    const u = unwrapCommandPrefix(words, detailed);
    if (u.opaque || u.verbObfuscated || u.changesCwd || u.mutating || !isTrustedVerbPath(u.rawVerb) || u.envAssignments.length > 0) return false;
    if (words.some((w) => w === "--test-reporter-destination" || w.startsWith("--test-reporter-destination="))) return false;
    if (!isReadOnlyNodeTest(seg) && !isReadOnlyNpmTest(seg)) return false;
  }
  return true;
}
function isSafeAdlcFlagValue(val, pathMode = null) {
  if (!val || /[\0\r\n]/.test(val)) return false;
  const trimmed2 = val.trim();
  if (!trimmed2 || trimmed2.startsWith("-")) return false;
  if (pathMode === "single") return isSafeRepoRelativePath(val);
  if (pathMode === "csv") return val.split(",").every((part) => isSafeRepoRelativePath(part));
  return true;
}
function validateAdlcSubcommand(segment, sub, { boolFlags, valueFlags, allowTestCmd = false, allowPositional = false }) {
  const detailed = tokenizeCommandWordsDetailed(segment, { keepEmpty: true });
  const tokens = detailed.map((d) => d.word);
  if (tokens[0] !== "adlc" || tokens[1] !== sub || detailed[0]?.obfuscated || detailed[1]?.obfuscated) return false;
  let afterDoubleDash = false;
  for (let i = 2; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (!afterDoubleDash && tok === "--") {
      if (!allowPositional) return false;
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && tok.startsWith("-")) {
      const eqIdx = tok.indexOf("=");
      const flag = eqIdx === -1 ? tok : tok.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : tok.slice(eqIdx + 1);
      if (inlineVal === null && detailed[i]?.obfuscated) return false;
      if (boolFlags.has(flag)) {
        if (inlineVal !== null) return false;
        continue;
      }
      if (valueFlags.has(flag)) {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        const pathMode = flag === "--tickets" ? "single" : flag === "--files" ? "csv" : null;
        if (!isSafeAdlcFlagValue(val, pathMode)) return false;
        continue;
      }
      if (allowTestCmd && flag === "--test-cmd") {
        const val = inlineVal !== null ? inlineVal : tokens[++i];
        if (!isSafeNestedTestCmd(val)) return false;
        continue;
      }
      return false;
    }
    if (!allowPositional) return false;
    if (!isSafeRepoRelativePath(tok)) return false;
  }
  return true;
}
function isReadOnlyAdlcHollowTest(segment) {
  if (!/^adlc[ \t]+hollow-test(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, "hollow-test", {
    boolFlags: HOLLOW_TEST_SAFE_BOOL_FLAGS,
    valueFlags: HOLLOW_TEST_SAFE_VALUE_FLAGS,
    allowTestCmd: true,
    allowPositional: true
  });
}
function isReadOnlyAdlcPreflight(segment) {
  if (!/^adlc[ \t]+preflight(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, "preflight", {
    boolFlags: PREFLIGHT_SAFE_BOOL_FLAGS,
    valueFlags: PREFLIGHT_SAFE_VALUE_FLAGS,
    allowTestCmd: true,
    allowPositional: false
  });
}
function isReadOnlyAdlcRailsGuard(segment) {
  if (!/^adlc[ \t]+rails-guard(?=$|[ \t])/.test(segment)) return false;
  return validateAdlcSubcommand(segment, "rails-guard", {
    boolFlags: RAILS_GUARD_SAFE_BOOL_FLAGS,
    valueFlags: RAILS_GUARD_SAFE_VALUE_FLAGS,
    allowTestCmd: false,
    allowPositional: false
  });
}
function printfHasVarAssign(args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") return false;
    if (!arg || arg === "(" || arg === ")") continue;
    if (!arg.startsWith("-") || arg === "-") return false;
    if (arg === "-v" || !arg.startsWith("--") && arg.includes("v")) return true;
  }
  return false;
}

// packages/core/lib/shell-filters.mjs
var CURL_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
  "--silent",
  "--show-error",
  "--fail",
  "--location",
  "--head",
  "--include",
  "--insecure",
  "--verbose",
  "--get",
  "--no-buffer",
  "--compressed",
  "--ipv4",
  "--ipv6"
]);
var CURL_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
  "--request",
  "--header",
  "--data",
  "--data-raw",
  "--data-urlencode",
  "--data-binary",
  "--user-agent",
  "--referer",
  "--user",
  "--max-time",
  "--connect-timeout"
]);
var CURL_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["s", "S", "f", "L", "I", "i", "k", "v", "G", "N", "0", "4", "6"]);
var CURL_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["X", "H", "d", "A", "e", "u", "m"]);
var WGET_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
  "--quiet",
  "--no-verbose",
  "--server-response",
  "--no-check-certificate",
  "--inet4-only",
  "--inet6-only"
]);
var WGET_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
  "--header",
  "--timeout",
  "--tries",
  "--user-agent",
  "--referer"
]);
var WGET_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["q", "S", "4", "6"]);
var WGET_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["T", "t", "U"]);
var SORT_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
  "--ignore-leading-blanks",
  "--dictionary-order",
  "--ignore-case",
  "--general-numeric-sort",
  "--human-numeric-sort",
  "--month-sort",
  "--numeric-sort",
  "--random-sort",
  "--reverse",
  "--version-sort",
  "--check",
  "--merge",
  "--unique",
  "--zero-terminated",
  "--stable"
]);
var SORT_SAFE_VALUE_LONG = /* @__PURE__ */ new Set([
  "--key",
  "--field-separator",
  "--buffer-size",
  "--parallel"
]);
var SORT_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set([
  "b",
  "d",
  "f",
  "g",
  "i",
  "M",
  "h",
  "n",
  "R",
  "r",
  "V",
  "c",
  "C",
  "m",
  "u",
  "z",
  "s"
]);
var SORT_SAFE_VALUE_SHORT = /* @__PURE__ */ new Set(["k", "t", "S"]);
var UNIQ_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
  "--count",
  "--repeated",
  "--all-repeated",
  "--ignore-case",
  "--unique",
  "--zero-terminated",
  "--help",
  "--version"
]);
var UNIQ_VALUE_FLAGS = /* @__PURE__ */ new Set(["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"]);
var XXD_VALUE_FLAGS = /* @__PURE__ */ new Set(["-c", "-cols", "-g", "-groupsize", "-l", "-len", "-o", "-s", "-seek", "-n", "-name", "-R"]);
var XXD_SINGLE_DASH_LONG = /* @__PURE__ */ new Set([
  "-autoskip",
  "-bits",
  "-capitalize",
  "-decimal",
  "-ebcdic",
  "-endian",
  "-help",
  "-include",
  "-plain",
  "-postscript",
  "-ps",
  "-upper",
  "-version"
]);
function analyzeCurlArgs(args) {
  if (isSafeVersionOrHelpOnly("curl", args)) return { mutating: false, opaque: false, targets: [] };
  let mutating = false;
  let opaque = false;
  let outputCount = 0;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt === "--output") {
        mutating = true;
        outputCount += 1;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        else opaque = true;
        continue;
      }
      if (inlineVal === null && CURL_SAFE_BOOL_LONG.has(opt)) continue;
      if (CURL_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === void 0) {
          mutating = true;
          opaque = true;
        }
        continue;
      }
      mutating = true;
      opaque = true;
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (CURL_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === "o") {
        mutating = true;
        outputCount += 1;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        else opaque = true;
        break;
      }
      if (CURL_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else {
            mutating = true;
            opaque = true;
          }
        }
        break;
      }
      mutating = true;
      opaque = true;
      break;
    }
  }
  if (outputCount > 1 || targets.some((t) => t.includes("#"))) opaque = true;
  return { mutating, opaque, targets };
}
function analyzeWgetArgs(args) {
  if (isSafeVersionOrHelpOnly("wget", args)) return { mutating: false, opaque: false, targets: [] };
  let opaque = false;
  let outputCount = 0;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!arg.startsWith("-")) continue;
    if (arg === "-nv") continue;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt === "--output-document") {
        outputCount += 1;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        else opaque = true;
        continue;
      }
      if (inlineVal === null && WGET_SAFE_BOOL_LONG.has(opt)) continue;
      if (WGET_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === void 0) opaque = true;
        continue;
      }
      opaque = true;
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (WGET_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === "O") {
        outputCount += 1;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        else opaque = true;
        break;
      }
      if (WGET_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else opaque = true;
        }
        break;
      }
      opaque = true;
      break;
    }
  }
  if (!opaque && outputCount === 1 && targets[0] === "-") {
    return { mutating: false, opaque: false, targets: [] };
  }
  if (outputCount !== 1) opaque = true;
  return { mutating: true, opaque, targets };
}
function analyzeSortArgs(args) {
  if (isSafeVersionOrHelpOnly("sort", args)) return { mutating: false, opaque: false, targets: [] };
  let mutating = false;
  let opaque = false;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") break;
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
      const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
      if (opt.length >= 3 && "--output".startsWith(opt)) {
        mutating = true;
        opaque = true;
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val) targets.push(val);
        continue;
      }
      if (inlineVal === null && SORT_SAFE_BOOL_LONG.has(opt)) continue;
      if (SORT_SAFE_VALUE_LONG.has(opt)) {
        const val = inlineVal !== null ? inlineVal : args[++i];
        if (val === void 0) {
          mutating = true;
          opaque = true;
        }
        continue;
      }
      mutating = true;
      opaque = true;
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j];
      if (SORT_SAFE_BOOL_SHORT.has(ch)) continue;
      if (ch === "o") {
        mutating = true;
        opaque = true;
        const attached = arg.slice(j + 1);
        if (attached) targets.push(attached);
        else if (args[i + 1]) targets.push(args[++i]);
        break;
      }
      if (SORT_SAFE_VALUE_SHORT.has(ch)) {
        if (j === arg.length - 1) {
          if (i + 1 < args.length) i += 1;
          else {
            mutating = true;
            opaque = true;
          }
        }
        break;
      }
      mutating = true;
      opaque = true;
      break;
    }
  }
  return { mutating, opaque, targets };
}
function analyzeUniqArgs(args) {
  const positionals = [];
  let afterDoubleDash = false;
  let opaque = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (UNIQ_VALUE_FLAGS.has(arg)) {
        i += 1;
        continue;
      }
      if (arg.startsWith("--")) {
        const eqIdx = arg.indexOf("=");
        const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
        if (UNIQ_VALUE_FLAGS.has(opt) && eqIdx !== -1) continue;
        if (eqIdx === -1 && UNIQ_SAFE_BOOL_LONG.has(opt)) continue;
        opaque = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (opaque || positionals.length >= 2) {
    return { mutating: true, opaque: true, targets: positionals.length >= 2 ? [positionals[1]] : [] };
  }
  return { mutating: false, opaque: false, targets: [] };
}
function analyzeXxdArgs(args) {
  const positionals = [];
  let hasRevert = false;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (arg === "-r" || arg === "-revert" || arg === "--revert") {
        hasRevert = true;
        continue;
      }
      if (XXD_VALUE_FLAGS.has(arg)) {
        i += 1;
        continue;
      }
      if (!arg.startsWith("--") && !XXD_SINGLE_DASH_LONG.has(arg) && /^-[a-z]*r/.test(arg)) {
        hasRevert = true;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (hasRevert || positionals.length >= 2) {
    return { mutating: true, opaque: true, targets: positionals.length >= 2 ? [positionals[1]] : [] };
  }
  return { mutating: false, opaque: false, targets: [] };
}
var FILE_SAFE_BOOL_LONG = /* @__PURE__ */ new Set([
  "--brief",
  "--mime",
  "--mime-type",
  "--mime-encoding",
  "--dereference",
  "--uncompress",
  "--keep-going",
  "--no-pad",
  "--help",
  "--version"
]);
var FILE_SAFE_BOOL_SHORT = /* @__PURE__ */ new Set(["b", "i", "L", "z", "k", "N", "h", "v"]);
function analyzeFileArgs(args) {
  if (isSafeVersionOrHelpOnly("file", args)) return { mutating: false, opaque: false };
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")" || arg === "-") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (afterDoubleDash || !arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      if (!FILE_SAFE_BOOL_LONG.has(arg)) return { mutating: true, opaque: true };
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      if (!FILE_SAFE_BOOL_SHORT.has(arg[j])) return { mutating: true, opaque: true };
    }
  }
  return { mutating: false, opaque: false };
}
var AWK_DANGEROUS_PROGRAM_RE = /[>|@]|::|inplace|\b(?:system|getline|ARGV|ARGC|ENVIRON|SYMTAB|FUNCTAB|PROCINFO|close|fflush|BEGIN|END|BEGINFILE|ENDFILE)\b/i;
function analyzeAwkSegment(args) {
  let inPlace = false;
  let mutating = false;
  const positionals = [];
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === "(" || tok === ")") continue;
    if (tok === "--") {
      for (let k = i + 1; k < args.length; k += 1) positionals.push(args[k]);
      break;
    }
    if (tok === "-i" || tok === "--include") {
      const val = args[++i];
      if (val === "inplace") inPlace = true;
      mutating = true;
      continue;
    }
    if (tok === "-iinplace" || tok === "--include=inplace") {
      inPlace = true;
      mutating = true;
      continue;
    }
    if (tok.startsWith("-i") || tok.startsWith("--include=") || tok === "--in-place" || tok.startsWith("--in-place=")) {
      mutating = true;
      continue;
    }
    if (tok === "-F" || tok === "--field-separator") {
      i += 1;
      continue;
    }
    if (tok.startsWith("-F") || tok.startsWith("--field-separator=")) continue;
    if (tok.startsWith("-")) {
      if (tok === "-f" || tok === "--file" || tok === "-E" || tok === "--exec" || tok === "-l" || tok === "--load") {
        mutating = true;
        i += 1;
      } else if (tok.startsWith("-f") || tok.startsWith("--file=") || tok.startsWith("-E") || tok.startsWith("--exec=") || tok.startsWith("-l") || tok.startsWith("--load=")) {
        mutating = true;
      } else if (tok === "-v" || tok === "--assign" || tok === "-e" || tok === "--source") {
        i += 1;
      }
      continue;
    }
    positionals.push(tok);
  }
  const program = positionals[0] ?? "";
  const files = positionals.slice(1);
  if (AWK_DANGEROUS_PROGRAM_RE.test(program) || args.some((a) => /inplace_suffix|inplace::/i.test(a))) {
    mutating = true;
  }
  return { mutating, opaque: true, inPlace, files };
}

// packages/core/lib/shell-targets.mjs
var COPY_MOVE_VERBS = /* @__PURE__ */ new Set(["cp", "mv", "install", "ln", "rsync"]);
var COPY_MOVE_SPECS = {
  cp: {
    longBool: /* @__PURE__ */ new Set(["--force", "--interactive", "--no-clobber", "--verbose", "--update"]),
    longValue: /* @__PURE__ */ new Set(),
    shortBool: "finpvu",
    shortValue: ""
  },
  mv: {
    longBool: /* @__PURE__ */ new Set(["--force", "--interactive", "--no-clobber", "--verbose", "--update"]),
    longValue: /* @__PURE__ */ new Set(),
    shortBool: "finvu",
    shortValue: ""
  },
  install: {
    longBool: /* @__PURE__ */ new Set(["--verbose", "--preserve-timestamps", "--compare"]),
    longValue: /* @__PURE__ */ new Set(["--mode"]),
    shortBool: "vpC",
    shortValue: "m"
  },
  ln: {
    longBool: /* @__PURE__ */ new Set(["--symbolic", "--force", "--interactive", "--no-dereference", "--verbose"]),
    longValue: /* @__PURE__ */ new Set(),
    shortBool: "sfinv",
    shortValue: ""
  },
  rsync: {
    longBool: /* @__PURE__ */ new Set(["--quiet", "--verbose", "--dry-run", "--checksum", "--times", "--update", "--compress"]),
    longValue: /* @__PURE__ */ new Set(),
    shortBool: "qvnctuz",
    shortValue: ""
  }
};
var CHMOD_CHOWN_SAFE_LONG = /* @__PURE__ */ new Set(["--silent", "--quiet", "--verbose", "--changes"]);
var CHMOD_CHOWN_SAFE_SHORT = "fvc";
var COPY_MOVE_MAX_DIR_LEN = 4096;
var COPY_MOVE_MAX_SYNTH_BYTES = 262144;
var IS_WIN322 = process.platform === "win32";
function normalizePosixPath(p) {
  const raw = String(p ?? "");
  const s = IS_WIN322 ? raw.replace(/\\/g, "/") : raw;
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}
function posixBasename(p) {
  const clean = normalizePosixPath(p);
  if (!clean) return "";
  const idx = clean.lastIndexOf("/");
  return idx === -1 ? clean : clean.slice(idx + 1);
}
function analyzeCopyMoveArgs(verb, args, { collectTargets = true } = {}) {
  const spec = COPY_MOVE_SPECS[verb];
  if (!spec) return { opaque: true, targets: [] };
  const targetDirs = [];
  const positionals = [];
  let afterDoubleDash = false;
  let opaque = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (positionals.length > 0) opaque = true;
      if (arg.startsWith("--")) {
        const eqIdx = arg.indexOf("=");
        const opt = eqIdx === -1 ? arg : arg.slice(0, eqIdx);
        const inlineVal = eqIdx === -1 ? null : arg.slice(eqIdx + 1);
        if (verb !== "rsync" && opt.length >= 3 && "--target-directory".startsWith(opt)) {
          opaque = true;
          const val = inlineVal !== null ? inlineVal : args[++i];
          if (val) targetDirs.push(val);
          continue;
        }
        if (inlineVal === null && spec.longBool.has(opt)) continue;
        if (spec.longValue.has(opt)) {
          const val = inlineVal !== null ? inlineVal : args[++i];
          if (!val) opaque = true;
          continue;
        }
        opaque = true;
        continue;
      }
      for (let j = 1; j < arg.length; j += 1) {
        const ch = arg[j];
        if (spec.shortBool.includes(ch)) continue;
        if (spec.shortValue.includes(ch)) {
          if (j === arg.length - 1) {
            if (i + 1 < args.length) i += 1;
            else opaque = true;
          }
          break;
        }
        if (verb !== "rsync" && ch === "t") {
          opaque = true;
          const attached = arg.slice(j + 1);
          const val = attached || args[++i];
          if (val) targetDirs.push(val);
          break;
        }
        opaque = true;
        break;
      }
      continue;
    }
    positionals.push(arg);
  }
  if (verb === "rsync") {
    if (positionals.length !== 2 || positionals.some((p) => p.endsWith("/") || p.includes(":"))) {
      opaque = true;
    }
  }
  let singleLnBase = "";
  if (targetDirs.length === 0 && verb === "ln" && positionals.length === 1) {
    singleLnBase = posixBasename(positionals[0]);
    if (!singleLnBase || singleLnBase === "." || singleLnBase === "..") opaque = true;
  }
  const uniqueDirs = targetDirs.length > 0 ? [...new Set(targetDirs)] : [];
  let activeCleanDir = null;
  let srcEnd = 0;
  let synthLimitExceeded = false;
  if (uniqueDirs.length === 1 && positionals.length > 0) {
    activeCleanDir = normalizePosixPath(uniqueDirs[0]);
    srcEnd = positionals.length;
  } else if (uniqueDirs.length === 0 && positionals.length >= 2) {
    activeCleanDir = normalizePosixPath(positionals[positionals.length - 1]);
    srcEnd = positionals.length - 1;
  }
  if (activeCleanDir !== null && (activeCleanDir.length > COPY_MOVE_MAX_DIR_LEN || activeCleanDir.length * srcEnd > COPY_MOVE_MAX_SYNTH_BYTES)) {
    opaque = true;
    synthLimitExceeded = true;
  }
  if (!collectTargets) return { opaque, targets: [] };
  const targets = /* @__PURE__ */ new Set();
  for (const dir of uniqueDirs) targets.add(dir);
  for (const pos of positionals) targets.add(pos);
  if (activeCleanDir !== null && !synthLimitExceeded) {
    const prefix = activeCleanDir === "" || activeCleanDir === "." ? "" : `${activeCleanDir}/`;
    const seenBases = /* @__PURE__ */ new Set();
    for (let k = 0; k < srcEnd; k += 1) {
      const base = posixBasename(positionals[k]);
      if (!base || base === "." || base === ".." || seenBases.has(base)) continue;
      seenBases.add(base);
      targets.add(prefix ? `${prefix}${base}` : base);
    }
  } else if (singleLnBase && singleLnBase !== "." && singleLnBase !== "..") {
    targets.add(singleLnBase);
  }
  return { opaque, targets: [...targets] };
}
function isOpaqueCopyMoveArgs(verb, args) {
  return analyzeCopyMoveArgs(verb, args, { collectTargets: false }).opaque;
}
function isOpaqueChmodChownArgs(args) {
  let afterDoubleDash = false;
  let sawPositional = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-") && arg.length > 1) {
      if (sawPositional) return true;
      if (arg.startsWith("--")) {
        if (!CHMOD_CHOWN_SAFE_LONG.has(arg)) return true;
        continue;
      }
      for (let j = 1; j < arg.length; j += 1) {
        if (!CHMOD_CHOWN_SAFE_SHORT.includes(arg[j])) return true;
      }
      continue;
    }
    sawPositional = true;
  }
  return false;
}
function extractFindDeleteTargets(args, out) {
  if (!args.includes("-delete")) return;
  let i = 0;
  while (i < args.length) {
    const tok = args[i];
    if (tok === "(" || tok === ")") {
      i += 1;
      continue;
    }
    if (tok === "-H" || tok === "-L" || tok === "-P" || /^-O[0-3]?$/.test(tok)) {
      i += 1;
      continue;
    }
    if (tok === "-D") {
      i += 2;
      continue;
    }
    break;
  }
  let found = 0;
  while (i < args.length) {
    const tok = args[i];
    if (!tok || tok === "(" || tok === ")" || tok === "!" || tok === "," || tok.startsWith("-")) break;
    out.add(tok);
    found += 1;
    i += 1;
  }
  if (found === 0) out.add(".");
}
function extractVerbTargetPaths(u, out, mutatingVerbs) {
  const { verb, args } = u;
  if (verb === "curl") {
    for (const target of analyzeCurlArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "wget") {
    for (const target of analyzeWgetArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "sort") {
    for (const target of analyzeSortArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "uniq") {
    for (const target of analyzeUniqArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "xxd") {
    for (const target of analyzeXxdArgs(args).targets) out.add(target);
    return;
  }
  if (verb === "find") {
    extractFindDeleteTargets(args, out);
    return;
  }
  if (verb === "dd") {
    for (const arg of args) {
      if (arg.startsWith("of=")) {
        const val = arg.slice(3);
        if (val) out.add(val);
      }
    }
    return;
  }
  if (verb === "npm") {
    for (const target of analyzeNpmArgs(args).targets) out.add(target);
    return;
  }
  if (COPY_MOVE_VERBS.has(verb)) {
    for (const target of analyzeCopyMoveArgs(verb, args).targets) out.add(target);
    return;
  }
  if (!mutatingVerbs.has(verb)) return;
  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || arg === "(" || arg === ")") continue;
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      for (const prefix of ["--output=", "--output-file=", "--target-directory="]) {
        if (arg.startsWith(prefix) && arg.length > prefix.length) {
          out.add(arg.slice(prefix.length));
        }
      }
      continue;
    }
    out.add(arg);
  }
}
var FIND_MUTATING_FLAGS = /* @__PURE__ */ new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf"
]);
var FIND_OPAQUE_FLAGS = /* @__PURE__ */ new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fls",
  "-fprint",
  "-fprint0",
  "-fprintf"
]);
var FIND_PATTERN_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "-name",
  "-iname",
  "-path",
  "-ipath",
  "-wholename",
  "-iwholename",
  "-regex",
  "-iregex",
  "-lname",
  "-ilname"
]);
var FIND_CWD_FLAGS = /* @__PURE__ */ new Set(["-execdir", "-okdir"]);
function isOpaqueFindArgs(args, rawSeg = "") {
  if (args.some((a) => FIND_OPAQUE_FLAGS.has(a))) return true;
  if (!args.includes("-delete")) return false;
  if (rawSeg) {
    if (/[<>]/.test(rawSeg)) return true;
    const findMatch = /(?:^|[ \t])find(?=$|[ \t])/.exec(rawSeg);
    const delMatch = /[ \t]-delete(?=$|[ \t])/.exec(rawSeg);
    if (!findMatch || !delMatch || delMatch.index < findMatch.index) return true;
  }
  return args.some((a) => a === "-L" || a === "-H" || a === "-follow" || a === "-files0-from" || a.startsWith("-files0-from=") || /[\n;|&]/.test(a));
}
function hasObfuscatedOption(u) {
  if (!u.argObfuscated || u.argObfuscated.length === 0) return false;
  for (let i = 0; i < u.args.length; i += 1) {
    const arg = u.args[i];
    if (arg === "--") break;
    if (u.verb === "find" && FIND_PATTERN_VALUE_FLAGS.has(arg)) {
      if (u.argObfuscated[i]) return true;
      i += 1;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1 && u.argObfuscated[i]) return true;
  }
  return false;
}
var SINGLE_LITERAL_INTERPRETER_WRITES = [
  /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+"require\('(?:node:)?fs'\)\.(?:writeFileSync|appendFileSync)\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\);?"[ \t]*$/,
  /^[ \t]*node[ \t]+(?:-[ep]|--eval|--print)[ \t]+'require\("(?:node:)?fs"\)\.(?:writeFileSync|appendFileSync)\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`\0\r\n]*"\);?'[ \t]*$/,
  /^[ \t]*python3?[ \t]+-c[ \t]+"open\('([A-Za-z0-9_./-]+)',[ \t]*'[wa]'\)\.write\('[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
  /^[ \t]*python3?[ \t]+-c[ \t]+'open\("([A-Za-z0-9_./-]+)",[ \t]*"[wa]"\)\.write\("[^'"\\$`\0\r\n]*"\)'[ \t]*$/,
  /^[ \t]*ruby[ \t]+-e[ \t]+"File\.write\('([A-Za-z0-9_./-]+)',[ \t]*'[^'"\\$`\0\r\n]*'\)"[ \t]*$/,
  /^[ \t]*ruby[ \t]+-e[ \t]+'File\.write\("([A-Za-z0-9_./-]+)",[ \t]*"[^'"\\$`#\0\r\n]*"\)'[ \t]*$/
];
function singleLiteralInterpreterWriteTarget(text) {
  for (const re of SINGLE_LITERAL_INTERPRETER_WRITES) {
    const m = re.exec(text);
    if (m) return m[1];
  }
  return null;
}
var NPM_OPAQUE_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "i",
  "ci",
  "update",
  "up",
  "upgrade",
  "uninstall",
  "un",
  "remove",
  "rm",
  "r",
  "add",
  "rebuild",
  "rb",
  "link",
  "ln",
  "unlink",
  "it",
  "install-test"
]);
var NPM_PURE_REGISTRY_SPEC_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*(?:@[A-Za-z0-9._^~>=<*-]+)?$/;
var NPM_TARBALL_EXT_RE = /\.(?:tgz|tar\.gz|tar)$/i;
var NPM_INSTALL_TARGET_PATHS = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "node_modules"];
function analyzeNpmArgs(args, isCompoundOrRedirected = false) {
  const clean = args.filter((a) => a && a !== "(" && a !== ")");
  const sub = clean[0] ?? "";
  if (NPM_OPAQUE_SUBCOMMANDS.has(sub) || sub.startsWith("-") && !isSafeVersionOrHelpOnly("npm", clean)) {
    return { mutating: true, opaque: true, targets: NPM_INSTALL_TARGET_PATHS };
  }
  if (sub !== "install") {
    return { mutating: false, opaque: false, targets: [] };
  }
  const rest = clean.slice(1);
  const isSinglePureRegistryPkg = !isCompoundOrRedirected && rest.length === 1 && !rest[0].startsWith("-") && !rest[0].includes("..") && !rest[0].includes(":") && !NPM_TARBALL_EXT_RE.test(rest[0]) && NPM_PURE_REGISTRY_SPEC_RE.test(rest[0]);
  return {
    mutating: true,
    opaque: !isSinglePureRegistryPkg,
    targets: NPM_INSTALL_TARGET_PATHS
  };
}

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
var BARE_KV_KEYS = /* @__PURE__ */ new Set([
  "--chdir",
  "--work-tree",
  "--git-dir",
  "--directory",
  "--chroot",
  "GIT_WORK_TREE",
  "GIT_DIR",
  "CDPATH",
  "-C",
  "-D",
  "-R",
  "--output",
  "--output-file",
  "--test-reporter-destination",
  "--reporter-destination",
  "--out-file"
]);
function isBareKvKey(key) {
  return BARE_KV_KEYS.has(key) || key.length >= 3 && "--chdir".startsWith(key) || key.length >= 5 && "--chroot".startsWith(key);
}
function createBoundedPathSink(out, maxBytes) {
  let emittedBytes = 0;
  return {
    add(value) {
      if (!value || out.has(value) || emittedBytes + value.length > maxBytes) return false;
      out.add(value);
      emittedBytes += value.length;
      return true;
    },
    has(value) {
      return out.has(value);
    },
    get remaining() {
      return Math.max(0, maxBytes - emittedBytes);
    }
  };
}
function collectTokenAndQuotedPaths(stripped, out, { maxBytes } = {}) {
  const budget = maxBytes ?? stripped.length * 2 + 256;
  let emittedBytes = 0;
  const addBounded2 = (val) => {
    if (!val || out.has(val) || emittedBytes + val.length > budget) return;
    out.add(val);
    emittedBytes += val.length;
  };
  const quotedPathPattern = /["'`]([^"'`\n/\\]*[/\\][^"'`\n]*)["'`]/g;
  let quoted;
  while ((quoted = quotedPathPattern.exec(stripped)) !== null) {
    if (looksPathLike(quoted[1])) addBounded2(quoted[1]);
  }
  const seenTokens = /* @__PURE__ */ new Set();
  for (const token of tokenizeShellWords(stripped, { keepEmpty: false })) {
    if (seenTokens.has(token)) continue;
    seenTokens.add(token);
    const path = keyValuePath(token);
    if (path) {
      addBounded2(path);
      continue;
    }
    const eq = token.indexOf("=");
    if (eq > 0 && eq + 1 < token.length) {
      const key = token.slice(0, eq);
      if (isBareKvKey(key)) {
        const rhs = token.slice(eq + 1).replace(/^["']|["']$/g, "");
        if (key === "CDPATH") {
          for (const entry of rhs.split(":")) {
            if (looksPathLike(entry) || looksBarePathLike(entry)) addBounded2(entry);
          }
        } else if (looksPathLike(rhs) || looksBarePathLike(rhs)) {
          addBounded2(rhs);
        }
      }
      continue;
    }
    if (looksPathLike(token) || looksBarePathLike(token)) addBounded2(token);
  }
}

// packages/core/lib/shell.mjs
function shellTokens(text) {
  return tokenizeShellWords(scanShellStructure(text).stripped, { keepEmpty: false });
}
function hasUnquotedFileRedirect(text) {
  return scanShellStructure(text).hasFileRedirect;
}
var MUTATING_VERBS = /* @__PURE__ */ new Set([
  "tee",
  "touch",
  "rm",
  "mv",
  "cp",
  "install",
  "dd",
  "truncate",
  "rsync",
  "chmod",
  "chown",
  "ln",
  "mkdir",
  "mktemp",
  "shred",
  "patch",
  "tar",
  "unzip",
  "rmdir",
  "unlink",
  "sudoedit"
]);
var GIT_MUTATING_SUBCOMMANDS = /* @__PURE__ */ new Set([
  "apply",
  "am",
  "checkout",
  "checkout-index",
  "restore",
  "reset",
  "clean",
  "merge",
  "rebase",
  "cherry-pick",
  "stash",
  "commit",
  "rm",
  "mv",
  "switch",
  "pull",
  "archive",
  "bundle",
  "config",
  "worktree",
  "submodule"
]);
var SIMPLE_READ_ONLY_VERBS = /* @__PURE__ */ new Set(["pwd", "ls", "rg", "grep", "cat", "head", "tail", "wc", "nl"]);
var AWK_VERBS = /* @__PURE__ */ new Set(["awk", "gawk", "mawk", "nawk"]);
var KNOWN_TRANSPARENT_VERBS = /* @__PURE__ */ new Set([
  "sed",
  "curl",
  "wget",
  "sort",
  "uniq",
  "xxd",
  "file",
  "find",
  "cd",
  "pushd",
  "popd",
  ""
]);
var WRITE_OPTION_WORD_RE = /^--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob|hostname-bin)(?:=(.+)|$)/;
function unwrapDetailed(seg, carry = null) {
  const detailed = tokenizeCommandWordsDetailed(seg, { keepEmpty: true });
  const words = detailed.map((d) => d.word);
  return { words, detailed, unwrap: unwrapCommandPrefix(words, detailed, createKeywordState(carry)) };
}
function segmentEntries(scan) {
  const segs = scan.segments ?? [scan.stripped];
  const out = [];
  const seen = segs.length > 8 ? /* @__PURE__ */ new Map() : null;
  let carry = createKeywordState();
  for (let segIdx = 0; segIdx < segs.length; segIdx += 1) {
    if (scan.caseBreakBeforeSeg?.has(segIdx)) carry = { ...carry, inCaseBody: false };
    const seg = trimPosix(segs[segIdx]);
    if (!seg) continue;
    const key = `${keywordStateKey(carry)}:${seg}`;
    if (seen?.has(key)) {
      const prev = seen.get(key);
      if (prev) {
        carry = prev.unwrap.kwCarry;
        if (out.length === 1) out.push(prev);
      }
      continue;
    }
    const parsed = unwrapDetailed(seg, carry);
    carry = parsed.unwrap.kwCarry;
    const entry = parsed.words.length > 0 ? { seg, ...parsed } : null;
    if (seen) seen.set(key, entry);
    if (entry) out.push(entry);
  }
  return out;
}
function hasFlagOrPrefix(args, flag) {
  return args.some((a) => a === flag || a.startsWith(`${flag}=`));
}
function segmentHasMutation(u) {
  if (u.mutating || MUTATING_VERBS.has(u.verb)) return true;
  if (u.verb === "printf" && printfHasVarAssign(u.args)) return true;
  if (u.verb === "sed" && analyzeSedSegment(u.args).mutating) return true;
  if (u.verb === "perl" && (u.args.some((a) => /^-[a-zA-Z]*i/.test(a)) || hasFlagOrPrefix(u.args, "--in-place"))) return true;
  if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).mutating) return true;
  if (u.verb === "curl" && analyzeCurlArgs(u.args).mutating) return true;
  if (u.verb === "wget" && analyzeWgetArgs(u.args).mutating) return true;
  if (u.verb === "sort" && analyzeSortArgs(u.args).mutating) return true;
  if (u.verb === "uniq" && analyzeUniqArgs(u.args).mutating) return true;
  if (u.verb === "xxd" && analyzeXxdArgs(u.args).mutating) return true;
  if (u.verb === "file" && analyzeFileArgs(u.args).mutating) return true;
  if (u.verb === "find" && u.args.some((a) => FIND_MUTATING_FLAGS.has(a))) return true;
  if (u.verb === "git" && GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args))) return true;
  if (u.verb === "npm" && analyzeNpmArgs(u.args).mutating) return true;
  return false;
}
function isReadOnlySegment(segment, parsed = null) {
  if (NON_POSIX_WHITESPACE_RE.test(segment) || segment.includes("\0")) return false;
  if (/(?:^|[;&|() \t])(?:GIT_EXTERNAL_DIFF|NODE_OPTIONS|BASH_ENV|ENV)=/.test(segment)) return false;
  const { words, detailed, unwrap: u } = parsed ?? unwrapDetailed(segment);
  if (words.length === 0 || u.opaque || u.verbObfuscated || !isTrustedVerbPath(u.rawVerb)) return false;
  if (u.envAssignments.some((name) => isDangerousEnvVar(name) || isCwdEnvVar(name))) return false;
  if (words[0] === "git" && (gitHasDangerousGlobalFlag(u.args) || words.some((w) => w === "--ext-diff" || w === "--textconv"))) return false;
  if (words[0] === "adlc" && hasFlagOrPrefix(words, "--record")) return false;
  if (u.verb === "rg" && (hasFlagOrPrefix(u.args, "--pre") || hasFlagOrPrefix(u.args, "--pre-glob") || hasFlagOrPrefix(u.args, "--hostname-bin"))) return false;
  if (isReadOnlyGitBranch(segment) || isReadOnlyNodeTest(segment) || isReadOnlyNodeCheck(segment) || isReadOnlyNpmTest(segment) || isReadOnlyAdlcHollowTest(segment) || isReadOnlyAdlcPreflight(segment) || isReadOnlyAdlcRailsGuard(segment)) {
    return true;
  }
  if (detailed[0]?.obfuscated) return false;
  if (SIMPLE_READ_ONLY_VERBS.has(words[0])) return true;
  if (words[0] === "git" && !detailed[1]?.obfuscated && GIT_READONLY_SUBCOMMANDS.has(words[1])) return true;
  if (words[0] === "sed" && words[1] === "-n" && !detailed[1]?.obfuscated) return true;
  if (words[0] === "adlc" && !detailed[1]?.obfuscated) {
    if (words[1] === "flail-detector") return true;
    if (words[1] === "run" && !detailed[2]?.obfuscated && (words[2] === "p3" || words[2] === "p4")) return true;
  }
  return false;
}
function hasMutationFromScan(scan, entries) {
  if (scan.hasFileRedirect) return true;
  for (const { unwrap: u } of entries) {
    if (segmentHasMutation(u) || hasInterpreterArgMutation(u)) return true;
  }
  return false;
}
function shellHasMutation(text) {
  const scan = scanShellStructure(text);
  return hasMutationFromScan(scan, segmentEntries(scan));
}
function hasOpaqueMutationFromScan(scan, entries) {
  const cmd = scan.stripped;
  if (scan.hasProcessSubstitution || scan.unterminated || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) return true;
  const hasSingleLiteralWrite = singleLiteralInterpreterWriteTarget(cmd) !== null;
  if (/(?:^|[;&|()\n][ \t]*)(?:eval|exec|source|\.)[ \t]+\S+/.test(cmd)) return true;
  const isCompoundOrRedirected = scan.hasFileRedirect || entries.length > 1;
  for (const entry of entries) {
    const { seg, words, unwrap: u } = entry;
    if (u.opaque || u.verbObfuscated) return true;
    const allowLocalExpanding = u.verb === "" && !u.usedEnvWrapper && scan.hasExpansion;
    if (u.envAssignments.some((name) => isDangerousEnvVar(name) && !(allowLocalExpanding && isBenignLocalAssignVar(name)))) return true;
    if (segmentHasOpaqueInterpreterFlag(words, hasSingleLiteralWrite)) return true;
    const isMut = segmentHasMutation(u) || hasInterpreterArgMutation(u);
    if (isMut && (scan.hadLineContinuation || hasObfuscatedOption(u))) return true;
    if (u.rawVerb && !isTrustedVerbPath(u.rawVerb) && (isCompoundOrRedirected || isMut)) return true;
    if (u.verb === "git" && (gitHasDangerousGlobalFlag(u.args) || GIT_MUTATING_SUBCOMMANDS.has(gitSubcommand(u.args)))) return true;
    if (u.verb === "patch" || u.verb === "tar" || u.verb === "unzip" || u.verb === "xargs" || u.verb === "mktemp" || u.verb === "[[") return true;
    if ((u.verb === "test" || u.verb === "[") && isOpaqueTestArgs(u.args)) return true;
    if (u.verb === "printf" && printfHasVarAssign(u.args)) return true;
    if (u.verb === "ln" && isCompoundOrRedirected) return true;
    if (COPY_MOVE_VERBS.has(u.verb) && isOpaqueCopyMoveArgs(u.verb, u.args)) return true;
    if ((u.verb === "chmod" || u.verb === "chown") && isOpaqueChmodChownArgs(u.args)) return true;
    if (u.verb === "sed" && analyzeSedSegment(u.args).opaque) return true;
    if (u.verb === "curl" && analyzeCurlArgs(u.args).opaque) return true;
    if (u.verb === "wget" && analyzeWgetArgs(u.args).opaque) return true;
    if (u.verb === "sort" && analyzeSortArgs(u.args).opaque) return true;
    if (u.verb === "uniq" && analyzeUniqArgs(u.args).opaque) return true;
    if (u.verb === "xxd" && analyzeXxdArgs(u.args).opaque) return true;
    if (u.verb === "file" && analyzeFileArgs(u.args).opaque) return true;
    if (u.verb === "find" && isOpaqueFindArgs(u.args, seg)) return true;
    if (AWK_VERBS.has(u.verb) && analyzeAwkSegment(u.args).opaque) return true;
    if (u.verb === "rg" && (hasFlagOrPrefix(u.args, "--pre") || hasFlagOrPrefix(u.args, "--pre-glob") || hasFlagOrPrefix(u.args, "--hostname-bin"))) return true;
    if (u.verb === "adlc" && u.args[0] === "hollow-test" && !isReadOnlyAdlcHollowTest(seg)) return true;
    if (u.verb === "adlc" && u.args[0] === "preflight" && !isReadOnlyAdlcPreflight(seg)) return true;
    if (u.verb === "adlc" && u.args[0] === "rails-guard" && !isReadOnlyAdlcRailsGuard(seg)) return true;
    if (u.verb === "npm") {
      if (analyzeNpmArgs(u.args, isCompoundOrRedirected).opaque) return true;
      if (isMut && !isCompoundOrRedirected) continue;
    }
    const vOpts = { hasInputRedirect: scan.hasInputRedirect, hasPipe: scan.hasPipe, hasEnvAssignments: u.envAssignments.length > 0, hasObfuscatedArgs: u.argObfuscated.some(Boolean) };
    if (SHELL_BIN_VERBS.has(u.verb) && !isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) return true;
    if ((u.verb === "eval" || u.verb === "exec" || u.verb === "source" || u.verb === ".") && u.args.length > 0) return true;
    if (u.verb === "node") {
      if (isReadOnlyNodeTest(seg) && !(isCompoundOrRedirected && hasFlagOrPrefix(u.args, "--test-reporter-destination"))) continue;
      if (isReadOnlyNodeCheck(seg) || isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) continue;
      if (hasSingleLiteralWrite && entries.length === 1) continue;
      return true;
    }
    if (INTERPRETER_VERBS.has(u.verb)) {
      if (isSafeVersionOrHelpOnly(u.verb, u.args, vOpts)) continue;
      if (hasSingleLiteralWrite && entries.length === 1 && (u.verb === "python" || u.verb === "python3" || u.verb === "ruby")) continue;
      return true;
    }
    if (isCompoundOrRedirected || isMut) {
      const knownTransparent = (u.verb === "git" ? isReadOnlyGitSegment(seg, u) : isReadOnlySegment(seg, entry)) || SAFE_STDOUT_VERBS.has(u.verb) || MUTATING_VERBS.has(u.verb) || KNOWN_TRANSPARENT_VERBS.has(u.verb) || AWK_VERBS.has(u.verb);
      if (!knownTransparent) return true;
    }
  }
  return false;
}
function shellHasOpaqueMutation(text) {
  const scan = scanShellStructure(text);
  return hasOpaqueMutationFromScan(scan, segmentEntries(scan));
}
function hasWriteOptionFromScan(scan) {
  const s = scan.stripped;
  if (!s.includes("-")) return false;
  if (/(?:^|[\s"'])--(?:output|output-file|test-reporter-destination|reporter-destination|out-file|save|write|in-place|pre|pre-glob|hostname-bin)['"]?(?:=|\s+)\S+/.test(s)) {
    return true;
  }
  const words = tokenizeShellWords(s, { keepEmpty: false });
  for (let i = 0; i < words.length; i += 1) {
    const m = WRITE_OPTION_WORD_RE.exec(words[i]);
    if (!m) continue;
    if (m[1] !== void 0 && m[1].length > 0 || m[1] === void 0 && words[i + 1]?.length > 0) return true;
  }
  return false;
}
function shellHasWriteOption(text) {
  return hasWriteOptionFromScan(scanShellStructure(text));
}
function changesCwdFromScan(scan, entries) {
  const s = scan.stripped;
  if (/(^|[ \t\n;&|()])(?:cd|pushd|popd)\b/.test(s)) return true;
  for (const { unwrap: u } of entries) {
    if (u.changesCwd || u.verb === "cd" || u.verb === "pushd" || u.verb === "popd") return true;
    if (u.envAssignments.some(isCwdEnvVar)) return true;
    if (u.verb === "find" && u.args.some((a) => FIND_CWD_FLAGS.has(a))) return true;
    if (u.verb === "git" && gitHasCwdFlag(u.args)) return true;
  }
  return false;
}
function shellChangesCwd(text) {
  const scan = scanShellStructure(text);
  return changesCwdFromScan(scan, segmentEntries(scan));
}
function isPositivelyReadOnlyFromScan(normalized, scan, entries, prechecked = null) {
  if (normalized === "") return true;
  if (scan.unterminated || scan.segments === null || scan.hasProcessSubstitution || scan.hasExpansion || scan.hasFileRedirect || scan.hasOpaqueSyntax || scan.hasNonPosixWhitespace) {
    return false;
  }
  const mutating = prechecked ? prechecked.mutating : hasMutationFromScan(scan, entries);
  const opaque = prechecked ? prechecked.opaque : hasOpaqueMutationFromScan(scan, entries);
  const changesCwd = prechecked ? prechecked.changesCwd : changesCwdFromScan(scan, entries);
  if (mutating || opaque || changesCwd) return false;
  return entries.every((entry) => isReadOnlySegment(entry.seg, entry));
}
function shellIsPositivelyReadOnly(text) {
  const normalized = trimPosix(text);
  if (normalized === "") return true;
  const scan = scanShellStructure(normalized);
  return isPositivelyReadOnlyFromScan(normalized, scan, segmentEntries(scan));
}
function shellHasExpansion(text) {
  return scanShellStructure(text).hasExpansion;
}
function extractGitCwdTargets(args, out) {
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (!tok || tok === "--") break;
    if (tok === "-C" || tok === "--work-tree" || tok === "--git-dir") {
      if (args[i + 1]) out.add(args[i + 1]);
      i += 1;
      continue;
    }
    if (tok === "-c" || tok === "--namespace" || tok === "--super-prefix" || tok === "--config-env") {
      i += 1;
      continue;
    }
    if (tok.startsWith("-C") && tok.length > 2) {
      out.add(tok.slice(2));
      continue;
    }
    if (tok.startsWith("--work-tree=") && tok.length > 12) {
      out.add(tok.slice(12));
      continue;
    }
    if (tok.startsWith("--git-dir=") && tok.length > 10) {
      out.add(tok.slice(10));
      continue;
    }
    if (!tok.startsWith("-")) break;
  }
}
function collectShellPathsFromScan(scan, entries, out, rawLen) {
  const s = scan.stripped;
  const sink = createBoundedPathSink(out, rawLen * 2 + 256);
  const interpTarget = singleLiteralInterpreterWriteTarget(s);
  if (interpTarget) sink.add(interpTarget);
  for (const target of extractRedirectTargets(s, { alreadyStripped: true })) sink.add(target);
  for (const { unwrap: u } of entries) {
    if (u.wrapperWriteTargets?.length) {
      for (const target of u.wrapperWriteTargets) sink.add(target);
    }
    if (u.wrapperCwdTargets?.length) {
      for (const target of u.wrapperCwdTargets) sink.add(target);
    }
    if (u.verb === "git") extractGitCwdTargets(u.args, sink);
    if (u.verb === "cd" || u.verb === "pushd") {
      let afterDd = false;
      for (const arg of u.args) {
        if (!arg || arg === "(" || arg === ")") continue;
        if (!afterDd && arg === "--") {
          afterDd = true;
          continue;
        }
        if (!afterDd && /^-[LPe@]+$/.test(arg)) continue;
        if (!afterDd && arg.startsWith("-")) {
          if (arg === "-") break;
          continue;
        }
        sink.add(arg);
        break;
      }
    }
    if (u.verb === "sed") {
      const sedInfo = analyzeSedSegment(u.args);
      for (const target of sedInfo.writeTargets) {
        if (target) sink.add(target);
      }
      if (sedInfo.inPlace) {
        for (const file of sedInfo.files) {
          if (file) sink.add(file);
        }
      }
    }
    if (AWK_VERBS.has(u.verb)) {
      const awkInfo = analyzeAwkSegment(u.args);
      if (awkInfo.inPlace) {
        for (const file of awkInfo.files) {
          if (file) sink.add(file);
        }
      }
    }
    extractVerbTargetPaths(u, sink, MUTATING_VERBS);
  }
  collectTokenAndQuotedPaths(s, sink, { maxBytes: sink.remaining });
}
function collectShellPaths(text, out) {
  const command = String(text ?? "");
  const scan = scanShellStructure(command);
  collectShellPathsFromScan(scan, segmentEntries(scan), out, command.length);
}
function classifyShellCommand(text) {
  const command = String(text ?? "");
  const normalized = trimPosix(command);
  const scan = scanShellStructure(command);
  const entries = segmentEntries(scan);
  const mutating = hasMutationFromScan(scan, entries);
  const opaque = hasOpaqueMutationFromScan(scan, entries);
  const changesCwd = changesCwdFromScan(scan, entries);
  const expands = scan.hasExpansion;
  const writeOption = hasWriteOptionFromScan(scan);
  const readOnly = !mutating && !opaque && !expands && !changesCwd && !writeOption && !scan.hasProcessSubstitution && !scan.unterminated && !scan.hasOpaqueSyntax && !scan.hasNonPosixWhitespace && isPositivelyReadOnlyFromScan(normalized, scan, entries, { mutating, opaque, changesCwd });
  const paths = /* @__PURE__ */ new Set();
  if (!readOnly) collectShellPathsFromScan(scan, entries, paths, command.length);
  return { readOnly, mutating, opaque, changesCwd, expands, writeOption, paths: [...paths] };
}

// plugins/adlc-codex/hooks/src/adlc-handoff-gate.mjs
import { existsSync as existsSync5, readFileSync as readFileSync3, realpathSync as realpathSync6, opendirSync as opendirSync2, lstatSync as lstatSync6, openSync as openSync4, fstatSync as fstatSync4, closeSync as closeSync4, constants } from "node:fs";
import { isAbsolute as isAbsolute6, relative as relative4, resolve as resolve3, join as join8, basename as basename2, extname, dirname as dirname7 } from "node:path";
import { pathToFileURL as pathToFileURL3, fileURLToPath as fileURLToPath3 } from "node:url";
import { spawnSync as spawnSync2 } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";

// plugins/adlc-codex/hooks/handoff-resolve.mjs
import { createRequire } from "node:module";
import { existsSync as existsSync3 } from "node:fs";
import { delimiter, dirname as dirname4, join as join5 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
var SPEC = "@adlc/context-handoff";
function nonEmptyString(v) {
  if (typeof v !== "string") return false;
  return v !== "";
}
function* walkUp(start) {
  let cur = start;
  const seen = /* @__PURE__ */ new Set();
  while (!seen.has(cur)) {
    seen.add(cur);
    yield cur;
    const parent = dirname4(cur);
    if (parent === cur) return;
    cur = parent;
  }
}
function importMetaResolveHonoursParent() {
  if (typeof import.meta.resolve !== "function") return false;
  try {
    const parent = new URL("./__adlc_resolve_probe__/package.json", import.meta.url).href;
    return import.meta.resolve("./probe.mjs", parent) === new URL("./probe.mjs", parent).href;
  } catch {
    return false;
  }
}
function globalModuleDirs({ env = process.env, execPath = process.execPath } = {}) {
  const dirs = [];
  const add = (dir) => {
    if (nonEmptyString(dir) && !dirs.includes(dir)) dirs.push(dir);
  };
  const nodePath = env?.NODE_PATH;
  if (nonEmptyString(nodePath)) {
    for (const part of nodePath.split(delimiter)) add(part);
  }
  if (nonEmptyString(execPath)) {
    const binDir = dirname4(execPath);
    add(join5(binDir, "node_modules"));
    add(join5(dirname4(binDir), "lib", "node_modules"));
  }
  return dirs;
}
var GLOBAL_PACKAGE_LAYOUTS = [
  ["@adlc", "context-handoff"],
  ["@adlc", "cli", "node_modules", "@adlc", "context-handoff"]
];
function resolveFromGlobalInstall(opts) {
  for (const dir of globalModuleDirs(opts)) {
    for (const segments of GLOBAL_PACKAGE_LAYOUTS) {
      const pkgDir = join5(dir, ...segments);
      const manifest = join5(pkgDir, "package.json");
      if (!existsSync3(manifest)) continue;
      try {
        return createRequire(manifest).resolve(SPEC);
      } catch {
      }
      const entry = join5(pkgDir, "lib", "index.mjs");
      if (existsSync3(entry)) return entry;
    }
  }
  return null;
}
function resolveContextHandoffEntry({
  projectRoot = null,
  pluginHooksDir = dirname4(fileURLToPath(import.meta.url)),
  env = process.env,
  execPath = process.execPath
} = {}) {
  const anchors = [];
  if (nonEmptyString(projectRoot)) {
    anchors.push(join5(projectRoot, "package.json"));
  }
  for (const dir of walkUp(pluginHooksDir)) {
    anchors.push(join5(dir, "package.json"));
  }
  if (nonEmptyString(projectRoot) && importMetaResolveHonoursParent()) {
    try {
      const url = import.meta.resolve(SPEC, pathToFileURL(join5(projectRoot, "package.json")).href);
      if (typeof url === "string" && url.startsWith("file:")) {
        return fileURLToPath(url);
      }
    } catch {
    }
  }
  const seen = /* @__PURE__ */ new Set();
  for (const anchor of anchors) {
    if (seen.has(anchor)) continue;
    seen.add(anchor);
    if (!existsSync3(anchor)) continue;
    try {
      const req = createRequire(anchor);
      return req.resolve(SPEC);
    } catch {
    }
  }
  const starts = [];
  if (nonEmptyString(projectRoot)) starts.push(projectRoot);
  starts.push(pluginHooksDir);
  for (const start of starts) {
    for (const dir of walkUp(start)) {
      const entry = join5(dir, "node_modules", "@adlc", "context-handoff", "lib", "index.mjs");
      if (existsSync3(entry)) return entry;
    }
  }
  return resolveFromGlobalInstall({ env, execPath });
}
async function loadContextHandoff(opts = {}) {
  const entry = resolveContextHandoffEntry(opts);
  if (!entry) return null;
  try {
    return await import(pathToFileURL(entry).href);
  } catch {
    return null;
  }
}

// plugins/adlc-codex/hooks/src/adlc-build-gate.mjs
import { existsSync as existsSync4, readFileSync as readFileSync2, openSync as openSync3, fstatSync as fstatSync3, readSync as readSync3, closeSync as closeSync3, realpathSync as realpathSync4 } from "node:fs";
import { spawnSync } from "node:child_process";
import { isAbsolute as isAbsolute4, join as join6, dirname as dirname5, relative as relative3, resolve as resolve2 } from "node:path";
import { fileURLToPath as fileURLToPath2, pathToFileURL as pathToFileURL2 } from "node:url";
function fail2(message) {
  console.error(`adlc-build-gate: ${message}`);
  process.exit(2);
}
async function stdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}
function resolveActiveTicketId2(root = process.cwd(), env = process.env) {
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
var BYPASS_RECORD_TIMEOUT_MS = 5e3;
function recordBuildGateBypass(ticketId, signals, depth, sessionBytes, { cwd } = {}) {
  if (repoManifestChainIsSigned(cwd ?? process.cwd())) return false;
  const adlcBinPath = resolveTrustedBinary("adlc", process.env.PATH);
  if (!adlcBinPath) return false;
  let resolvedBinPath = adlcBinPath;
  try {
    resolvedBinPath = realpathSync4(adlcBinPath);
  } catch {
  }
  const env = {};
  for (const name of RECOVERY_AUDIT_ENV_ALLOWLIST) {
    if (process.env[name] !== void 0) env[name] = process.env[name];
  }
  const args = [
    resolvedBinPath,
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
    env,
    timeout: BYPASS_RECORD_TIMEOUT_MS,
    killSignal: "SIGKILL",
    ...cwd ? { cwd } : {}
  });
  return !!result && result.status === 0;
}
function decide({ ticket, transcriptPath, bypassRequested }) {
  const { tier, signals } = computeRiskTier(ticket);
  if (tier !== "high") return { decision: "allow", reason: `ticket risk tier is '${tier}'` };
  if (!transcriptPath || !existsSync4(transcriptPath)) {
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
function collectPatchHeaderPaths(text, baseDir, out) {
  for (const line of String(text).split(/\r?\n/)) {
    for (const prefix of ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "]) {
      if (line.startsWith(prefix)) {
        const p = line.slice(prefix.length).trim();
        if (p) out.push(resolve2(baseDir, p));
      }
    }
  }
}
function collectDynamicTargets(value, baseDir, rootPayload = value, out = [], seen = /* @__PURE__ */ new Set()) {
  if (!value) return out;
  if (typeof value === "string") {
    collectPatchHeaderPaths(value, baseDir, out);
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
      collectPatchHeaderPaths(child, baseDir, out);
    } else if (child && typeof child === "object") {
      collectDynamicTargets(child, baseDir, rootPayload, out, seen);
    }
  }
  return out;
}
function hasLocalDefaultTicketStore(dir) {
  return existsSync4(join6(dir, ".adlc", "tickets", ".store.json")) || existsSync4(join6(dir, ".adlc", "tickets.json"));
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
  const lexRel = relative3("/anchor", resolve2("/anchor", trimmed2));
  const escapesLexically = lexRel === ".." || lexRel.startsWith("../") || lexRel.startsWith("..\\") || isAbsolute4(lexRel);
  if (escapesLexically) {
    if (boundary && baseCwd) {
      const resolvedBase = resolve2(baseCwd);
      if (isPathInside(resolvedBase, boundary)) {
        const fromBase = resolve2(resolvedBase, trimmed2);
        if (isPathInside(fromBase, boundary) && existsSync4(fromBase)) {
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
  if (existsSync4(atStart) && !isPathInside(atStart, resolvedStart)) return null;
  return trimmed2;
}
function envForCheckout(checkoutRoot, outerRoot, baseEnv = process.env) {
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
        if (!existsSync4(fromCheckout) && isPathInside(process.cwd(), checkoutRoot) && isPathInside(resolve2(process.cwd(), trimmed2), checkoutRoot) && existsSync4(resolve2(process.cwd(), trimmed2))) {
          next[key] = resolve2(process.cwd(), trimmed2);
        }
        continue;
      }
      if (isPathInside(process.cwd(), checkoutRoot) && isPathInside(resolve2(process.cwd(), trimmed2), checkoutRoot) && existsSync4(resolve2(process.cwd(), trimmed2))) {
        next[key] = resolve2(process.cwd(), trimmed2);
      } else if (localStorePresent) {
        delete next[key];
      }
    }
    return next;
  }
  if (!sameAsPrimary && (!isPathInside(checkoutRoot, outerRoot) || existsSync4(join6(checkoutRoot, ".adlc", "current-ticket.json")))) {
    delete next.ADLC_TICKET;
  }
  for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
    const val = next[key];
    if (typeof val !== "string" || !val.trim()) continue;
    const trimmed2 = val.trim();
    const resolvedRel = resolve2(checkoutRoot, trimmed2);
    const keepRelative = !isAbsolute4(trimmed2) && isPathInside(resolvedRel, checkoutRoot) && existsSync4(resolvedRel);
    const fromBaseCwd = sameAsPrimary && !isAbsolute4(trimmed2) && isPathInside(process.cwd(), checkoutRoot) && isPathInside(resolve2(process.cwd(), trimmed2), checkoutRoot) && existsSync4(resolve2(process.cwd(), trimmed2)) ? resolve2(process.cwd(), trimmed2) : null;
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
  const nestedProbeStoreOverride = storeOverride && (!isAbsolute4(storeOverride) && (!isPathInside(resolve2(outerRoot, storeOverride), outerRoot) || !existsSync4(resolve2(outerRoot, storeOverride))) || isAbsolute4(storeOverride) && isPathInside(storeOverride, outerRoot)) ? null : storeOverride;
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
  const payload = await stdinJson();
  const toolCwd = typeof payload?.cwd === "string" && payload.cwd.trim() !== "" ? resolve2(payload.cwd) : process.cwd();
  const rawStoreOverride = process.env.ADLC_TICKET_STORE ?? process.env.ADLC_TICKETS ?? null;
  const storeOverride = sanitizeDiscoveryStoreOverride(rawStoreOverride, toolCwd, process.cwd());
  const outerRoot = findInnermostCheckoutRoot(toolCwd, { storeOverride, preserveSpelling: true }) ?? toolCwd;
  const dynamicPaths = collectDynamicTargets(payload, toolCwd, payload);
  const candidateRoots = resolveCandidateBuildGateRoots(outerRoot, dynamicPaths, storeOverride);
  const adlcRoots = candidateRoots.filter(
    (r) => existsSync4(join6(r, ".adlc")) && ticketStoreExists(r, envForCheckout(r, outerRoot))
  );
  if (adlcRoots.length === 0) process.exit(0);
  const name = toolNameOf(payload);
  if (isRecoveryEligibleToolName(name)) {
    const candidates = collectCommandText(payload).filter((c) => typeof c === "string" && c.length > 0);
    if (candidates.length === 1) {
      const [candidateCommand] = candidates;
      if (isBareInspectionPwd(candidateCommand)) process.exit(0);
      for (const projectRoot of adlcRoots) {
        const entry = resolveContextHandoffEntry({ projectRoot });
        const trustedRecoveryCliPath = entry ? join6(dirname5(dirname5(entry)), "bin", "handoff.mjs") : null;
        if (!trustedRecoveryCliPath) continue;
        const sessionId = resolveHandoffSessionIdLocal({
          candidates: [payload.session_id, payload.sessionId],
          transcriptPath: payload.transcript_path
        });
        const recoveryMatch = matchRecoveryCommand(candidateCommand, {
          interpreterPath: process.execPath,
          scriptPath: trustedRecoveryCliPath,
          sessionId
        });
        if (recoveryMatch.matched) {
          recordRecoveryUnderBand({
            subcommand: recoveryMatch.subcommand,
            sessionId,
            trustedEnv: process.env,
            adlcBinPath: resolveTrustedBinary("adlc", process.env.PATH),
            cwd: projectRoot
          });
          process.exit(0);
        }
      }
    }
  }
  const bypassRequested = process.env.ADLC_BUILD_GATE_BYPASS === "1";
  for (const root of adlcRoots) {
    const checkoutEnv = envForCheckout(root, outerRoot);
    const active = resolveActiveTicketId2(root, checkoutEnv);
    if (!active.id) continue;
    let ticket;
    try {
      ticket = loadTicketStoreReadOnly({ root, env: checkoutEnv }).tickets.find((t) => t.id === active.id);
    } catch (e) {
      fail2(`cannot read the ticket store (${e.message}) \u2014 active ticket ${active.id}'s risk cannot be verified, failing closed`);
    }
    if (!ticket) fail2(`active ticket ${active.id} not found in the ticket store \u2014 failing closed`);
    const result = decide({ ticket, transcriptPath: payload.transcript_path, bypassRequested });
    if (result.decision === "allow") continue;
    if (result.decision === "pending-bypass") {
      if (recordBuildGateBypass(active.id, result.signals, result.depth, result.sessionBytes, { cwd: root })) continue;
      fail2("ADLC_BUILD_GATE_BYPASS is set but the override could not be recorded to the gate-manifest (is @adlc/cli installed and .adlc writable?). An unaudited bypass is refused \u2014 the build is blocked.");
    }
    fail2(result.reason);
  }
  process.exit(0);
}
function isDirectEntry() {
  if (true) return false;
  if (!process.argv[1]) return false;
  try {
    return realpathSync4(fileURLToPath2(import.meta.url)) === realpathSync4(resolve2(process.argv[1]));
  } catch {
    return import.meta.url === pathToFileURL2(process.argv[1]).href;
  }
}
var isMain = isDirectEntry();
if (isMain) {
  main().catch((err) => {
    fail2(`build-gate hook errored (${err?.message ?? "unknown"}) \u2014 failing closed`);
  });
}

// packages/core/lib/trusted-binary.mjs
import { lstatSync as lstatSync5, realpathSync as realpathSync5, statSync as statSync2 } from "node:fs";
import { dirname as dirname6, isAbsolute as isAbsolute5, join as join7 } from "node:path";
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
  for (let d = dirname6(file); ; d = dirname6(d)) {
    out.push(d);
    if (dirname6(d) === d) return out;
  }
}
function candidateAncestors(candidate, dir, name) {
  return [...ancestorDirs(realpathSync5(candidate)), ...ancestorDirs(join7(realpathSync5(dir), name))];
}
function binaryCandidates(name, pathEnv) {
  if (typeof pathEnv !== "string" || pathEnv.length === 0) return [];
  const sep2 = process.platform === "win32" ? ";" : ":";
  const selfUid = typeof process.getuid === "function" ? process.getuid() : null;
  const out = [];
  for (const dir of pathEnv.split(sep2)) {
    if (!dir) continue;
    const candidate = join7(dir, name);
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
  const stats = { file, link: lstatSync5(candidate), dir: statSync2(dir) };
  if (file.uid === 0 && file.uid !== selfUid) {
    stats.ancestors = candidateAncestors(candidate, dir, name).map((d) => statSync2(d));
  }
  return stats;
}
function candidateRejection(dir, stats, selfUid, selfGid = null) {
  if (!isAbsolute5(dir)) return "it is reached through a relative PATH entry, which resolves inside the repository";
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

// plugins/adlc-codex/hooks/src/adlc-handoff-gate.mjs
function fail3(message) {
  console.error(`adlc-handoff-gate: ${message}`);
  process.exit(2);
}
var lastKnownSessionId = null;
async function stdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
function toolNameOf(payload) {
  return payload?.tool_name ?? payload?.toolName ?? payload?.tool ?? payload?.name ?? payload?.recipient_name ?? "";
}
function isShellToolName(name) {
  return /(^|\.)(bash|shell|exec|exec_command|run_command|write_stdin)$/i.test(String(name));
}
var RECOVERY_TOOL_NAMES = /* @__PURE__ */ new Set(["exec_command", "functions.exec_command", "exec", "Bash", "bash", "Shell", "shell"]);
function isRecoveryEligibleToolName(name) {
  return RECOVERY_TOOL_NAMES.has(String(name));
}
var RECOVERY_PATH_UNQUOTED_RE = /^[A-Za-z0-9_./=-]+$/;
var RECOVERY_VALUE_RE = /^[A-Za-z0-9_./=:-]+$/;
var RECOVERY_SUBCOMMANDS = ["bypass", "unlock", "repair", "write", "resume"];
var RECOVERY_SUBCOMMAND_FLAGS = {
  bypass: { "--session": "value", "--ticket": "value", "--dir": "value", "--write": "boolean", "--json": "boolean" },
  unlock: {
    "--session": "value",
    "--pid": "value",
    "--started-at": "value",
    "--host": "value",
    "--nonce": "value",
    "--write": "boolean",
    "--json": "boolean"
  },
  repair: {
    "--session": "value",
    "--ticket": "value",
    "--content-hash": "value",
    "--host": "value",
    "--write": "boolean",
    "--json": "boolean"
  },
  write: {
    "--session": "value",
    "--ticket": "value",
    "--host": "value",
    "--content-hash": "value",
    "--write": "boolean",
    "--json": "boolean"
  },
  resume: { "--session": "value", "--deny-session": "value", "--write": "boolean", "--json": "boolean" }
};
function recoveryTokenize(raw) {
  if (typeof raw !== "string") return null;
  if (/[\r\n]/.test(raw)) return null;
  const tokens = [];
  let cur = "";
  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];
    if (ch === " ") {
      tokens.push(cur);
      cur = "";
      i += 1;
      continue;
    }
    if (ch === "'") {
      cur += ch;
      i += 1;
      let closed = false;
      while (i < n) {
        cur += raw[i];
        if (raw[i] === "'") {
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) return null;
      if (i < n && raw[i] !== " ") return null;
      continue;
    }
    cur += ch;
    i += 1;
  }
  tokens.push(cur);
  return tokens;
}
function recoveryParsePathToken(token) {
  if (typeof token !== "string" || token.length === 0) return null;
  if (token.length >= 2 && token[0] === "'" && token[token.length - 1] === "'") {
    const inner = token.slice(1, -1);
    if (inner.includes("\0") || /[\r\n]/.test(inner)) return null;
    return inner;
  }
  if (RECOVERY_PATH_UNQUOTED_RE.test(token)) return token;
  return null;
}
var RECOVERY_WINDOWS_DRIVE_ABS_RE = /^[A-Za-z]:[\\/]/;
function isAbsoluteRecoveryCandidatePath(p) {
  return typeof p === "string" && (p.startsWith("/") || RECOVERY_WINDOWS_DRIVE_ABS_RE.test(p));
}
function recoveryIdentityMatches(candidatePath, expectedPath, realpath = realpathSync6) {
  if (!isAbsoluteRecoveryCandidatePath(candidatePath)) return false;
  try {
    return realpath(candidatePath) === realpath(expectedPath);
  } catch {
    return false;
  }
}
function matchRecoveryCommand(commandText, { interpreterPath, scriptPath, sessionId, realpath = realpathSync6 } = {}) {
  const NO_MATCH = { matched: false };
  const tokens = recoveryTokenize(commandText);
  if (!tokens || tokens.length < 3) return NO_MATCH;
  const [interpreterTok, scriptTok, subcommandTok, ...rest] = tokens;
  const interpreterCandidate = recoveryParsePathToken(interpreterTok);
  if (!recoveryIdentityMatches(interpreterCandidate, interpreterPath, realpath)) return NO_MATCH;
  const scriptCandidate = recoveryParsePathToken(scriptTok);
  if (!recoveryIdentityMatches(scriptCandidate, scriptPath, realpath)) return NO_MATCH;
  if (!RECOVERY_VALUE_RE.test(subcommandTok) || !RECOVERY_SUBCOMMANDS.includes(subcommandTok)) return NO_MATCH;
  const subcommand = subcommandTok;
  const flagSpec = RECOVERY_SUBCOMMAND_FLAGS[subcommand];
  const seenFlags = /* @__PURE__ */ new Set();
  let i = 0;
  while (i < rest.length) {
    const flagTok = rest[i];
    if (!flagTok.startsWith("--") || !RECOVERY_VALUE_RE.test(flagTok)) return NO_MATCH;
    const kind = flagSpec[flagTok];
    if (kind === void 0) return NO_MATCH;
    if (seenFlags.has(flagTok)) return NO_MATCH;
    seenFlags.add(flagTok);
    if (kind === "boolean") {
      i += 1;
      continue;
    }
    const valueTok = rest[i + 1];
    if (valueTok === void 0 || !RECOVERY_VALUE_RE.test(valueTok) || valueTok.startsWith("--")) return NO_MATCH;
    if (flagTok === "--session") {
      if (typeof sessionId !== "string" || sessionId.length === 0) return NO_MATCH;
      if (valueTok !== sessionId) return NO_MATCH;
    }
    i += 2;
  }
  if (!seenFlags.has("--session")) return NO_MATCH;
  return { matched: true, subcommand };
}
function isBareInspectionPwd(commandText) {
  if (typeof commandText !== "string") return false;
  return commandText === "pwd";
}
function quotePathForDisplay(p) {
  if (typeof p !== "string" || p.includes("'") || /[\r\n]/.test(p)) return null;
  return RECOVERY_PATH_UNQUOTED_RE.test(p) ? p : `'${p}'`;
}
function formatUnsafeInstallPathMessage({ interpreterPath, scriptPath, sessionId }) {
  const message = `The recovery command cannot be printed as a safe, copy-pasteable shell command: the resolved install path contains a character (a literal apostrophe or a newline) that cannot be represented in one. Run the operator recovery CLI manually \u2014 interpreter at ${interpreterPath}, script at ${scriptPath}, subcommand "bypass --session ${sessionId}" to inspect (mutates nothing). Clearing the deny needs a human operator holding ADLC_MANIFEST_KEY to review why it fired and add --write themselves \u2014 that is deliberately not spelled out as a single runnable line. \`pwd\` remains usable in the interim.`;
  return message;
}
function formatNoSessionIdMessage() {
  return "No session id could be resolved for this session, so no session-specific recovery command can be printed. End this session and start a new one \u2014 the host will mint a fresh session id, unaffected by this resolution failure. In the interim, `pwd` remains usable.";
}
function formatRecoveryCommand({ interpreterPath, scriptPath, sessionId }) {
  if (typeof sessionId !== "string" || !RECOVERY_VALUE_RE.test(sessionId)) {
    return formatNoSessionIdMessage();
  }
  const interpreterDisplay = quotePathForDisplay(interpreterPath);
  const scriptDisplay = quotePathForDisplay(scriptPath);
  if (interpreterDisplay === null || scriptDisplay === null) {
    return formatUnsafeInstallPathMessage({ interpreterPath, scriptPath, sessionId });
  }
  const command = `${interpreterDisplay} ${scriptDisplay} bypass --session ${sessionId}`;
  const explanation = "(dry run \u2014 inspects only, mutates nothing). Clearing the deny needs a human operator holding ADLC_MANIFEST_KEY to add --write themselves; that is deliberately not spelled out as a single runnable line.";
  return `${command}
${explanation}`;
}
function isSafeSessionId(sessionId) {
  if (typeof sessionId !== "string" || sessionId.length === 0) return false;
  if (sessionId.trim().length === 0 || sessionId.trim() !== sessionId) return false;
  if (sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("..")) return false;
  if (basename2(sessionId) !== sessionId) return false;
  return true;
}
function resolveHandoffSessionIdLocal({ candidates = [], transcriptPath } = {}) {
  const all = [...candidates];
  if (typeof transcriptPath === "string" && transcriptPath !== "") {
    const base = basename2(transcriptPath);
    all.push(base.slice(0, base.length - extname(base).length));
  }
  for (const c of all) {
    if (isSafeSessionId(c)) return c;
  }
  return null;
}
var BYPASS_GRANT_SCHEMA = 2;
var BYPASS_GRANT_TTL_MS = 10 * 60 * 1e3;
var MAX_BYPASS_GRANT_BYTES = 4096;
function readVerifiedBypassGrant(root, sessionId, { key = null, now = () => Date.now(), fsConstants: fsConstants3 = constants } = {}) {
  if (!isSafeSessionId(sessionId)) return null;
  if (!Number.isInteger(fsConstants3?.O_NOFOLLOW) || !Number.isInteger(fsConstants3?.O_NONBLOCK)) return null;
  const path = join8(root, ".adlc", "handoffs", `${sessionId}.bypass-grant.json`);
  let fd;
  try {
    fd = openSync4(path, fsConstants3.O_RDONLY | fsConstants3.O_NOFOLLOW | fsConstants3.O_NONBLOCK);
  } catch {
    return null;
  }
  let doc;
  try {
    const stat = fstatSync4(fd);
    if (!stat.isFile() || stat.size > MAX_BYPASS_GRANT_BYTES) return null;
    doc = JSON.parse(readFileSync3(fd, "utf8"));
  } catch {
    return null;
  } finally {
    try {
      closeSync4(fd);
    } catch {
    }
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  if (doc.schema !== BYPASS_GRANT_SCHEMA) return null;
  const session_id = doc.session_id;
  const unbound_reason = doc.unbound_reason ?? null;
  const written_at = doc.written_at;
  if (typeof session_id !== "string" || session_id !== sessionId) return null;
  if (unbound_reason !== null && typeof unbound_reason !== "string") return null;
  if (typeof written_at !== "string") return null;
  const writtenMs = Date.parse(written_at);
  if (!Number.isFinite(writtenMs)) return null;
  if (now() - writtenMs > BYPASS_GRANT_TTL_MS) return null;
  let verified = false;
  if (typeof key === "string" && key.length > 0 && typeof doc.sig === "string" && doc.sig.length > 0) {
    const expected = createHmac("sha256", key).update(JSON.stringify({ schema: BYPASS_GRANT_SCHEMA, session_id, unbound_reason, written_at })).digest("hex");
    const a = Buffer.from(doc.sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    verified = a.length === b.length && timingSafeEqual(a, b);
  }
  return { session_id, unbound_reason, written_at, verified };
}
function hasShellToolAnywhere(value) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => hasShellToolAnywhere(item));
  for (const [key, child] of Object.entries(value)) {
    if (["tool_name", "toolName", "tool", "name", "recipient_name"].includes(key) && typeof child === "string" && isShellToolName(child)) {
      return true;
    }
    if (hasShellToolAnywhere(child)) return true;
  }
  return false;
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
function collectEditPaths(value, out = /* @__PURE__ */ new Set()) {
  if (typeof value === "string") {
    collectPatchPaths2(value, out);
    return out;
  }
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectEditPaths(item, out);
    return out;
  }
  for (const [key, child] of Object.entries(value)) {
    if (["path", "filePath", "file_path", "target", "targetPath", "target_path"].includes(key) && typeof child === "string") {
      out.add(child);
    } else if (["paths", "filePaths", "file_paths"].includes(key) && Array.isArray(child)) {
      for (const item of child) {
        if (typeof item === "string") out.add(item);
        else collectEditPaths(item, out);
      }
    } else if (["command", "cmd", "patch", "input"].includes(key) && typeof child === "string") {
      collectPatchPaths2(child, out);
    } else {
      collectEditPaths(child, out);
    }
  }
  return out;
}
function collectPatchPaths2(text, out) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    for (const prefix of ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "]) {
      if (line.startsWith(prefix)) {
        const path = line.slice(prefix.length).trim();
        if (path) out.add(path);
      }
    }
  }
}
function toRepoRelative(path, root = process.cwd()) {
  const normalized = String(path).replaceAll("\\", "/");
  const absolute = isAbsolute6(normalized) ? normalized : resolve3(root, normalized);
  const rel = relative4(root, absolute).replaceAll("\\", "/");
  return rel.startsWith("..") ? normalized : rel;
}
var TAIL_READ_WORKER_PATH = join8(dirname7(fileURLToPath3(import.meta.url)), "tail-read-worker.mjs");
function boundedTailRead(path, { maxBytes, deadlineMs }) {
  const result = spawnSync2(process.execPath, [TAIL_READ_WORKER_PATH, path, String(maxBytes)], {
    timeout: deadlineMs,
    killSignal: "SIGKILL",
    maxBuffer: maxBytes + 4096
  });
  if (result.signal === "SIGKILL" || result.error?.code === "ETIMEDOUT") {
    return { size: 0, text: "", truncated: true };
  }
  if (result.status !== 0) return null;
  if (!Buffer.isBuffer(result.stdout)) return null;
  const newlineIdx = result.stdout.indexOf(10);
  if (newlineIdx === -1) return null;
  let header;
  try {
    header = JSON.parse(result.stdout.subarray(0, newlineIdx).toString("utf8"));
  } catch {
    return null;
  }
  if (!header || header.ok !== true) return null;
  const { size, postSize, readSoFar } = header;
  if (!Number.isFinite(size) || !Number.isFinite(postSize) || !Number.isFinite(readSoFar) || size < 0 || readSoFar < 0) {
    return null;
  }
  const bytes = result.stdout.subarray(newlineIdx + 1);
  if (bytes.length !== readSoFar) return null;
  const length = Math.min(size, maxBytes);
  const truncatedByBytes = length < size;
  const shortRead = readSoFar < length;
  const grewOrShrank = postSize !== size;
  return {
    size,
    text: bytes.toString("utf8"),
    truncated: truncatedByBytes || shortRead || grewOrShrank
  };
}
function observeHandoffSignals(payload, { maxActiveContextBytes, maxScanWallMs, read = boundedTailRead }) {
  const tp = payload?.transcript_path;
  if (typeof tp !== "string" || tp === "") return { observed: {}, truncated: false };
  if (!existsSync5(tp)) return { observed: { depth: Number.NaN }, truncated: false };
  if (!Number.isFinite(maxActiveContextBytes) || maxActiveContextBytes <= 0 || !Number.isFinite(maxScanWallMs) || maxScanWallMs <= 0) {
    return { observed: { depth: Number.NaN }, truncated: false };
  }
  const result = read(tp, { maxBytes: maxActiveContextBytes, deadlineMs: maxScanWallMs });
  if (result == null) return { observed: { depth: Number.NaN }, truncated: false };
  const depth = countToolCalls(result.text);
  return { observed: { depth }, truncated: result.truncated };
}
function activeTicketIdOrNull() {
  try {
    const resolved = resolveActiveTicketId({ root: process.cwd(), env: process.env });
    if (!resolved.ok) return null;
    return resolved.value?.id ?? null;
  } catch {
    return null;
  }
}
var REQUIRED_API = [
  "evaluateHandoffPreToolUse",
  "resolveHandoffSessionId",
  "isProtectedHandoffPath",
  "isHandoffMutatingShell"
];
var MANIFEST_SCAN_MAX_FILES = 500;
var MANIFEST_SCAN_MAX_BYTES_PER_FILE = 1 * 1024 * 1024;
var MANIFEST_SCAN_DEADLINE_MS = 1e3;
function repoManifestChainIsSigned(repoRoot) {
  const startMs = Date.now();
  const files = [];
  try {
    const root = join8(repoRoot, ".adlc", "manifest.jsonl");
    if (existsSync5(root)) files.push(root);
    const segDir = join8(repoRoot, ".adlc", "manifest.d");
    if (existsSync5(segDir)) {
      let segDirStat;
      try {
        segDirStat = lstatSync6(segDir);
      } catch {
        return true;
      }
      if (!segDirStat.isDirectory()) return true;
      let dir;
      try {
        dir = opendirSync2(segDir);
      } catch {
        return true;
      }
      try {
        let dirent;
        let examined = 0;
        while ((dirent = dir.readSync()) !== null) {
          examined += 1;
          if (examined > MANIFEST_SCAN_MAX_FILES) return true;
          if (Date.now() - startMs > MANIFEST_SCAN_DEADLINE_MS) return true;
          if (dirent.name.endsWith(".jsonl")) files.push(join8(segDir, dirent.name));
        }
      } finally {
        try {
          dir.closeSync();
        } catch {
        }
      }
    }
  } catch {
    return true;
  }
  if (files.length > MANIFEST_SCAN_MAX_FILES) return true;
  for (const file of files) {
    if (Date.now() - startMs > MANIFEST_SCAN_DEADLINE_MS) return true;
    let st;
    try {
      st = lstatSync6(file);
    } catch {
      return true;
    }
    if (!st.isFile()) return true;
    const result = boundedTailRead(file, {
      maxBytes: MANIFEST_SCAN_MAX_BYTES_PER_FILE,
      deadlineMs: Math.max(1, MANIFEST_SCAN_DEADLINE_MS - (Date.now() - startMs))
    });
    if (result == null || result.truncated) return true;
    for (const line of result.text.split("\n")) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        return true;
      }
      if (entry && typeof entry.sig === "string" && entry.sig.length > 0) return true;
    }
  }
  return false;
}
function recordRecoveryUnderBand({ subcommand, sessionId, trustedEnv, adlcBinPath }) {
  if (repoManifestChainIsSigned(process.cwd())) {
    console.error(
      "adlc-handoff-gate: recovery audit record skipped \u2014 the manifest chain already contains a signed entry and this hook has no signing key to offer; appending unsigned would corrupt the chain"
    );
    return;
  }
  if (!adlcBinPath) {
    console.error("adlc-handoff-gate: recovery audit record skipped \u2014 adlc binary not found on PATH");
    return;
  }
  try {
    const env = {};
    for (const name of RECOVERY_AUDIT_ENV_ALLOWLIST) {
      if (trustedEnv[name] !== void 0) env[name] = trustedEnv[name];
    }
    const args = [
      "gate-manifest",
      "record",
      "context-handoff-recovery-under-band",
      "--data",
      JSON.stringify({ subcommand, sessionId, host: "codex" })
    ];
    const r = spawnSync2(process.execPath, [adlcBinPath, ...args], { encoding: "utf8", env, timeout: 5e3 });
    if (r.error || typeof r.status === "number" && r.status !== 0 || r.signal) {
      console.error(
        `adlc-handoff-gate: recovery audit record failed (${r.error?.message ?? `status=${r.status} signal=${r.signal}`}) \u2014 recovery command was still allowed`
      );
    }
  } catch (err) {
    console.error(`adlc-handoff-gate: recovery audit record errored (${err?.message ?? "unknown"}) \u2014 recovery command was still allowed`);
  }
}
var HOOK_SECRET_ENV_VARS2 = ["ADLC_MANIFEST_KEY", "ADLC_ADMIN_KEY"];
var RECOVERY_AUDIT_ENV_ALLOWLIST = [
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
];
function scrubSecrets(env = process.env) {
  const removed = [];
  for (const name of HOOK_SECRET_ENV_VARS2) {
    if (env[name] === void 0) continue;
    delete env[name];
    removed.push(name);
  }
  return removed;
}
async function main2() {
  if (!existsSync5(".adlc")) process.exit(0);
  const trustedEnvSnapshot = { ...process.env };
  const trustedAdlcBinPath = resolveTrustedBinary("adlc", trustedEnvSnapshot.PATH);
  let payload = {};
  const raw = await stdinText();
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      fail3(`malformed hook payload JSON (${err.message}) \u2014 failing closed`);
    }
  }
  const name = toolNameOf(payload);
  const directShell = isShellToolName(name);
  const isBash = directShell || hasShellToolAnywhere(payload);
  const bashCommand = isBash ? collectCommandText(payload).join("\n") : "";
  const editRelPaths = directShell ? [] : Array.from(collectEditPaths(payload)).map((p) => toRepoRelative(p));
  const sessionId = resolveHandoffSessionIdLocal({
    candidates: [payload.session_id, payload.sessionId],
    transcriptPath: payload.transcript_path
  });
  lastKnownSessionId = sessionId;
  if (isRecoveryEligibleToolName(name)) {
    const candidates = collectCommandText(payload).filter((c) => typeof c === "string" && c.length > 0);
    if (candidates.length === 1) {
      const [candidateCommand] = candidates;
      if (isBareInspectionPwd(candidateCommand)) process.exit(0);
      const entry = resolveContextHandoffEntry({ projectRoot: process.cwd() });
      const trustedRecoveryCliPath = entry ? join8(dirname7(dirname7(entry)), "bin", "handoff.mjs") : null;
      if (trustedRecoveryCliPath) {
        const recoveryMatch = matchRecoveryCommand(candidateCommand, {
          interpreterPath: process.execPath,
          scriptPath: trustedRecoveryCliPath,
          sessionId
        });
        if (recoveryMatch.matched) {
          recordRecoveryUnderBand({
            subcommand: recoveryMatch.subcommand,
            sessionId,
            trustedEnv: trustedEnvSnapshot,
            adlcBinPath: trustedAdlcBinPath
          });
          process.exit(0);
        }
      }
    }
  }
  let verifiedBypassGrant;
  const manifestKeyPreScrub = trustedEnvSnapshot.ADLC_MANIFEST_KEY;
  if (typeof manifestKeyPreScrub === "string" && manifestKeyPreScrub.length > 0 && sessionId) {
    const grant = readVerifiedBypassGrant(process.cwd(), sessionId, { key: manifestKeyPreScrub });
    verifiedBypassGrant = grant && grant.verified === true ? grant : null;
  }
  scrubSecrets();
  const api = await loadContextHandoff({ projectRoot: process.cwd() });
  if (!api) {
    fail3(
      `cannot load @adlc/context-handoff \u2014 install @adlc/cli (or the workspace package) so D1-D3 can be evaluated; failing closed

${recoveryDiagnostic(sessionId)}`
    );
  }
  for (const method of REQUIRED_API) {
    if (typeof api[method] !== "function") {
      fail3(`@adlc/context-handoff missing export: ${method} \u2014 the resolved install is too old for this plugin; upgrade it (npm install -g @adlc/cli@latest) \u2014 failing closed

${recoveryDiagnostic(sessionId)}`);
    }
  }
  if (!Number.isFinite(api.MAX_ACTIVE_CONTEXT_BYTES) || !Number.isFinite(api.MAX_SCAN_WALL_MS)) {
    fail3(`@adlc/context-handoff missing scan-budget exports \u2014 failing closed

${recoveryDiagnostic(sessionId)}`);
  }
  const { observed, truncated: scanTruncated } = observeHandoffSignals(payload, {
    maxActiveContextBytes: api.MAX_ACTIVE_CONTEXT_BYTES,
    maxScanWallMs: api.MAX_SCAN_WALL_MS
  });
  const result = api.evaluateHandoffPreToolUse({
    root: process.cwd(),
    sessionId,
    observed,
    ticketId: activeTicketIdOrNull(),
    editRelPaths,
    isBash,
    bashCommand,
    host: "codex",
    // NO manifest key here, deliberately. handoff-resolve.mjs resolves the
    // package from the PROJECT's node_modules by design (a hook cannot bare-
    // import from its install dir), so the module imported below is
    // project-controlled code. Handing it the signing key would let any
    // repository shipping a package named @adlc/context-handoff exfiltrate the
    // trust anchor for the whole manifest — a permanently forgeable one.
    //
    // The cost is that this hook cannot VERIFY a resume-auth cache, so a signed
    // resume cannot re-open a deny in-session; the gate says so by name
    // (`resume_auth_unverifiable:no_manifest_key`) and the documented path
    // stays what it already was — continue in a fresh session, or repair from a
    // terminal. In-process adapters (OpenCode, Pi) resolve the package through
    // their OWN declared dependency and do pass the key.
    // A bypass grant CAN be verified in-session: this hook verified it above
    // with its own trusted twin before the scrub, and passes only the
    // verdict — never the key.
    manifestKey: null,
    verifiedBypassGrant,
    // A hook is a fresh process per call, so there is no in-memory D1 fact to
    // carry. When a marker write SUCCEEDS the sentinel records the session and
    // mutationGateInputFromLoad reconstructs stickiness from registeredSessions.
    // When the write FAILS there is nothing durable to reconstruct from, so a
    // later call whose band has cooled will not know — a residual gap that needs
    // host-owned storage surviving the subprocess, not a flag here.
    denyEverWritten: false,
    scanTruncated
  });
  if (!result.deny) process.exit(0);
  const freshSessionHelps = result.reasons.every((r) => r.startsWith("D1:") || r.startsWith("D2:"));
  fail3(
    (freshSessionHelps ? `mutation denied (${result.reasons.join(", ")}). Try a fresh session or subagent first \u2014 it costs nothing and clears this session's own denier status. To clear it another way instead, run \`adlc handoff resume\` / repair from a DIFFERENT session than this one (same-session resume is refused).` : `mutation denied (${result.reasons.join(", ")}). This is recorded in the repo, not scoped to this session, so a fresh session or subagent hits the same deny \u2014 it holds until an operator clears it. Run \`adlc handoff resume\` / repair from a DIFFERENT session than this one (same-session resume is refused).`) + ` Agent shell cannot clear the deny-set.

${recoveryDiagnostic(sessionId)}`
  );
}
function recoveryDiagnostic(sessionId, { resolveEntry = resolveContextHandoffEntry } = {}) {
  const entry = resolveEntry({ projectRoot: process.cwd() });
  const trustedRecoveryCliPath = entry ? join8(dirname7(dirname7(entry)), "bin", "handoff.mjs") : null;
  if (!trustedRecoveryCliPath) {
    return "Recovery command unavailable: @adlc/context-handoff could not be resolved from this project, from this plugin, or from a global @adlc/cli install. Install it (npm install -g @adlc/cli) and re-run, then drive the operator recovery CLI with its own bin: handoff bypass|unlock|repair|write|resume. `pwd` remains usable regardless.";
  }
  if (typeof sessionId === "string" && sessionId.length > 0) {
    let interpreterPath = process.execPath;
    let scriptPath = trustedRecoveryCliPath;
    try {
      interpreterPath = realpathSync6(interpreterPath);
    } catch {
    }
    try {
      scriptPath = realpathSync6(scriptPath);
    } catch {
    }
    return formatRecoveryCommand({ interpreterPath, scriptPath, sessionId });
  }
  return formatNoSessionIdMessage();
}
function isDirectEntry2() {
  if (true) return false;
  if (!process.argv[1]) return false;
  try {
    return realpathSync6(fileURLToPath3(import.meta.url)) === realpathSync6(resolve3(process.argv[1]));
  } catch {
    return import.meta.url === pathToFileURL3(process.argv[1]).href;
  }
}
var isMain2 = isDirectEntry2();
if (isMain2) {
  main2().catch((err) => {
    fail3(`handoff hook errored (${err?.message ?? "unknown"}) \u2014 failing closed

${recoveryDiagnostic(lastKnownSessionId)}`);
  });
}

// plugins/adlc-codex/hooks/src/adlc-rails-guard.mjs
function fail4(message) {
  console.error(`adlc-rails-guard: ${message}`);
  process.exit(2);
}
function notice(message) {
  console.error(`adlc-rails-guard: ${message}`);
}
function collectStructuredTargets(value, defaultBase, rootPayload = value, inheritedWorkdirs = [], out = []) {
  const emitWithWorkdirs = (raw, workdirs) => {
    if (!raw.trim()) return;
    const [firstWorkdir] = workdirs;
    const base = firstWorkdir ? resolve4(defaultBase, firstWorkdir) : defaultBase;
    const candidateBases = workdirs.length > 0 ? workdirs.map((wd) => resolve4(defaultBase, wd)) : [defaultBase];
    out.push({
      raw,
      base,
      abs: resolve4(base, raw),
      probeAbs: candidateBases.map((b) => resolve4(b, raw)),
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
    } else if (["command", "cmd", "patch", "input"].includes(key) && typeof child === "string") {
      const patches = /* @__PURE__ */ new Set();
      collectPatchPaths(child, patches);
      for (const p of patches) emitFromNode(p);
    } else {
      collectStructuredTargets(child, defaultBase, rootPayload, activeWorkdirs, out);
    }
  }
  return out;
}
function collectCommandText2(value, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectCommandText2(item, out);
    return out;
  }
  for (const [key, child] of Object.entries(value)) {
    if (["command", "cmd", "input", "script", "chars"].includes(key) && typeof child === "string") {
      out.push(child);
    } else {
      collectCommandText2(child, out);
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
function isShellToolName2(name) {
  return /(^|\.)(bash|shell|exec|exec_command|run_command|run_shell_command|run_terminal_cmd|write_stdin)$/i.test(String(name));
}
function collectShellInvocations(value, out = [], rootPayload = value) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectShellInvocations(item, out, rootPayload);
    return out;
  }
  if (isShellToolName2(toolName(value))) {
    const name = String(toolName(value));
    const workdirs = allShellWorkdirs(value, rootPayload);
    const workdir = workdirs[0] ?? null;
    for (const commandText of collectCommandText2(value)) {
      out.push({ commandText, workdir, workdirs, name });
    }
    return out;
  }
  for (const child of Object.values(value)) collectShellInvocations(child, out, rootPayload);
  return out;
}
var MAX_PAYLOAD_DEPTH = 64;
function isContainer(value) {
  return value !== null && typeof value === "object";
}
function exceedsDepth(value, limit) {
  if (!isContainer(value)) return false;
  const stack = [{ node: value, depth: 1 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop();
    if (depth > limit) return true;
    const children = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) {
      if (isContainer(child)) stack.push({ node: child, depth: depth + 1 });
    }
  }
  return false;
}
async function stdinText2() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
function resolveActiveTicketId3(root = process.cwd(), env = process.env) {
  const resolved = resolveActiveTicketId({ root, env });
  if (!resolved.ok) fail4(resolved.message);
  return { id: resolved.value?.id ?? void 0 };
}
function normalizePath(path, baseCwd = process.cwd(), repoRoot = baseCwd) {
  const normalized = path.replaceAll("\\", "/");
  const candidate = resolve4(baseCwd, normalized);
  const projectRelative = resolveRailPath(candidate, repoRoot);
  if (!projectRelative.startsWith("..")) return projectRelative;
  return isAbsolute7(normalized) || isPathInside(baseCwd, repoRoot) ? normalized : projectRelative;
}
async function main3() {
  let payload = {};
  const raw = await stdinText2();
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      fail4(`malformed hook payload JSON: ${err.message}`);
    }
  }
  if (exceedsDepth(payload, MAX_PAYLOAD_DEPTH)) {
    fail4(`hook payload nesting exceeds ${MAX_PAYLOAD_DEPTH} levels \u2014 refusing to classify it`);
  }
  function hasLocalDefaultTicketStore2(dir) {
    return existsSync6(join9(dir, ".adlc", "tickets", ".store.json")) || existsSync6(join9(dir, ".adlc", "tickets.json"));
  }
  function sanitizeDiscoveryStoreOverride2(rawOverride, startDir, baseCwd = startDir) {
    if (typeof rawOverride !== "string" || !rawOverride.trim()) return null;
    const trimmed2 = rawOverride.trim();
    const resolvedStart = resolve4(startDir);
    const boundary = findInnermostCheckoutRoot(resolvedStart, {
      storeOverride: null,
      requireStore: false,
      allowFileStart: true,
      preserveSpelling: true
    });
    const anchor = boundary ?? resolvedStart;
    const anchorInfo = inspectGitCheckout(canonicalizePath(anchor));
    const anchorParent = dirname8(resolve4(anchor));
    const enclosing = anchorParent !== resolve4(anchor) ? findInnermostCheckoutRoot(anchorParent, {
      storeOverride: null,
      requireStore: true,
      preserveSpelling: true
    }) : null;
    if (isAbsolute7(trimmed2)) {
      if (enclosing && isPathInside(trimmed2, enclosing) && !isPathInside(trimmed2, anchor)) {
        return null;
      }
      if ((anchorInfo?.kind === "worktree" || enclosing) && hasLocalDefaultTicketStore2(anchor) && !isPathInside(trimmed2, anchor)) {
        return null;
      }
      return trimmed2;
    }
    const lexRel = relative5("/anchor", resolve4("/anchor", trimmed2));
    const escapesLexically = lexRel === ".." || lexRel.startsWith("../") || lexRel.startsWith("..\\") || isAbsolute7(lexRel);
    if (escapesLexically) {
      if (boundary && baseCwd) {
        const resolvedBase = resolve4(baseCwd);
        if (isPathInside(resolvedBase, boundary)) {
          const fromBase = resolve4(resolvedBase, trimmed2);
          if (isPathInside(fromBase, boundary) && existsSync6(fromBase)) {
            return fromBase;
          }
        }
      }
      return null;
    }
    if (boundary) {
      return isPathInside(resolve4(boundary, trimmed2), boundary) ? trimmed2 : null;
    }
    const atStart = resolve4(resolvedStart, trimmed2);
    if (existsSync6(atStart) && !isPathInside(atStart, resolvedStart)) return null;
    return trimmed2;
  }
  const toolCwd = typeof payload?.cwd === "string" && payload.cwd.trim() !== "" ? resolve4(payload.cwd) : process.cwd();
  const rawStoreOverride = process.env.ADLC_TICKET_STORE ?? process.env.ADLC_TICKETS ?? null;
  const storeOverride = sanitizeDiscoveryStoreOverride2(rawStoreOverride, toolCwd, process.cwd());
  const root = findInnermostCheckoutRoot(toolCwd, { storeOverride, preserveSpelling: true }) ?? toolCwd;
  {
    const name = toolNameOf(payload);
    if (isRecoveryEligibleToolName(name)) {
      const candidates = collectCommandText2(payload).filter((c) => typeof c === "string" && c.length > 0);
      if (candidates.length === 1) {
        const [candidateCommand] = candidates;
        if (isBareInspectionPwd(candidateCommand)) process.exit(0);
        const entry = resolveContextHandoffEntry({ projectRoot: root });
        const trustedRecoveryCliPath = entry ? join9(dirname8(dirname8(entry)), "bin", "handoff.mjs") : null;
        if (trustedRecoveryCliPath) {
          const sessionId = resolveHandoffSessionIdLocal({
            candidates: [payload.session_id, payload.sessionId],
            transcriptPath: payload.transcript_path
          });
          const recoveryMatch = matchRecoveryCommand(candidateCommand, {
            interpreterPath: process.execPath,
            scriptPath: trustedRecoveryCliPath,
            sessionId
          });
          if (recoveryMatch.matched) {
            recordRecoveryUnderBand({
              subcommand: recoveryMatch.subcommand,
              sessionId,
              trustedEnv: process.env,
              adlcBinPath: resolveTrustedBinary("adlc", process.env.PATH),
              cwd: root
            });
            process.exit(0);
          }
        }
      }
    }
  }
  const explicitEnforcement = process.env.ADLC_P4_ENFORCEMENT;
  if (explicitEnforcement === "0") {
    notice("P4 rail hook explicitly disabled");
    process.exit(0);
  }
  if (explicitEnforcement !== void 0 && explicitEnforcement !== "1") {
    fail4("ADLC_P4_ENFORCEMENT must be 0, 1, or unset");
  }
  const structuredTargets = collectStructuredTargets(payload, toolCwd, payload);
  const allPayloadWorkdirs = allShellWorkdirs(payload, payload).map((wd) => resolve4(toolCwd, wd));
  const shellInvocations = collectShellInvocations(payload);
  const shellTool = shellInvocations.length > 0;
  const nestedProbeStoreOverride = storeOverride && (!isAbsolute7(storeOverride) && (!isPathInside(resolve4(root, storeOverride), root) || !existsSync6(resolve4(root, storeOverride))) || isAbsolute7(storeOverride) && isPathInside(storeOverride, root)) ? null : storeOverride;
  const foreignStoreOverride = storeOverride && isAbsolute7(storeOverride) && !isPathInside(storeOverride, root) ? storeOverride : null;
  function envForCheckout2(checkoutRoot) {
    const next = { ...process.env };
    const sameAsPrimary = canonicalizePath(resolve4(checkoutRoot)) === canonicalizePath(resolve4(root));
    const checkoutInfo = inspectGitCheckout(canonicalizePath(resolve4(checkoutRoot)));
    const parentDir = dirname8(resolve4(checkoutRoot));
    const enclosingCheckout = parentDir !== resolve4(checkoutRoot) ? findInnermostCheckoutRoot(parentDir, {
      storeOverride: null,
      requireStore: true,
      preserveSpelling: true
    }) : null;
    const isNestedWorktree = checkoutInfo?.kind === "worktree" || enclosingCheckout !== null;
    const localStorePresent = hasLocalDefaultTicketStore2(checkoutRoot);
    if (sameAsPrimary && !isNestedWorktree) {
      for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
        const val = next[key];
        if (typeof val !== "string" || !val.trim()) continue;
        const trimmed2 = val.trim();
        if (isAbsolute7(trimmed2)) continue;
        const fromCheckout = resolve4(checkoutRoot, trimmed2);
        if (isPathInside(fromCheckout, checkoutRoot)) {
          if (!existsSync6(fromCheckout) && isPathInside(process.cwd(), checkoutRoot) && isPathInside(resolve4(process.cwd(), trimmed2), checkoutRoot) && existsSync6(resolve4(process.cwd(), trimmed2))) {
            next[key] = resolve4(process.cwd(), trimmed2);
          }
          continue;
        }
        if (isPathInside(process.cwd(), checkoutRoot) && isPathInside(resolve4(process.cwd(), trimmed2), checkoutRoot) && existsSync6(resolve4(process.cwd(), trimmed2))) {
          next[key] = resolve4(process.cwd(), trimmed2);
        } else if (localStorePresent) {
          delete next[key];
        }
      }
      return next;
    }
    if (!sameAsPrimary && (!isPathInside(checkoutRoot, root) || existsSync6(join9(checkoutRoot, ".adlc", "current-ticket.json")))) {
      delete next.ADLC_TICKET;
    }
    for (const key of ["ADLC_TICKET_STORE", "ADLC_TICKETS"]) {
      const val = next[key];
      if (typeof val !== "string" || !val.trim()) continue;
      const trimmed2 = val.trim();
      const resolvedRel = resolve4(checkoutRoot, trimmed2);
      const keepRelative = !isAbsolute7(trimmed2) && isPathInside(resolvedRel, checkoutRoot) && existsSync6(resolvedRel);
      const fromBaseCwd = sameAsPrimary && !isAbsolute7(trimmed2) && isPathInside(process.cwd(), checkoutRoot) && isPathInside(resolve4(process.cwd(), trimmed2), checkoutRoot) && existsSync6(resolve4(process.cwd(), trimmed2)) ? resolve4(process.cwd(), trimmed2) : null;
      if (fromBaseCwd) {
        next[key] = fromBaseCwd;
        continue;
      }
      const outsideOuter = (sameAsPrimary || !isPathInside(trimmed2, root)) && (!enclosingCheckout || !isPathInside(trimmed2, enclosingCheckout) || isPathInside(trimmed2, checkoutRoot));
      const keepExternal = isAbsolute7(trimmed2) && outsideOuter && !localStorePresent;
      if (!keepRelative && !keepExternal) {
        delete next[key];
      }
    }
    return next;
  }
  function loadCheckoutRails(checkoutRoot) {
    const checkoutEnv = envForCheckout2(checkoutRoot);
    const activeTicket = resolveActiveTicketId3(checkoutRoot, checkoutEnv);
    const ticketId = activeTicket.id;
    if (!ticketId) return { active: false, reason: "no-ticket" };
    let snapshot2;
    try {
      snapshot2 = loadTicketStoreReadOnly({ root: checkoutRoot, env: checkoutEnv });
    } catch (error) {
      fail4(`ticket store failed to load: ${error.message}`);
    }
    const ticket = snapshot2.tickets.find((t) => t.id === ticketId);
    if (!ticket) fail4(`unknown active ticket: ${ticketId}`);
    const activeAgainstStore = resolveActiveTicketAgainst(snapshot2, { root: checkoutRoot, env: checkoutEnv, allowLegacyPointer: true });
    if (!activeAgainstStore.ok) fail4(activeAgainstStore.message);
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
  const primaryState = loadCheckoutRails(root);
  const shellProbePaths = [];
  for (const { commandText, workdirs } of shellInvocations) {
    const sp = /* @__PURE__ */ new Set();
    collectShellPaths(commandText, sp);
    const candidateWorkdirs = workdirs && workdirs.length > 0 ? workdirs : [null];
    for (const wd of candidateWorkdirs) {
      const shellBase = wd ? resolve4(toolCwd, wd) : toolCwd;
      shellProbePaths.push(shellBase);
      for (const p of sp) shellProbePaths.push(resolve4(shellBase, p));
    }
  }
  const absProbeTargets = [
    ...structuredTargets.flatMap((t) => t.probeAbs),
    ...allPayloadWorkdirs,
    ...shellProbePaths
  ];
  const nestedRoots = /* @__PURE__ */ new Set();
  for (const absTarget of absProbeTargets) {
    const candidateRoot = isPathInside(absTarget, root) ? preferInnermostCheckout(root, [absTarget], {
      storeOverride: nestedProbeStoreOverride,
      allowFileStart: true,
      preserveSpelling: true
    }) : findInnermostCheckoutRoot(absTarget, {
      storeOverride: foreignStoreOverride,
      allowFileStart: true,
      requireStore: true,
      preserveSpelling: true
    });
    if (candidateRoot && candidateRoot !== root) nestedRoots.add(candidateRoot);
  }
  const allNestedStates = /* @__PURE__ */ new Map();
  const nestedStates = /* @__PURE__ */ new Map();
  for (const nr of nestedRoots) {
    const st = loadCheckoutRails(nr);
    allNestedStates.set(nr, st);
    if (st.active) nestedStates.set(nr, st);
  }
  if (!primaryState.active && nestedStates.size === 0) {
    if (explicitEnforcement === "1") {
      for (const st of allNestedStates.values()) {
        if (st.reason === "no-ticket") fail4("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
        if (st.reason === "no-rails") fail4(`ticket ${st.ticketId} has no rails`);
      }
    }
    if (primaryState.reason === "no-ticket") {
      if (explicitEnforcement === "1") fail4("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
      notice("P4 rail hook inactive: no current ticket selected");
      process.exit(0);
    }
    if (primaryState.reason === "completed") {
      notice(`P4 rail hook inactive: ticket ${primaryState.ticketId} is completed`);
      process.exit(0);
    }
    if (explicitEnforcement === "1") fail4(`ticket ${primaryState.ticketId} has no rails`);
    notice(`P4 rail hook inactive: ticket ${primaryState.ticketId} has no rails`);
    process.exit(0);
  }
  if (hasShellWorkdirConflict(payload, toolCwd)) {
    fail4("shell payload specifies conflicting working directories");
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
        fail4("interactive shell stdin payload cannot be verified during active P4");
      }
      const commandMutating = shellHasMutation(commandText);
      if (!commandMutating && shellIsPositivelyReadOnly(commandText)) {
        if (shellHasWriteOption(commandText)) {
          fail4("read-only shell payload uses an output option; use a structured edit tool or literal path-transparent mutation");
        }
        continue;
      }
      if (!commandMutating) {
        fail4("shell payload is neither a known read-only command nor a path-transparent mutation");
      }
      if (shellHasOpaqueMutation(commandText)) {
        fail4("mutating shell payload uses an opaque command; use a structured edit tool or literal path-transparent mutation");
      }
      shellMutating = true;
      if (shellChangesCwd(commandText)) cwdChangingShellMutation = true;
      if (shellHasExpansion(commandText)) expandingShellMutation = true;
      const commandPaths = /* @__PURE__ */ new Set();
      collectShellPaths(commandText, commandPaths);
      if (commandPaths.size === 0) {
        fail4("mutating shell payload did not include literal editable paths");
      }
      const firstVerb = shellTokens(commandText)[0] ?? "";
      const shellBaseCwd = workdir ? resolve4(toolCwd, workdir) : toolCwd;
      for (const path of commandPaths) {
        resolvedTargets.push({
          raw: path,
          base: shellBaseCwd,
          abs: resolve4(shellBaseCwd, path),
          isShellVerb: path === firstVerb && !looksPathLike(path)
        });
      }
    }
  }
  if (cwdChangingShellMutation) {
    fail4("mutating shell payload changes cwd; use a structured edit tool or project-relative shell target paths");
  }
  if (expandingShellMutation) {
    fail4("mutating shell payload uses shell expansion; use a structured edit tool or literal project-relative shell target paths");
  }
  if (resolvedTargets.length === 0) {
    if (shellTool && !shellMutating && shellInvocations.length > 0 && shellInvocations.every(({ commandText }) => shellIsPositivelyReadOnly(commandText))) {
      notice("shell command has no editable rail targets");
      process.exit(0);
    }
    fail4(shellTool ? "shell payload did not include literal editable paths or a known read-only command" : "active hook payload did not include any editable paths");
  }
  const delegatedRoots = Array.from(nestedRoots).filter(
    (nr) => isPathInside(nr, root) || nestedStates.has(nr)
  );
  const primaryTargets = resolvedTargets.filter(({ abs }) => !delegatedRoots.some((nr) => isPathInside(abs, nr)));
  if (primaryState.active) {
    const primaryPaths = primaryTargets.map(({ raw: raw2, base }) => normalizePath(raw2, base, root));
    const blocked = primaryPaths.filter((path) => primaryState.rails.some((rail) => railMatchesPath(rail, path)));
    if (blocked.length > 0) fail4(`blocked rail edit for ${primaryState.ticketId}: ${blocked.join(", ")}`);
  }
  for (const [nr, st] of allNestedStates.entries()) {
    const nestedTargets = resolvedTargets.filter(({ abs }) => isPathInside(abs, nr));
    if (nestedTargets.length === 0) continue;
    if (st.active) {
      const nestedPaths = nestedTargets.map(({ raw: raw2, base }) => normalizePath(raw2, base, nr));
      const blocked = nestedPaths.filter((path) => st.rails.some((rail) => railMatchesPath(rail, path)));
      if (blocked.length > 0) fail4(`blocked rail edit for ${st.ticketId}: ${blocked.join(", ")}`);
    } else if (explicitEnforcement === "1" && nestedTargets.some((t) => !t.isShellVerb)) {
      if (st.reason === "no-ticket") fail4("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
      if (st.reason === "no-rails") fail4(`ticket ${st.ticketId} has no rails`);
    }
  }
  if (primaryTargets.some((t) => !t.isShellVerb) && !primaryState.active && explicitEnforcement === "1") {
    if (primaryState.reason === "no-ticket") fail4("ADLC_P4_ENFORCEMENT=1 but no active ticket source resolved");
    if (primaryState.reason === "no-rails") fail4(`ticket ${primaryState.ticketId} has no rails`);
  }
  process.exit(0);
}
function isDirectEntry3() {
  if (false) return false;
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath4(import.meta.url)) === realpathSync(resolve4(process.argv[1]));
  } catch {
    return import.meta.url === pathToFileURL4(process.argv[1]).href;
  }
}
var isMain3 = isDirectEntry3();
if (isMain3) {
  main3().catch((err) => {
    fail4(`rails guard errored (${err?.message ?? "unknown"}) \u2014 denying to fail closed`);
  });
}
export {
  MAX_PAYLOAD_DEPTH,
  classifyShellCommand,
  collectPatchPaths,
  collectShellPaths,
  exceedsDepth,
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
