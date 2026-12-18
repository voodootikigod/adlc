import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanJsLexemes } from '@adlc/core';
import { generateEd25519KeyPair, signEntryEd25519 } from '@adlc/gate-manifest/lib/sign.mjs';
import { readBaseAdminPublicKey, validateEpochCheckpointEntriesInMemory } from '../lib/ci/manifest-ed25519.mjs';
import { validateSegmentAppendOnly } from '../lib/ci/manifest.mjs';
import { RAILS_GUARD_MAX_BUFFER, runRailFreezeGate } from '../lib/ci/rail-freeze.mjs';
import { isGroupingParenOpen as callSyntaxGroupingParen } from '../lib/js-call-syntax.mjs';
import { isBraceDestructuring } from '../lib/js-context-classify.mjs';
import { isGroupingParenOpen as declHeadersGroupingParen } from '../lib/js-decl-headers.mjs';
import { isLineTermCode } from '../lib/js-lex-helpers.mjs';
import { reconcileLexedJs } from '../lib/js-lex-reconcile.mjs';
import { resolveMethodNameStart } from '../lib/js-method-position.mjs';
import { decodeJsLiteral } from '../lib/js-string-decode.mjs';
import { hasShadowedUndefined } from '../lib/js-suppression-syntax.mjs';
import { buildJsScanContext, findJsCodeSuppression, isTestFile } from '../lib/js-suppressions.mjs';
import { skipTypeArgsBack } from '../lib/js-ts-types.mjs';

const RG_BIN = fileURLToPath(new URL('../bin/rails-guard.mjs', import.meta.url));
const RG_CI_BIN = fileURLToPath(new URL('../bin/rails-guard-ci.mjs', import.meta.url));

const K_SKIP = 'sk' + 'ip';

function checkLines(file, code) {
  const lines = code.split('\n').map((content, idx) => ({ file, lineNo: idx + 1, content }));
  const map = buildJsScanContext(lines, () => code);
  const byLine = map.get(file);
  return lines.map((l) => findJsCodeSuppression({ file, ...byLine.get(l.lineNo) })).filter(Boolean);
}

describe('@adlc/rails-guard mutation kills', () => {
  it('rails-guard-ci --json reports tool=rails-guard-ci on CLI arg error', () => {
    const res = spawnSync(process.execPath, [RG_CI_BIN, '--json', '--unknown-flag-xyz'], { encoding: 'utf8' });
    assert.equal(res.status, 1);
    const body = JSON.parse(res.stdout);
    assert.equal(body.tool, 'rails-guard-ci');
  });

  it('rails-guard --help exits 0 explicitly', () => {
    const res = spawnSync(process.execPath, [RG_BIN, '--help'], { encoding: 'utf8' });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /rails-guard/);
  });

  it('manifest-ed25519 enforces 4096-byte admin.pub cap and HEX64 sha256 validation', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-ed-limits-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    mkdirSync(join(dir, '.adlc'), { recursive: true });
    writeFileSync(join(dir, '.adlc', 'admin.pub'), 'x'.repeat(4097));
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'init'], { cwd: dir });

    const gitFn = (args) => spawnSync('git', args, { cwd: dir, encoding: null });
    const pubRes = readBaseAdminPublicKey((args, _msg, opts) => {
      const r = spawnSync('git', args, { cwd: dir, encoding: opts?.raw ? 'buffer' : 'utf8' });
      return r;
    }, 'HEAD');
    assert.equal(pubRes.status, 'error');
    assert.match(pubRes.reason, /out of bounds/);

    const badBatch = [
      {
        seq: 1,
        gate: 'ed25519-epoch-checkpoint',
        ts: '2026-01-01T00:00:00.000Z',
        data: {
          version: 1,
          reason: 'cutover',
          rootSha256: null,
          rootLines: 0,
          segments: {},
          segmentCount: 1,
          segmentsDigest: 'a'.repeat(64),
          batchCount: 1,
        },
        files: {},
        prev: null,
      },
      {
        seq: 2,
        gate: 'ed25519-epoch-checkpoint-batch',
        ts: '2026-01-01T00:00:01.000Z',
        data: {
          version: 1,
          segmentsDigest: 'a'.repeat(64),
          batchIndex: 0,
          batchCount: 1,
          segments: {
            'seg-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl': { sha256: 'not-hex', lines: 1 },
          },
        },
        files: {},
        prev: '0'.repeat(64),
      },
    ];
    assert.throws(() => validateEpochCheckpointEntriesInMemory({
      entries: badBatch,
      label: 'test',
      headRootBytes: Buffer.alloc(0),
      headSegments: new Map(),
    }), /invalid segment/i);
  });

  it('validateSegmentAppendOnly accepts unsigned pre-Ed25519 segment continuations when publicKey is null', () => {
    const baseLine = JSON.stringify({
      seq: 1,
      anchor: null,
      gate: 'p1',
      ts: '2026-01-01T00:00:00.000Z',
      data: {},
      prev: null,
    }) + '\n';
    const nextLine = JSON.stringify({
      seq: 2,
      gate: 'p2',
      ts: '2026-01-01T00:01:00.000Z',
      data: {},
      prev: null,
    });
    const segName = 'main-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl';
    const baseSegments = new Map([[segName, Buffer.from(baseLine)]]);
    const headSegments = new Map([[segName, Buffer.from(baseLine + nextLine.replace('"prev":null', `"prev":"${execFileSync('node', ['-e', `console.log(require('node:crypto').createHash('sha256').update(${JSON.stringify(baseLine.trim())}).digest('hex'))`], { encoding: 'utf8' }).trim()}"`) + '\n')]]);

    validateSegmentAppendOnly(baseSegments, headSegments, { forestAuth: 'keyless', publicKey: null });
  });

  it('validateSegmentAppendOnly checks keyed sigs only on appended lines, preserving unsigned base lines', () => {
    const baseLine = JSON.stringify({
      seq: 1,
      anchor: null,
      gate: 'p1',
      ts: '2026-01-01T00:00:00.000Z',
      data: {},
      prev: null,
    });
    const nextLine = JSON.stringify({
      seq: 2,
      gate: 'p2',
      ts: '2026-01-01T00:01:00.000Z',
      data: {},
      prev: createHash('sha256').update(baseLine).digest('hex'),
      sig: 'deadbeef',
    });
    const segName = 'main-01ARZ3NDEKTSV4RRFFQ69G5FAV.jsonl';
    const baseSegments = new Map([[segName, Buffer.from(`${baseLine}\n`)]]);
    const headSegments = new Map([[segName, Buffer.from(`${baseLine}\n${nextLine}\n`)]]);

    validateSegmentAppendOnly(baseSegments, headSegments, { forestAuth: 'keyed', publicKey: null });
  });

  it('runRailFreezeGate supports default json=false and >1MiB rails-guard JSON output', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'rg-maxbuf-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    mkdirSync(join(dir, '.adlc'), { recursive: true });

    const rails = Array.from({ length: 400 }, (_, i) => `packages/r${i}/${'a'.repeat(3000)}.mjs`);
    writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({
      version: 1,
      tickets: [{ id: 'T-1', title: 'big rails', rails, scope: ['**'] }],
    }));
    writeFileSync(join(dir, 'src.txt'), 'v1\n');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'base'], { cwd: dir });
    writeFileSync(join(dir, 'src.txt'), 'v2\n');
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'head'], { cwd: dir });

    const noJson = runRailFreezeGate({ cwd: dir, base: 'HEAD~1', env: process.env, stdio: 'pipe' });
    assert.equal(noJson.status, 0);
    assert.equal(Object.prototype.hasOwnProperty.call(noJson, 'railsGuard'), false);

    const bigJson = runRailFreezeGate({ cwd: dir, base: 'HEAD~1', env: process.env, json: true });
    assert.equal(bigJson.status, 0);
    assert.ok(bigJson.railsGuard.railSources.length >= 400);
    assert.strictEqual(RAILS_GUARD_MAX_BUFFER, 64 * 1024 * 1024);
  });

  it('covers JS/TS lexer, destructuring, suppression syntax, and method-position boundaries', () => {
    assert.equal(isLineTermCode(0x20), false);
    assert.equal(decodeJsLiteral('"a\\nb\\rc"'), 'a\nb\rc');
    assert.equal(isTestFile('pkg/test/a.test.mjs'), true);

    assert.equal(resolveMethodNameStart({ mask: 'function () {}' }, 7, true, 0, 'function'), -1);

    const varCode = `for (var { ${K_SKIP}: a } of list) {}`;
    const varCtx = buildJsScanContext([{ file: 'a.test.mjs', lineNo: 1, content: varCode }], () => varCode).get('a.test.mjs').get(1).maskIndex;
    assert.equal(isBraceDestructuring(varCtx, varCode.indexOf('{')), true);
    assert.deepEqual(checkLines('a.test.mjs', varCode), []);

    assert.deepEqual(checkLines('a.test.mjs', `suite.${K_SKIP}('s', () => {});`), [`.${K_SKIP}(`]);
    assert.deepEqual(checkLines('helper.mjs', `suite('s', { ${K_SKIP}: true }, () => {});`), [`{ ${K_SKIP}:`]);
    assert.deepEqual(checkLines('a.test.mjs', `/'/; // c\rx\nit.${K_SKIP}('s', () => {});`), [`.${K_SKIP}(`]);
    const reconciled = reconcileLexedJs('/a/; // c\rx', scanJsLexemes('/a/; // c\rx'));
    assert.equal(reconciled.spans[0].kind, 'regex');

    const undefCode = `import undefined from 'x';\nit('a', { ${K_SKIP}: undefined }, () => {});`;
    const undefCtx = buildJsScanContext(undefCode.split('\n').map((c, i) => ({ file: 'a.test.mjs', lineNo: i + 1, content: c })), () => undefCode);
    const undefInfo = undefCtx.get('a.test.mjs').get(2);
    assert.equal(hasShadowedUndefined(undefInfo.maskIndex, undefInfo.lineStartOffset + 10 + K_SKIP.length), true);
    assert.deepEqual(checkLines('a.test.mjs', undefCode), [`{ ${K_SKIP}:`]);

    const withCode = 'with (a) (b());';
    const withCtx = buildJsScanContext([{ file: 'a.test.mjs', lineNo: 1, content: withCode }], () => withCode).get('a.test.mjs').get(1).maskIndex;
    assert.equal(callSyntaxGroupingParen(withCtx, withCode.indexOf('(b')), true);
    assert.equal(declHeadersGroupingParen(withCtx, withCode.indexOf('(b')), true);

    const tsCode = 'foo<A<B>>()';
    const tsCtx = buildJsScanContext([{ file: 'a.test.ts', lineNo: 1, content: tsCode }], () => tsCode).get('a.test.ts').get(1).maskIndex;
    assert.equal(skipTypeArgsBack(tsCtx, tsCode.lastIndexOf('>')), tsCode.indexOf('<'));

    const bracketSplitCode = `it.${K_SKIP}['call']\n(null, 'x', () => {});`;
    const bracketSplitMap = buildJsScanContext(
      [{ file: 'a.test.mjs', lineNo: 2, content: "(null, 'x', () => {});" }],
      () => bracketSplitCode,
    ).get('a.test.mjs');
    assert.equal(findJsCodeSuppression({ file: 'a.test.mjs', ...bracketSplitMap.get(2) }), `.${K_SKIP}(`);
  });
});
