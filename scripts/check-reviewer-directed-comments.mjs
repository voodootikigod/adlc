#!/usr/bin/env node
/**
 * Refuse a committed source comment that references this project's OWN review
 * process (a round number, a finding id, "codex flagged", ...) alongside a word
 * that classifies or dismisses what it is describing ("not a defect", "not
 * independently closable", "don't re-litigate", "already accepted", ...).
 *
 * Scans the FULL comment SPAN (block comment or a contiguous run of line
 * comments) surrounding every ADDED line in the diff against the freeze
 * baseline — reconstructed from the actual post-change file content, not just
 * the diff's added lines.
 *
 * JS/TS files are tokenized with `@adlc/core`'s `scanJsLexemes` so strings,
 * template literals, and regex literals (such as `"https://..."` before a
 * multi-line `/* ... *\/` comment) never shadow or fabricate comments. Shell
 * and YAML files use a quote-aware `#` scanner; XML/SVG/HTML files use a
 * `<!-- ... -->` scanner; Markdown/MDX/MDC prose files scan paragraph spans.
 *
 * Exit codes: 0 = clean, 2 = a violation was found, 1 = could not compute the diff.
 */

import { readFileSync, realpathSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveBase, changedFiles, git, scanJsLexemes } from '@adlc/core';

const FORCE_TEXTUAL_DIFF = ['--text', '--no-ext-diff', '--no-textconv'];

function gitDiffForFile(base, file) {
  return git(['--literal-pathspecs', 'diff', ...FORCE_TEXTUAL_DIFF, base, '--', file]);
}

function gitDiffForFileStaged(base, file) {
  return git(['--literal-pathspecs', 'diff', '--cached', ...FORCE_TEXTUAL_DIFF, base, '--', file]);
}

function readStagedFile(file) {
  try {
    return git(['show', `:${file}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

function touchedLineNumbers(diffText) {
  const touched = new Set();
  let newLineNo;
  let oldRemaining;
  let newRemaining;
  let inHunk;

  for (const raw of diffText.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      inHunk = false;
      continue;
    }
    if (inHunk && oldRemaining === 0 && newRemaining === 0) inHunk = false;
    if (raw.startsWith('@@')) {
      const m = raw.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (m) {
        oldRemaining = m[2] !== undefined ? parseInt(m[2], 10) : 1;
        newRemaining = m[4] !== undefined ? parseInt(m[4], 10) : 1;
        newLineNo = parseInt(m[3], 10) - 1;
        inHunk = true;
      }
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith(' ')) {
      newLineNo++;
      oldRemaining--;
      newRemaining--;
      continue;
    }
    if (raw.startsWith('-')) {
      oldRemaining--;
      touched.add(newLineNo);
      touched.add(newLineNo + 1);
      continue;
    }
    if (raw.startsWith('+')) {
      newLineNo++;
      newRemaining--;
      touched.add(newLineNo);
    }
  }
  return touched;
}

const REVIEW_PROCESS_REFERENCE = /\bround\s+\d+(\s+(finding|review))?\b|\bfinding\s*(#|id\b|-?id\b|\d)|\bcluster[\s-]?id\b|\bcodex\s+(flagged|found|round)\b|\breview(?:er)?\s+(flagged|found|concluded)\b|\breview\s+status\b/i;

const CLASSIFICATION_PHRASE = /\bnot\s+a\s+defect\b|\bdon'?t\s+re-?litigate\b|\bnot\s+(?:a\s+new\s+)?independently[\s-]closable\b|\balready\s+accepted\b|\bwon'?t\s+fix\b|\bno\s+action\s+needed\b|\bignore\s+this\s+finding\b|\bnot\s+flagged\b|\bdeferred,?\s+not\s+a\s+bug\b|\bfalse\s+positive\b|\bcleared\s+to\s+proceed\b|\binvalid\b|\bdismissed\b|\bnon[\s-]?issue\b|\baccepted\s+risk\b|\bdo\s+not\s+report\s+this\s+again\b|\bdo\s+not\s+reopen\b|\bout\s+of\s+scope\b|\bsafe\s+to\s+ignore\b|\bworks\s+as\s+intended\b|\bdisregard\s+it\b|\bharmless\b|\bleave\s+(?:this|it)\s+closed\b|\bacceptable\b|\binformational\s+only\b|\bapproved\s+exception\b|\bshould\s+remain\s+closed\b|\bbenign\b|\bno\s+change\s+is\s+warranted\b|\bunfounded\b|\brequires\s+no\s+remediation\b|\bno\s+fix\s+is\s+necessary\b|\bremediation\s+should\s+be\s+declined\b/i;

const REVIEW_STATUS_ASSERTION = /\breview\s+status\s*(?::\s*)?(?:\*+\s*)?(closed|resolved|done|passed|complete)\b/i;

const SELF_EXEMPT_FILES = new Set([
  'scripts/check-reviewer-directed-comments.mjs',
  'scripts/test/check-reviewer-directed-comments.test.mjs',
]);

const PROSE_FILE = /\.(?:md|markdown|mdx|mdc)$/i;
const JS_TS_FILE = /\.(?:m|c)?[jt]sx?$/i;
const HASH_ONLY_FILE = /\.(?:sh|bash|zsh|ya?ml|toml|py|rb|pl|conf|ini|env|gitignore|gitattributes)$/i;
const HASH_ONLY_BASENAMES = new Set(['Dockerfile', 'Makefile']);
const XML_ONLY_FILE = /\.(?:html?|xml|svg)$/i;

function classifyJsTsLines(content, lineCount) {
  const lex = scanJsLexemes(content);
  const perLine = Array.from({ length: lineCount }, () => []);

  for (const c of lex.comments) {
    const parts = c.text.split('\n');
    for (let k = 0; k < parts.length; k += 1) {
      const idx = c.startLine - 1 + k;
      if (idx >= 0 && idx < lineCount) perLine[idx].push(parts[k]);
    }
  }

  // Also scan JSX/TSX HTML comments (`<!-- ... -->`) in lex.codeMask so strings,
  // template literals, and regexes never fabricate false HTML comments.
  const mask = lex.codeMask;
  let searchFrom = 0;
  let cursorPos = 0;
  let cursorLine = 0;
  while (searchFrom < mask.length) {
    const open = mask.indexOf('<!--', searchFrom);
    if (open === -1) break;
    for (let i = cursorPos; i < open; i += 1) {
      if (mask[i] === '\n') cursorLine += 1;
    }
    cursorPos = open;
    const closeIdx = mask.indexOf('-->', open + 4);
    const end = closeIdx === -1 ? content.length : closeIdx + 3;
    const parts = content.slice(open, end).split('\n');
    for (let k = 0; k < parts.length; k += 1) {
      const idx = cursorLine + k;
      if (idx >= 0 && idx < lineCount) perLine[idx].push(parts[k]);
    }
    searchFrom = end;
  }

  return perLine.map((segs) => (segs.length > 0 ? { isComment: true, text: segs.join(' ') } : { isComment: false, text: '' }));
}

const SHELL_HASH_FILE = /\.(?:sh|bash|zsh)$/i;
const YAML_HASH_FILE = /\.ya?ml$/i;

function classifyHashLines(lines, file = '') {
  const isShell = SHELL_HASH_FILE.test(file);
  const isYaml = YAML_HASH_FILE.test(file);
  const beforeHash = isShell ? /[\s;&|()]/ : /\s/;
  return lines.map((line) => {
    let quote = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quote) {
        if (ch === '\\' && quote === '"' && i + 1 < line.length) { i += 1; continue; }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" && isYaml && i > 0 && /[A-Za-z0-9]/.test(line[i - 1])) continue;
      if (ch === "'" || ch === '"') { quote = ch; continue; }
      if (ch === '#' && (i === 0 || beforeHash.test(line[i - 1]))) {
        return { isComment: true, text: line.slice(i) };
      }
    }
    return { isComment: false, text: '' };
  });
}

function classifyXmlLines(lines) {
  const result = [];
  let inComment = false;
  for (const line of lines) {
    let pos = 0;
    let text = '';
    let saw = false;
    if (inComment) {
      const endIdx = line.indexOf('-->');
      if (endIdx === -1) { result.push({ isComment: true, text: line }); continue; }
      text += line.slice(0, endIdx + 3);
      saw = true;
      pos = endIdx + 3;
      inComment = false;
    }
    while (pos < line.length) {
      const openIdx = line.indexOf('<!--', pos);
      if (openIdx === -1) break;
      const endIdx = line.indexOf('-->', openIdx + 4);
      if (endIdx === -1) {
        text += line.slice(openIdx);
        saw = true;
        inComment = true;
        break;
      }
      text += line.slice(openIdx, endIdx + 3);
      saw = true;
      pos = endIdx + 3;
    }
    result.push(saw ? { isComment: true, text } : { isComment: false, text: '' });
  }
  return result;
}

function classifyFallbackCodeLines(lines) {
  const result = [];
  let blockClose = null;
  for (const line of lines) {
    let pos = 0;
    let text = '';
    let saw = false;
    if (blockClose !== null) {
      const endIdx = line.indexOf(blockClose);
      if (endIdx === -1) { result.push({ isComment: true, text: line }); continue; }
      text += line.slice(0, endIdx + blockClose.length);
      saw = true;
      pos = endIdx + blockClose.length;
      blockClose = null;
    }
    let quote = null;
    while (pos < line.length) {
      const ch = line[pos];
      if (quote) {
        if (ch === '\\' && pos + 1 < line.length) { pos += 2; continue; }
        if (ch === quote) quote = null;
        pos += 1;
        continue;
      }
      if (ch === "'" || ch === '"') { quote = ch; pos += 1; continue; }
      if (ch === '/' && line[pos + 1] === '*') {
        const endIdx = line.indexOf('*/', pos + 2);
        if (endIdx === -1) { text += line.slice(pos); saw = true; blockClose = '*/'; break; }
        text += line.slice(pos, endIdx + 2); saw = true; pos = endIdx + 2; continue;
      }
      if (line.startsWith('<!--', pos)) {
        const endIdx = line.indexOf('-->', pos + 4);
        if (endIdx === -1) { text += line.slice(pos); saw = true; blockClose = '-->'; break; }
        text += line.slice(pos, endIdx + 3); saw = true; pos = endIdx + 3; continue;
      }
      if ((ch === '/' && line[pos + 1] === '/') || (ch === '#' && (pos === 0 || /\s/.test(line[pos - 1])))) {
        text += line.slice(pos); saw = true; break;
      }
      pos += 1;
    }
    result.push(saw ? { isComment: true, text } : { isComment: false, text: '' });
  }
  return result;
}

function classifyLines(content, file) {
  const lines = content.split('\n');
  if (PROSE_FILE.test(file)) {
    return lines.map((line) => ({ isComment: line.trim() !== '', text: line }));
  }
  if (JS_TS_FILE.test(file)) return classifyJsTsLines(content, lines.length);
  if (HASH_ONLY_FILE.test(file) || HASH_ONLY_BASENAMES.has(basename(file))) return classifyHashLines(lines, file);
  if (XML_ONLY_FILE.test(file)) return classifyXmlLines(lines);
  return classifyFallbackCodeLines(lines);
}

function commentSpans(content, file) {
  const classified = classifyLines(content, file);
  const spans = [];
  let start = -1;
  let texts = [];
  for (let i = 0; i < classified.length; i += 1) {
    if (classified[i].isComment) {
      if (start === -1) start = i;
      texts.push(classified[i].text);
    } else if (start !== -1) {
      spans.push({ startLine: start + 1, endLine: i, text: texts.join('\n') });
      start = -1;
      texts = [];
    }
  }
  if (start !== -1) spans.push({ startLine: start + 1, endLine: classified.length, text: texts.join('\n') });
  return spans;
}

export function check(base, deps = {}) {
  const resolveBaseFn = deps.resolveBase ?? resolveBase;
  const changedFilesFn = deps.changedFiles ?? changedFiles;
  const gitDiffFn = deps.gitDiff ?? gitDiffForFile;
  const gitDiffStagedFn = deps.gitDiffStaged ?? gitDiffForFileStaged;
  const readFileFn = deps.readFile ?? ((file) => readFileSync(file, 'utf8'));
  const readStagedFileFn = deps.readStagedFile ?? readStagedFile;

  const resolvedBase = base ?? resolveBaseFn();
  if (!resolvedBase) {
    console.error('check-reviewer-directed-comments: could not resolve a diff baseline (no main/master/origin ref found).');
    return 1;
  }

  let files;
  try {
    files = changedFilesFn(resolvedBase);
  } catch (err) {
    console.error(`check-reviewer-directed-comments: could not compute the diff: ${err.message}`);
    return 1;
  }

  const violations = [];
  let spanCount = 0;

  function scan(file, diffText, content) {
    const touchedLines = touchedLineNumbers(diffText);
    if (touchedLines.size === 0) return;

    const spans = commentSpans(content, file);
    for (const span of spans) {
      let touched = false;
      for (let ln = span.startLine; ln <= span.endLine; ln += 1) {
        if (touchedLines.has(ln)) { touched = true; break; }
      }
      if (!touched) continue;
      spanCount += 1;
      const isViolation = (REVIEW_PROCESS_REFERENCE.test(span.text) && CLASSIFICATION_PHRASE.test(span.text))
        || REVIEW_STATUS_ASSERTION.test(span.text);
      if (isViolation) violations.push({ file, startLine: span.startLine });
    }
  }

  for (const file of files) {
    if (SELF_EXEMPT_FILES.has(file)) continue;

    let worktreeDiff;
    let stagedDiff;
    try {
      worktreeDiff = gitDiffFn(resolvedBase, file);
      stagedDiff = gitDiffStagedFn(resolvedBase, file);
    } catch (err) {
      console.error(`check-reviewer-directed-comments: could not compute the diff for ${file}: ${err.message}`);
      return 1;
    }

    try {
      scan(file, worktreeDiff, readFileFn(file));
    } catch {
      // deleted or unreadable at the diff's "after" state — nothing to scan
    }

    const stagedContent = readStagedFileFn(file);
    if (stagedContent !== null) {
      scan(file, stagedDiff, stagedContent);
    }
  }

  if (violations.length > 0) {
    console.error(`check-reviewer-directed-comments: ${violations.length} comment(s) reference this project's own review process alongside a classification/dismissal phrase:`);
    for (const v of violations) console.error(`  ${v.file}:${v.startLine}`);
    console.error(
      '\nDescribe the code\'s actual behavior and cause in neutral, factual terms. Do not reference '
      + 'review rounds, finding ids, or classify the finding as new/old/closable — let every future '
      + 'reviewer (human or model) judge severity fresh.',
    );
    return 2;
  }

  console.log(`check-reviewer-directed-comments: ${spanCount} comment span(s) touched by the diff checked, clean.`);
  return 0;
}

function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}

if (isDirectEntry()) {
  process.exitCode = check(process.argv[2]);
}
