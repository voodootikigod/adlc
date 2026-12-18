import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mutate } from '@adlc/core';
import { gitRepo } from '@adlc/core/test-kit';
import { selectPlants } from '../lib/targets.mjs';
import { VALID_TIERS, buildPromptOnlySample } from '../lib/cli-helpers.mjs';
import { checkProviderIndependence, resolveEffectiveProvider } from '../lib/judge.mjs';

const BIN = resolve(fileURLToPath(import.meta.url), '../../bin/review-calibration.mjs');

describe('selectPlants: balanced (operator, file) round-robin', () => {
  it('never starves smaller files when an earlier file has many mutants', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'calib-rr-skew-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'src'), { recursive: true });

    const bigLines = [];
    for (let i = 0; i < 15; i++) {
      bigLines.push(`export function f${i}(a, b) { return a > b && a !== ${i}; }`);
    }
    writeFileSync(join(dir, 'src/fileA.mjs'), bigLines.join('\n') + '\n');
    writeFileSync(
      join(dir, 'src/fileB.mjs'),
      'export function g1(a, b) { return a > b && a !== 0; }\n' +
      'export function g2(a, b) { return a < b || a === 1; }\n',
    );

    const plants = selectPlants(['src/fileA.mjs', 'src/fileB.mjs'], dir, 4, mutate.generateMutants);
    assert.equal(plants.length, 4);
    const files = new Set(plants.map((p) => p.file));
    const ops = new Set(plants.map((p) => p.operator));
    assert.equal(files.size, 2, 'must select from both fileA and fileB');
    assert.ok(ops.size >= 2, 'must preserve operator diversity');
  });

  it('rotates strictly across files for a single operator', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'calib-rr-single-op-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const f of ['a.mjs', 'b.mjs', 'c.mjs']) {
      writeFileSync(join(dir, f), 'const x = 1;\n');
    }
    const stubGenerate = () => [
      { line: 1, operator: 'relational', original: 'a > b', mutated: 'a >= b' },
      { line: 2, operator: 'relational', original: 'c > d', mutated: 'c >= d' },
    ];
    const plants = selectPlants(['a.mjs', 'b.mjs', 'c.mjs'], dir, 6, stubGenerate);
    assert.deepEqual(
      plants.map((p) => p.file),
      ['a.mjs', 'b.mjs', 'c.mjs', 'a.mjs', 'b.mjs', 'c.mjs'],
    );
  });

  it('covers both operators and both files even when maxPlants = 2', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'calib-rr-2x2-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'a.mjs'), 'x\n');
    writeFileSync(join(dir, 'b.mjs'), 'y\n');
    const stubGenerate = () => [
      { line: 1, operator: 'op1', original: 'a', mutated: 'b' },
      { line: 2, operator: 'op2', original: 'c', mutated: 'd' },
    ];
    const plants = selectPlants(['a.mjs', 'b.mjs'], dir, 2, stubGenerate);
    assert.equal(plants.length, 2);
    assert.deepEqual(new Set(plants.map((p) => p.operator)), new Set(['op1', 'op2']));
    assert.deepEqual(new Set(plants.map((p) => p.file)), new Set(['a.mjs', 'b.mjs']));
  });

  it('returns exactly 1 plant when maxPlants = 1 and [] when maxPlants <= 0 or non-finite', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'calib-rr-max1-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'a.mjs'), 'export const x = 1;\n');
    const stubGenerate = () => [
      { line: 1, operator: 'op1', original: 'a', mutated: 'b' },
      { line: 1, operator: 'op2', original: 'c', mutated: 'd' },
    ];
    const one = selectPlants(['a.mjs'], dir, 1, stubGenerate);
    assert.equal(one.length, 1);
    assert.equal(one[0].file, 'a.mjs');
    assert.deepEqual(selectPlants(['a.mjs'], dir, 0, stubGenerate), []);
    assert.deepEqual(selectPlants(['a.mjs'], dir, -1, stubGenerate), []);
    assert.deepEqual(selectPlants(['a.mjs'], dir, Number.NaN, stubGenerate), []);
    assert.deepEqual(selectPlants(['a.mjs'], dir, Number.POSITIVE_INFINITY, stubGenerate), []);
  });
});

describe('cli-helpers.mjs: VALID_TIERS includes frontier and CLI accepts --tier frontier', () => {
  it('accepts cheap, mid, and frontier tiers and rejects unknown tiers', () => {
    assert.deepEqual(VALID_TIERS, ['cheap', 'mid', 'frontier']);
    assert.ok(VALID_TIERS.includes('frontier'));
    const sample = buildPromptOnlySample();
    assert.equal(sample.placeholderPlant.line, 42);
    assert.equal(sample.placeholderFinding.line, 42);

    const ok = spawnSync(
      process.execPath,
      [BIN, '--tier', 'frontier', '--prompt-only'],
      {
        encoding: 'utf8',
        env: { ...process.env, ADLC_MANIFEST_KEY: '', ADLC_MANIFEST_PRIVATE_KEY: '' },
      },
    );
    assert.equal(ok.status, 0, `expected --tier frontier --prompt-only to exit 0, got ${ok.status}: ${ok.stderr}`);
    assert.match(ok.stdout, /src\/example\.mjs/);

    const bad = spawnSync(
      process.execPath,
      [BIN, '--tier', 'unknown-tier', '--prompt-only'],
      {
        encoding: 'utf8',
        env: { ...process.env, ADLC_MANIFEST_KEY: '', ADLC_MANIFEST_PRIVATE_KEY: '' },
      },
    );
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /cheap\|mid\|frontier/);
  });
});

describe('bin/review-calibration.mjs: stdout-only JSON parsing', () => {
  function setupRepoWithPlant(t) {
    const repo = gitRepo(t, { prefix: 'calib-stdout-' });
    const scratch = mkdtempSync(join(tmpdir(), 'calib-stdout-aux-'));
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    mkdirSync(join(repo.dir, 'src'), { recursive: true });
    writeFileSync(
      join(repo.dir, 'src/math.mjs'),
      'export function gt(a, b) {\n  return a > b;\n}\n',
    );
    repo.git('add', '-A');
    repo.git('commit', '-m', 'init');
    const plantsFile = join(scratch, 'plants.json');
    writeFileSync(plantsFile, JSON.stringify([
      {
        file: 'src/math.mjs',
        line: 2,
        original: '  return a > b;',
        mutated: '  return a < b;',
        category: 'relational',
        defect: 'comparison inverted from greater-than to less-than',
      },
    ]));
    return { dir: repo.dir, scratch, plantsFile };
  }

  it('parses structured stdout findings cleanly despite noisy braces and file:line logs on stderr', (t) => {
    const { dir, scratch, plantsFile } = setupRepoWithPlant(t);
    const reviewer = join(scratch, 'noisy-reviewer.mjs');
    writeFileSync(
      reviewer,
      `console.error('warning: {bad: json} at src/math.mjs:2 [retry] src/fake.mjs:99');\n` +
      `console.log(JSON.stringify({ findings: [{ file: 'src/math.mjs', line_start: 2, title: 'comparison inverted', body: 'greater-than changed to less-than' }] }));\n`,
    );

    const res = spawnSync(
      process.execPath,
      [
        BIN,
        '--review-cmd', `${process.execPath} ${reviewer}`,
        '--plants-file', plantsFile,
        '--min-plants', '1',
        '--min-recall', '1',
        '--min-precision', '1',
        '--scorer', 'string',
        '--json',
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, ADLC_MANIFEST_KEY: '', ADLC_MANIFEST_PRIVATE_KEY: '' },
      },
    );

    assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.recall, 1);
    assert.equal(report.precision, 1);
    assert.equal(report.caught, 1);
    assert.equal(report.falsePositives, 0);
  });

  it('never leaks stderr file:line text into findings when stdout reports zero findings', (t) => {
    const { dir, scratch, plantsFile } = setupRepoWithPlant(t);
    const reviewer = join(scratch, 'stderr-only.mjs');
    writeFileSync(
      reviewer,
      `console.error('src/math.mjs:2 comparison inverted from greater-than to less-than');\n` +
      `console.log(JSON.stringify({ findings: [] }));\n`,
    );

    const res = spawnSync(
      process.execPath,
      [
        BIN,
        '--review-cmd', `${process.execPath} ${reviewer}`,
        '--plants-file', plantsFile,
        '--min-plants', '1',
        '--min-recall', '0.5',
        '--scorer', 'string',
        '--json',
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, ADLC_MANIFEST_KEY: '', ADLC_MANIFEST_PRIVATE_KEY: '' },
      },
    );

    assert.equal(res.status, 2, `expected gate fail (exit 2), got ${res.status}: ${res.stderr}`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.recall, 0);
    assert.equal(report.caught, 0);
  });
});

describe('judge.mjs: unified @adlc/core provider-family normalization', () => {
  it('normalizes gateway/model slugs and vendor aliases across families', () => {
    assert.equal(checkProviderIndependence('anthropic/claude-sonnet-4-6', 'anthropic').same, true);
    assert.equal(checkProviderIndependence('vertex/claude-opus-4-6', 'claude-cli').same, true);
    assert.equal(checkProviderIndependence('openai/gpt-5.1', 'codex-cli').same, true);
    assert.equal(checkProviderIndependence('gemini-2.5-flash', 'google').same, true);
    assert.equal(checkProviderIndependence('agy/claude-sonnet-4-6', 'anthropic').same, true);
    assert.equal(checkProviderIndependence('agy/gemini-3.5-flash', 'anthropic').same, false);
    assert.equal(checkProviderIndependence('agy/gemini-3.5-flash', 'google').same, true);
  });

  it('fails closed on bare multi-family routers (agy, antigravity, jetski)', () => {
    for (const bare of ['agy', 'antigravity', 'jetski']) {
      for (const target of ['anthropic', 'google', 'openai']) {
        const res = checkProviderIndependence(bare, target);
        assert.equal(res.same, true, `${bare} vs ${target} must fail closed`);
        assert.equal(res.ambiguous, true, `${bare} vs ${target} must report ambiguous`);
      }
    }
  });

  it('CLI --review-provider agy --strict fails gate (exit 2) with independence/multi-family message', (t) => {
    const repo = gitRepo(t, { prefix: 'calib-agy-strict-' });
    writeFileSync(join(repo.dir, 'index.mjs'), 'export const x = 1;\n');
    repo.git('add', '-A');
    repo.git('commit', '-m', 'init');

    const res = spawnSync(
      process.execPath,
      [
        BIN,
        '--review-cmd', 'echo ok',
        '--review-provider', 'agy',
        '--strict',
      ],
      {
        cwd: repo.dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          ANTHROPIC_API_KEY: 'test-key-not-called',
          OPENAI_API_KEY: '',
          GEMINI_API_KEY: '',
          ADLC_PROVIDER: 'anthropic',
          ADLC_MANIFEST_KEY: '',
          ADLC_MANIFEST_PRIVATE_KEY: '',
        },
      },
    );

    assert.equal(res.status, 2, `expected exit 2, got ${res.status}: ${res.stderr}`);
    assert.match(res.stderr, /independence/i);
    assert.match(res.stderr, /same model family/i);
  });

  it('resolveEffectiveProvider resolves canonical google/anthropic/openai families and falls back on unknown', () => {
    const agy = {
      name: 'agy',
      models: {
        cheap: 'Gemini 3.5 Flash (Medium)',
        mid: 'Claude Sonnet 4.6 (Thinking)',
        frontier: 'Claude Opus 4.6 (Thinking)',
      },
    };
    assert.equal(resolveEffectiveProvider(agy, 'cheap', {}), 'google');
    assert.equal(resolveEffectiveProvider(agy, 'mid', {}), 'anthropic');
    assert.equal(resolveEffectiveProvider(agy, 'frontier', {}), 'anthropic');
    assert.equal(resolveEffectiveProvider(agy, 'mid', { ADLC_MODEL_MID: 'gpt-5.4' }), 'openai');
    assert.equal(resolveEffectiveProvider(agy, 'mid', { ADLC_MODEL_MID: 'mystery-model-9000' }), 'agy');
  });
});
