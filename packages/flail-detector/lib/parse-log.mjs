// parse-log.mjs — input ingestion for flail-detector.
// Handles both plain-text logs and JSONL logs.
// Returns { lines: string[], bytes: number }

const STRING_KEYS = new Set(['content', 'text', 'message', 'stdout', 'stderr', 'output']);

/**
 * Recursively extract string values from keys: content, text, message in an object.
 * Returns all found string values (depth-first).
 */
function extractStrings(obj, results = []) {
  if (typeof obj === 'string') {
    results.push(obj);
    return results;
  }
  if (!obj || typeof obj !== 'object') return results;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const val = obj[i];
      if (val && typeof val === 'object') {
        extractStrings(val, results);
      }
    }
    return results;
  }
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (STRING_KEYS.has(key)) {
      if (typeof val === 'string') {
        results.push(val);
      } else {
        extractStrings(val, results);
      }
    } else if (val && typeof val === 'object') {
      // Only recurse into non-target keys when the value is an object,
      // never extract bare strings from non-target keys.
      extractStrings(val, results);
    }
  }
  return results;
}

/**
 * Recursively extract tool-use file targets from a parsed JSONL event object.
 *
 * Real Claude Code transcripts carry the written/edited file at a nested
 * `input.file_path` inside a `tool_use` block (Write/Edit/MultiEdit), which
 * typically lives in an assistant message's `content` array. The plain
 * `extractStrings` pass never surfaces these (it only pulls content/text/
 * message string values), so the scope-violation and edit-churn signals —
 * which key off file paths — could never fire on the one format that exists.
 *
 * This walks the whole structure and collects EVERY nested `file_path` string,
 * regardless of the parent container's name. An earlier version only pulled from
 * a fixed set of container keys (`input`, `tool_input`, `parameters`), so a write
 * target under any other shape — `{toolInput:{file_path}}`, `{toolCall:{args:
 * {file_path}}}`, or a future variant — was invisible to `detectScopeViolations`
 * / `detectEditChurn` rather than conservatively surfaced (#114). Failing OPEN on
 * an unrecognized transcript shape — surface, don't silently drop — is the safe
 * direction for an under-detection gate (docs/review-lenses/text-scanning-gates.md).
 * The container-agnostic walk also reaches MultiEdit `edits[]` / `files[]` entries
 * for free, since each element's `file_path` is collected at its own node.
 *
 * Returns an array of file-path strings (one entry per occurrence, so a path
 * edited twice yields two entries — preserving churn counts).
 */
const READ_ONLY_TOOLS = new Set([
  'read',
  'read_file',
  'view_file',
  'grep',
  'grep_search',
  'glob',
  'find_by_name',
  'ls',
  'list_dir',
]);

function extractFileTargets(obj) {
  const results = [];

  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== 'object') return;

    // Skip read-only tool calls (Read, Grep, Glob, LS, etc.) so reading files
    // never triggers edit-churn or write scope-violation signals.
    const toolName = typeof node.name === 'string'
      ? node.name
      : typeof node.tool_name === 'string'
        ? node.tool_name
        : typeof node.tool === 'string'
          ? node.tool
          : null;
    if (toolName && READ_ONLY_TOOLS.has(toolName.toLowerCase())) {
      return;
    }

    // Collect a bare `file_path` at THIS node regardless of the parent key —
    // the documented defensive fallback, now the primary mechanism.
    const fp = node.file_path;
    if (typeof fp === 'string' && fp.length > 0) {
      results.push(fp);
    }

    // Recurse into all object/array children (this reaches nested tool_use
    // blocks and MultiEdit edits[]/files[] items — one push per occurrence).
    for (const key of Object.keys(node)) {
      const val = node[key];
      if (val && typeof val === 'object') {
        walk(val);
      }
    }
  };

  walk(obj);
  return results;
}

/**
 * Try to parse a single line as JSON.
 * Returns the parsed object, or null if parsing fails.
 */
function tryParseJson(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/**
 * Parse a log file content into an array of text lines.
 * If more than half of the non-empty lines parse as JSON objects,
 * treat the file as JSONL and extract string values from content/text/message keys.
 * Otherwise, treat each line as plain text.
 *
 * @param {string} content - Raw file content
 * @returns {{ lines: string[], bytes: number }}
 */
function appendSplitLines(text, lines) {
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 0) lines.push(line);
  }
}

function appendEventLines(obj, lines) {
  for (const fp of extractFileTargets(obj)) {
    lines.push(`Writing ${fp}`);
  }
  for (const text of extractStrings(obj)) {
    appendSplitLines(text, lines);
  }
}

export function parseLog(content) {
  const bytes = Buffer.byteLength(content, 'utf8');
  const trimmed = content.trim();
  if (trimmed.startsWith('[')) {
    const arr = tryParseJson(trimmed);
    if (Array.isArray(arr)) {
      const lines = [];
      for (const item of arr) {
        if (item && typeof item === 'object') {
          appendEventLines(item, lines);
        } else if (typeof item === 'string') {
          appendSplitLines(item, lines);
        }
      }
      return { lines, bytes };
    }
  }

  const rawLines = content.split(/\r?\n/);
  const nonEmpty = rawLines.filter((l) => l.trim().length > 0);

  // Detect JSONL: try to parse each non-empty line; if majority parse, it's JSONL
  const parsed = nonEmpty.map((l) => tryParseJson(l));
  const jsonCount = parsed.filter(Boolean).length;
  const isJsonl = nonEmpty.length > 0 && jsonCount >= nonEmpty.length / 2;

  let lines;
  if (isJsonl) {
    lines = [];
    for (let i = 0; i < nonEmpty.length; i++) {
      const obj = parsed[i];
      if (obj !== null) {
        appendEventLines(obj, lines);
      } else {
        lines.push(nonEmpty[i]);
      }
    }
  } else {
    lines = rawLines;
  }

  return { lines, bytes };
}
