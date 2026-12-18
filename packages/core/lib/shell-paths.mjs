// Pure shell path predicates, patch path extraction, and bounded O(N) token/quoted
// path extraction for non-read-only shell commands.
// Leaf module importing only `tokenizeShellWords` from `./shell-words.mjs`.

import { tokenizeShellWords } from './shell-words.mjs';

export function collectPatchPaths(text, out) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    for (const prefix of ['*** Add File: ', '*** Update File: ', '*** Delete File: ', '*** Move to: ']) {
      if (line.startsWith(prefix)) {
        const path = line.slice(prefix.length).trim();
        if (path) out.add(path);
      }
    }
  }
}

export function looksPathLike(value) {
  return (
    !value.startsWith('-') &&
    !value.includes('=') &&
    /^[A-Za-z0-9_./@+-]+$/.test(value) &&
    (/[/\\]/.test(value) || /\.[A-Za-z0-9]+$/.test(value))
  );
}

export function looksBarePathLike(value) {
  return !value.startsWith('-') && !value.includes('=') && /^[A-Za-z0-9_./@+-]+$/.test(value);
}

export function keyValuePath(value) {
  const match = value.match(/^(?:--?[A-Za-z0-9_-]+|[A-Za-z_][A-Za-z0-9_-]*)=(.+)$/);
  if (!match) return null;
  const path = match[1].replace(/^["']|["']$/g, '');
  return looksPathLike(path) ? path : null;
}

const BARE_KV_KEYS = new Set([
  '--chdir', '--work-tree', '--git-dir', '--directory', '--chroot',
  'GIT_WORK_TREE', 'GIT_DIR', 'CDPATH', '-C', '-D', '-R',
  '--output', '--output-file', '--test-reporter-destination', '--reporter-destination', '--out-file',
]);

function isBareKvKey(key) {
  return (
    BARE_KV_KEYS.has(key) ||
    (key.length >= 3 && '--chdir'.startsWith(key)) ||
    (key.length >= 5 && '--chroot'.startsWith(key))
  );
}

/** Create a hard-budgeted Set wrapper enforcing <= maxBytes total newly emitted path chars. */
export function createBoundedPathSink(out, maxBytes) {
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
    },
  };
}

/** Extract clean, unambiguous quoted and token paths within a linear byte budget. */
export function collectTokenAndQuotedPaths(stripped, out, { maxBytes } = {}) {
  const budget = maxBytes ?? (stripped.length * 2 + 256);
  let emittedBytes = 0;
  const addBounded = (val) => {
    if (!val || out.has(val) || emittedBytes + val.length > budget) return;
    out.add(val);
    emittedBytes += val.length;
  };

  const quotedPathPattern = /["'`]([^"'`\n/\\]*[/\\][^"'`\n]*)["'`]/g;
  let quoted;
  while ((quoted = quotedPathPattern.exec(stripped)) !== null) {
    if (looksPathLike(quoted[1])) addBounded(quoted[1]);
  }

  const seenTokens = new Set();
  for (const token of tokenizeShellWords(stripped, { keepEmpty: false })) {
    if (seenTokens.has(token)) continue;
    seenTokens.add(token);
    const path = keyValuePath(token);
    if (path) {
      addBounded(path);
      continue;
    }
    const eq = token.indexOf('=');
    if (eq > 0 && eq + 1 < token.length) {
      const key = token.slice(0, eq);
      if (isBareKvKey(key)) {
        const rhs = token.slice(eq + 1).replace(/^["']|["']$/g, '');
        if (key === 'CDPATH') {
          for (const entry of rhs.split(':')) {
            if (looksPathLike(entry) || looksBarePathLike(entry)) addBounded(entry);
          }
        } else if (looksPathLike(rhs) || looksBarePathLike(rhs)) {
          addBounded(rhs);
        }
      }
      continue;
    }
    if (looksPathLike(token) || looksBarePathLike(token)) addBounded(token);
  }
}
