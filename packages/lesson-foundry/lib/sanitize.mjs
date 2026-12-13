// sanitize.mjs — YAML frontmatter, artifact path, and Markdown sanitization helpers.
// All control/bidi ranges use explicit \uXXXX escapes (source-hygiene invariant).

const CONTROL_AND_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

const YAML_SPECIAL_RE = /(?:^[-?:,[\]{}#&*!|>'"%@`~\\]|:\s|:$|\s#|^#|[\[\]{}\\"])/;
const YAML_RESERVED_RE =
  /^(?:y|yes|n|no|true|false|on|off|null|~|[+-]?(?:\.inf|\.nan|0x[0-9a-f]+|0o[0-7]+|(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)|---|\.\.\.)$/i;

/**
 * Collapse every line terminator, C0/C1 control byte, and Unicode BiDi override
 * character to a space.
 */
export function oneLine(text) {
  return String(text ?? '').replace(CONTROL_AND_BIDI_RE, ' ');
}

/**
 * Sanitize an artifact stem so it can never traverse directories, start/end
 * with dots, or contain control/bidi bytes.
 */
export function safeArtifactStem(name) {
  const cleaned = oneLine(name)
    .trim()
    .replace(/[\\/]+/g, '-')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('/') || cleaned.includes('\\')) {
    return 'cluster';
  }
  return cleaned;
}

/**
 * Emit a safe single-line YAML 1.2 scalar, JSON-quoting reserved keywords,
 * numbers, special punctuation, and document delimiters.
 */
export function safeFrontmatterScalar(value, fallback = 'pattern') {
  const cleaned = oneLine(value).trim();
  const base = !cleaned || cleaned === '---' || cleaned === '...' ? fallback : cleaned;
  if (
    YAML_SPECIAL_RE.test(base) ||
    YAML_RESERVED_RE.test(base) ||
    base.includes('---') ||
    base.includes('...')
  ) {
    return JSON.stringify(base);
  }
  return base;
}

/**
 * Sanitize untrusted text for inline Markdown interpolation: collapse control
 * and BiDi characters, break backtick/tilde fence runs, and escape angle brackets.
 */
export function sanitizeMarkdownInline(text) {
  return oneLine(text)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/`{3,}/g, (m) => "'".repeat(m.length))
    .replace(/~{3,}/g, (m) => m.split('').join(' '))
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Sanitize a single-line Markdown body paragraph so untrusted text cannot start
 * a fake heading, thematic break, or blockquote.
 */
export function sanitizeMarkdownBlockLine(text) {
  const clean = sanitizeMarkdownInline(text);
  if (/^(?:#{1,6}\s|[-*_]{3,}\s*$|>\s|[-*+]\s)/.test(clean)) {
    return `\\${clean}`;
  }
  return clean;
}

const MAX_REFERENCED_PATH_LEN = 512;
const MAX_REFERENCED_FILES = 3;

/**
 * Validate a repo-relative finding file path suitable for emission as a
 * verifiable skill-rot path claim (no traversal, whitespace, backticks,
 * control/BiDi chars, URL schemes, or Markdown metacharacters).
 */
export function safeReferencedPath(file) {
  if (typeof file !== 'string' || file.length > MAX_REFERENCED_PATH_LEN) return null;
  if (/[^A-Za-z0-9_./-]/.test(file)) return null;
  const hasDotSlash = file.startsWith('./');
  const normalized = hasDotSlash ? file.slice(2) : file;
  const segments = normalized.split('/');
  if (!hasDotSlash && segments.length < 2) return null;
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  const last = segments[segments.length - 1];
  if (!/\.[A-Za-z0-9]{1,10}$/.test(last)) return null;
  if (last.indexOf('.', 1) === -1) return null;
  return file;
}

/**
 * Collect up to MAX_REFERENCED_FILES unique, strictly validated repo-relative
 * file paths from findings so skill-rot can detect when anchored files rot
 * without trusting free-text finding descriptions or LLM-authored rules.
 */
export function collectSafeReferencedPaths(findings) {
  const paths = [];
  const seen = new Set();
  for (const f of findings ?? []) {
    const safePath = safeReferencedPath(f?.file);
    if (safePath && !seen.has(safePath)) {
      seen.add(safePath);
      paths.push(safePath);
      if (paths.length >= MAX_REFERENCED_FILES) break;
    }
  }
  return paths;
}
