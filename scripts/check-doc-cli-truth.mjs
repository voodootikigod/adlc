#!/usr/bin/env node
// check-doc-cli-truth.mjs — CI Doc-vs-CLI truth gate.
//
// Statically introspects workspace packages, binaries, `adlc` subcommands,
// reachable per-bin CLI flags, and P6 gate names in linear O(N) time (zero
// subprocesses), then scans living docs/skills/commands to report phantom
// packages, subcommands, flags, deprecated gate names, and unlinked runner bins.
//
// Exit codes: 0 = clean, 2 = doc-vs-CLI drift findings detected, 1 = operational error.

import { existsSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  collectLivingDocs,
  introspectWorkspaceCli,
  safeRead,
} from './lib/doc-cli-introspect.mjs';

export { collectLivingDocs, introspectWorkspaceCli };

const USAGE = `Usage: check-doc-cli-truth.mjs [options]

Scans living documentation against workspace CLI commands and flags.

Options:
  --root <dir>   Repository root to inspect (default: cwd)
  --json         Emit structured JSON output on stdout
  -h, --help     Show this help message and exit
`;

const SHELL_FENCE_LANGS = new Set(['', 'sh', 'bash', 'shell', 'zsh', 'console', 'text']);
const UNLINKED_RUNNER_SCOPE = /^(?:skills\/|plugins\/[^/]+\/(?:commands|command|skills)\/)/;

/** Split one shell snippet into individual commands on unquoted `&&`, `||`, `;`, `|` (stopping at `#`). */
export function splitShellCommands(snippet) {
  const cmds = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < snippet.length; i += 1) {
    const ch = snippet[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < snippet.length) { cur += ch + snippet[i + 1]; i += 1; continue; }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === '#' && (i === 0 || /\s/.test(snippet[i - 1]))) break;
    if ((ch === '&' && snippet[i + 1] === '&') || (ch === '|' && snippet[i + 1] === '|')) {
      if (cur.trim()) cmds.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|') {
      if (cur.trim()) cmds.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) cmds.push(cur.trim());
  return cmds;
}

function stripQuotedArgs(cmd) {
  let out = '';
  let quote = null;
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) { i += 1; continue; }
      if (ch === quote) { quote = null; out += ' "" '; }
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    out += ch;
  }
  return out;
}

function extractCommandSnippets(markdown) {
  const lines = markdown.split(/\r?\n/);
  const snippets = [];
  let inFence = false;
  let fenceShell = false;
  let buf = '';
  let bufStartLine = 0;

  const flushBuf = () => {
    if (buf.trim()) snippets.push({ line: bufStartLine, text: buf.trim() });
    buf = '';
    bufStartLine = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const lineNo = i + 1;
    const fence = /^\s*```([^\s`]*)/.exec(raw);
    if (fence) {
      if (inFence) { flushBuf(); inFence = false; fenceShell = false; }
      else { inFence = true; fenceShell = SHELL_FENCE_LANGS.has(fence[1].toLowerCase()); }
      continue;
    }
    if (inFence) {
      if (!fenceShell) continue;
      if (/\\\s*$/.test(raw)) {
        if (!buf) bufStartLine = lineNo;
        buf += raw.replace(/\\\s*$/, ' ');
      } else {
        if (!buf) bufStartLine = lineNo;
        buf += raw;
        flushBuf();
      }
      continue;
    }
    let pos = 0;
    while (pos < raw.length) {
      const open = raw.indexOf('`', pos);
      if (open === -1) break;
      const close = raw.indexOf('`', open + 1);
      if (close === -1) break;
      const span = raw.slice(open + 1, close).trim();
      if (span) snippets.push({ line: lineNo, text: span });
      pos = close + 1;
    }
  }
  if (inFence) flushBuf();
  return snippets;
}

function extractFlagNames(tokens) {
  const flags = [];
  for (const tok of tokens) {
    if (tok === '--') break;
    if (!tok.startsWith('--') || tok.length <= 2) continue;
    const eq = tok.indexOf('=');
    const name = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
    if (/^[a-z][a-z0-9-]*$/.test(name)) flags.push(name);
  }
  return flags;
}

/** Scan one living doc's text against introspected workspace CLI ground truth. */
export function scanDocText(markdown, rel, truth) {
  const findings = [];
  const add = (line, kind, detail, command) => findings.push({ file: rel, line, kind, detail, command });

  for (const { line, text } of extractCommandSnippets(markdown)) {
    for (const rawCmd of splitShellCommands(text)) {
      const clean = stripQuotedArgs(rawCmd).replace(/^\$\s+/, '').trim();
      if (!clean) continue;
      const tokens = clean.split(/\s+/).filter(Boolean);
      let idx = 0;
      while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx += 1;
      const argv = tokens.slice(idx);
      if (argv.length === 0) continue;

      const head = argv[0];

      // Rule 1: unknown-package (`npx` / `npm i|install|exec` with `@adlc/<pkg>`).
      if (head === 'npx' || (head === 'npm' && ['i', 'install', 'exec'].includes(argv[1]))) {
        for (const tok of argv.slice(1)) {
          const m = /^(@adlc\/[a-z0-9-]+)(?:@.*)?$/.exec(tok);
          if (m && !truth.pkgNames.has(m[1])) {
            add(line, 'unknown-package', `package ${m[1]} does not exist in workspace`, rawCmd);
          }
        }
        continue;
      }

      // Rule 4: deprecated-gate-name (`[adlc] gate-manifest record p6-accept`).
      if (
        truth.requiresP6AcceptancePacket &&
        ((head === 'adlc' && argv[1] === 'gate-manifest' && argv[2] === 'record' && argv[3] === 'p6-accept') ||
          (head === 'gate-manifest' && argv[1] === 'record' && argv[2] === 'p6-accept'))
      ) {
        add(line, 'deprecated-gate-name', 'gate-manifest record uses p6-accept instead of p6-acceptance-packet', rawCmd);
      }

      // Rule 5: unlinked-runner-bin in skills and plugin commands/skills.
      if (
        head === 'adlc-runner' &&
        ['run', 'accept', 'triage', 'simplify'].includes(argv[1]) &&
        UNLINKED_RUNNER_SCOPE.test(rel)
      ) {
        add(line, 'unlinked-runner-bin', `use \`adlc ${argv[1]}\` instead of unlinked \`adlc-runner ${argv[1]}\``, rawCmd);
      }

      // Rule 2 & Rule 3 for `adlc <subcmd> ...`
      if (head === 'adlc') {
        const sub = argv[1];
        if (!sub || sub.startsWith('-') || !/^[a-z][a-z0-9-]*$/.test(sub)) continue;
        const meta = truth.adlcSubcommands.get(sub);
        if (!meta) {
          add(line, 'unknown-adlc-subcommand', `unknown subcommand \`adlc ${sub}\``, rawCmd);
          continue;
        }
        if (meta.bin && !meta.external) {
          for (const flag of extractFlagNames(argv.slice(2))) {
            if (!meta.bin.flags.has(flag)) {
              add(line, 'unknown-flag', `unknown flag --${flag} for \`adlc ${sub}\` (${meta.bin.binName})`, rawCmd);
            }
          }
        }
        continue;
      }

      // Rule 3 for direct workspace bin invocation (`<binName> ... --<flag>`).
      const directBin = truth.bins.get(head);
      if (directBin) {
        for (const flag of extractFlagNames(argv.slice(1))) {
          if (!directBin.flags.has(flag)) {
            add(line, 'unknown-flag', `unknown flag --${flag} for \`${head}\``, rawCmd);
          }
        }
      }
    }
  }
  return findings;
}

/** Run the full doc-vs-CLI truth audit on `root`. */
export function checkDocCliTruth(root = process.cwd()) {
  const resolvedRoot = resolve(root);
  if (!existsSync(resolvedRoot) || !statSync(resolvedRoot).isDirectory()) {
    return { ok: false, exitCode: 1, error: `root directory does not exist: ${resolvedRoot}`, scannedFiles: 0, findings: [] };
  }
  const truth = introspectWorkspaceCli(resolvedRoot);
  const docs = collectLivingDocs(resolvedRoot);
  const findings = [];
  for (const { file, rel } of docs) {
    const content = safeRead(file);
    if (content !== null) findings.push(...scanDocText(content, rel, truth));
  }
  return {
    ok: findings.length === 0,
    exitCode: findings.length === 0 ? 0 : 2,
    error: null,
    root: resolvedRoot,
    scannedFiles: docs.length,
    binCount: truth.bins.size,
    subcommandCount: truth.adlcSubcommands.size,
    findings,
  };
}

export function isDirectEntry(metaUrl = import.meta.url, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try { return realpathSync(fileURLToPath(metaUrl)) === realpathSync(argv1); }
  catch { return metaUrl === pathToFileURL(argv1).href; }
}

function main(argv = process.argv.slice(2)) {
  let root = process.cwd();
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { process.stdout.write(USAGE); return 0; }
    if (a === '--json') { json = true; continue; }
    if (a === '--root') {
      if (i + 1 >= argv.length) { console.error('check-doc-cli-truth: missing value for --root'); return 1; }
      root = argv[++i];
      continue;
    }
    if (a.startsWith('--root=')) { root = a.slice('--root='.length); continue; }
    console.error(`check-doc-cli-truth: unknown option: ${a}`);
    return 1;
  }

  const res = checkDocCliTruth(root);
  if (json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return res.exitCode;
  }
  if (res.error) {
    console.error(`check-doc-cli-truth: ${res.error}`);
    return 1;
  }
  if (res.ok) {
    console.log(`check-doc-cli-truth: ${res.scannedFiles} living doc(s) checked against ${res.binCount} bin(s) / ${res.subcommandCount} subcommand(s), clean.`);
    return 0;
  }
  console.error(`check-doc-cli-truth: ${res.findings.length} doc-vs-CLI drift finding(s):`);
  for (const f of res.findings) {
    console.error(`  ${f.file}:${f.line} [${f.kind}] ${f.detail}`);
  }
  return 2;
}

if (isDirectEntry()) {
  process.exit(main());
}
