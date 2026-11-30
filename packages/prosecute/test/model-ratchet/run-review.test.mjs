// test/run-review.test.mjs — Tests for run-review.mjs.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { existsSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

import {
  isFindingLine,
  parseFindingLine,
  runReviewCmd,
  reviewRunError,
  DEFAULT_FINDINGS_EXIT_CODE,
  parseFindingsFromOutput,
  tokenizeCommand,
  substituteToken,
} from '../../lib/model-ratchet/run-review.mjs';

// ---------------------------------------------------------------------------
// isFindingLine
// ---------------------------------------------------------------------------

describe('isFindingLine', () => {
  it('matches file:lineNo pattern', () => {
    assert.equal(isFindingLine('src/foo.js:42: null pointer'), true);
    assert.equal(isFindingLine('  lib/bar.ts:10: unused var  '), true);
  });

  it('matches bullet lines starting with "- "', () => {
    assert.equal(isFindingLine('- missing error handling'), true);
    assert.equal(isFindingLine('  - indented bullet'), true);
  });

  it('rejects empty lines', () => {
    assert.equal(isFindingLine(''), false);
    assert.equal(isFindingLine('   '), false);
  });

  it('rejects plain info lines', () => {
    assert.equal(isFindingLine('Running analysis...'), false);
    assert.equal(isFindingLine('Done.'), false);
  });
});

// ---------------------------------------------------------------------------
// parseFindingLine
// ---------------------------------------------------------------------------

describe('parseFindingLine', () => {
  it('parses file:lineNo at start', () => {
    const r = parseFindingLine('src/foo.js:42: null pointer', 'src/foo.js');
    assert.equal(r.parsedLine, 42);
    assert.ok(r.desc.includes('null pointer'));
  });

  it('parses bullet line (no location)', () => {
    const r = parseFindingLine('- missing error handling', 'src/x.mjs');
    assert.equal(r.parsedLine, null);
    assert.ok(r.desc.includes('missing error handling'));
  });

  it('parses inline file:lineNo reference', () => {
    const r = parseFindingLine('Issue found at lib/y.ts:7 in loop', 'src/a.mjs');
    assert.ok(r.location !== null);
  });
});

// ---------------------------------------------------------------------------
// parseFindingsFromOutput
// ---------------------------------------------------------------------------

describe('parseFindingsFromOutput', () => {
  it('extracts finding lines from mixed output', () => {
    const stdout = [
      'Analyzing file...',
      'src/auth.js:12: missing null check',
      '- logic error in branch',
      'Summary: 2 issues',
      '',
    ].join('\n');

    const findings = parseFindingsFromOutput(stdout, 'src/auth.js');
    assert.equal(findings.length, 2);
    assert.equal(findings[0].tool, 'model-ratchet');
    assert.equal(findings[0].file, 'src/auth.js');
    assert.equal(findings[0].category, 'ratchet');
    assert.equal(findings[0].severity, 'unknown');
    assert.ok(typeof findings[0].ts === 'string');
  });

  it('returns empty array for no findings', () => {
    const stdout = 'All good.\nDone.\n';
    const findings = parseFindingsFromOutput(stdout, 'src/clean.mjs');
    assert.equal(findings.length, 0);
  });

  it('sets line to null for bullet findings', () => {
    const stdout = '- potential issue\n';
    const findings = parseFindingsFromOutput(stdout, 'src/x.mjs');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].line, null);
  });

  it('sets line number for file:line findings', () => {
    const stdout = 'src/x.mjs:99: bad code\n';
    const findings = parseFindingsFromOutput(stdout, 'src/x.mjs');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].line, 99);
  });
});

// ---------------------------------------------------------------------------
// runReviewCmd — {file} substitution
// ---------------------------------------------------------------------------

describe('runReviewCmd', () => {
  it('substitutes {file} in command', () => {
    // Use a node command that echoes back the arg
    const result = runReviewCmd(`node -e "process.stdout.write('{file}')"`, 'src/foo.mjs');
    assert.equal(result.stdout.trim(), 'src/foo.mjs');
    assert.equal(result.exitCode, 0);
  });

  it('captures stdout correctly', () => {
    const result = runReviewCmd(`node -e "console.log('- finding one')"`, 'any.mjs');
    assert.ok(result.stdout.includes('- finding one'));
  });

  it('reports non-zero exit code', () => {
    const result = runReviewCmd(`node -e "process.exit(1)"`, 'x.mjs');
    assert.equal(result.exitCode, 1);
  });

  it('passes a filename with spaces as ONE literal arg', () => {
    // With shell:false tokenization, the substituted value is a single argv
    // element even though it contains a space.
    const result = runReviewCmd(
      `node -e "process.stdout.write(process.argv[1])" {file}`,
      'src/has space.mjs',
    );
    assert.equal(result.stdout, 'src/has space.mjs');
    assert.equal(result.exitCode, 0);
  });

  it('runs review command in specified cwd', () => {
    const targetDir = resolve(__dirname, '..');
    const result = runReviewCmd(
      `node -e "process.stdout.write(process.cwd())"`,
      'src/foo.mjs',
      targetDir,
    );
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, targetDir);
  });
});

// ---------------------------------------------------------------------------
// tokenizeCommand / substituteToken
// ---------------------------------------------------------------------------

describe('tokenizeCommand', () => {
  it('splits on whitespace', () => {
    assert.deepEqual(tokenizeCommand('node script.mjs {file}'), ['node', 'script.mjs', '{file}']);
  });

  it('keeps quoted segments as one token', () => {
    assert.deepEqual(tokenizeCommand('node -e "a b c" {file}'), ['node', '-e', 'a b c', '{file}']);
  });

  it('throws on an unterminated quote', () => {
    assert.throws(() => tokenizeCommand('node -e "oops'), /Unterminated quote/);
  });
});

describe('substituteToken', () => {
  it('substitutes a bare placeholder token as a literal', () => {
    assert.deepEqual(substituteToken(['cmd', '{file}'], '{file}', '$(touch X)'), ['cmd', '$(touch X)']);
  });

  it('substitutes inside a flag token without splitting', () => {
    assert.deepEqual(
      substituteToken(['cmd', '--file={file}'], '{file}', 'a b.mjs'),
      ['cmd', '--file=a b.mjs'],
    );
  });

  it('prefixes a leading-dash substitution value with ./ to prevent flag injection (#694)', () => {
    assert.deepEqual(substituteToken(['eslint', '{file}'], '{file}', '-c.mjs'), ['eslint', './-c.mjs']);
    assert.deepEqual(substituteToken(['mytool', '--file={file}'], '{file}', '--fix.mjs'), ['mytool', '--file=./--fix.mjs']);
    assert.deepEqual(substituteToken(['eslint', '{file}'], '{file}', 'src/-c.mjs'), ['eslint', 'src/-c.mjs']);
  });

});

// ---------------------------------------------------------------------------
// SECURITY: command injection via malicious filename (regression)
// ---------------------------------------------------------------------------

describe('runReviewCmd — command injection regression', () => {
  it('does NOT execute a shell payload embedded in the filename', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mr-injection-'));
    try {
      const sentinel = join(dir, 'PWNED');
      // A filesystem-derived filename an attacker could commit. If the value is
      // ever handed to /bin/sh, $(touch PWNED) executes and creates the file.
      const maliciousFile = `$(touch ${sentinel}).mjs`;

      // Deterministic, offline review cmd: echo the arg back. The payload must
      // arrive as a LITERAL string, and PWNED must NOT exist afterwards.
      const result = runReviewCmd(
        `node -e "process.stdout.write(process.argv[1])" {file}`,
        maliciousFile,
      );

      assert.equal(
        existsSync(sentinel), false,
        'INJECTION: shell executed $(touch PWNED) from the filename',
      );
      // The untrusted value arrived verbatim as a single literal argument.
      assert.equal(result.stdout, maliciousFile);
      assert.equal(result.exitCode, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does NOT execute a "; touch" payload embedded in the filename', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mr-injection-'));
    try {
      const sentinel = join(dir, 'PWNED');
      const maliciousFile = `x.mjs; touch ${sentinel}`;
      const result = runReviewCmd(
        `node -e "process.stdout.write(process.argv[1])" {file}`,
        maliciousFile,
      );
      assert.equal(existsSync(sentinel), false, 'INJECTION: "; touch" executed');
      assert.equal(result.stdout, maliciousFile);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runReviewCmd / reviewRunError — spawnError and stderr propagation (#695)', () => {
  it('captures spawnError when the review binary does not exist (ENOENT)', () => {
    const result = runReviewCmd('definitely-not-a-real-binary-695 {file}', 'src/foo.mjs');
    assert.equal(result.timedOut, false);
    assert.equal(result.signal, null);
    assert.equal(typeof result.spawnError, 'string');
    assert.match(result.spawnError, /ENOENT/);
    const errMsg = reviewRunError(result, 5000);
    assert.match(errMsg, /review-cmd failed to run: .*ENOENT/);
  });

  it('includes trimmed stderr in reviewRunError when command exits with code 1', () => {
    const errWithStderr = reviewRunError({
      exitCode: 1,
      timedOut: false,
      signal: null,
      spawnError: null,
      stderr: '  fatal: missing API key\n',
    }, 5000);
    assert.equal(errWithStderr, 'review-cmd exited with code 1: fatal: missing API key');

    const errEmptyStderr = reviewRunError({
      exitCode: 1,
      timedOut: false,
      signal: null,
      spawnError: null,
      stderr: '   ',
    }, 5000);
    assert.equal(errEmptyStderr, 'review-cmd exited with code 1');
  });
});

describe('reviewRunError custom findingsExitCode (#693)', () => {
  it('defaults DEFAULT_FINDINGS_EXIT_CODE to 2', () => {
    assert.equal(DEFAULT_FINDINGS_EXIT_CODE, 2);
  });

  it('accepts custom findingsExitCode (e.g. 1 for eslint) and rejects exit 2 as operational error', () => {
    assert.equal(
      reviewRunError({ exitCode: 1, stderr: '', timedOut: false, signal: null }, 5000, 1),
      null
    );
    assert.equal(
      reviewRunError({ exitCode: 0, stderr: '', timedOut: false, signal: null }, 5000, 1),
      null
    );
    assert.match(
      reviewRunError({ exitCode: 2, stderr: 'fatal config error', timedOut: false, signal: null }, 5000, 1),
      /review-cmd exited with code 2: fatal config error/
    );
  });
});
