import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compactManifestSegments, planManifestCompaction } from '../index.mjs';
import { runCompactVerb } from '../lib/maintenance-cli.mjs';
import { repairChain } from '../lib/repair.mjs';

describe('@adlc/gate-manifest mutation kills', () => {
  it('re-exports compactManifestSegments and planManifestCompaction from package root', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-compact-reexport-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(join(adlcDir, 'manifest.d'), { recursive: true });
    writeFileSync(join(adlcDir, 'manifest.d', '.store.json'), JSON.stringify({ format: 'adlc-manifest-segments', version: 1 }));
    writeFileSync(join(adlcDir, 'manifest.jsonl'), '');

    const planned = planManifestCompaction(adlcDir);
    const dry = compactManifestSegments(adlcDir, { dryRun: true });
    assert.equal(planned.applied, false);
    assert.equal(dry.applied, false);
    assert.equal(planned.reason, dry.reason);
  });

  it('runCompactVerb handles undefined --keep-recent and --min-segments flags', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-cli-compact-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(join(adlcDir, 'manifest.d'), { recursive: true });
    writeFileSync(join(adlcDir, 'manifest.d', '.store.json'), JSON.stringify({ format: 'adlc-manifest-segments', version: 1 }));
    writeFileSync(join(adlcDir, 'manifest.jsonl'), '');

    const origLog = console.log;
    const printed = [];
    console.log = (s) => printed.push(String(s));
    try {
      const code = runCompactVerb({ dir: adlcDir, json: true });
      assert.equal(code, 0);
    } finally {
      console.log = origLog;
    }
    const parsed = JSON.parse(printed[0]);
    assert.equal(parsed.applied, false);
  });

  it('repairChain strips reserved sigAlg field when re-chaining entries', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'gm-repair-sigalg-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(adlcDir, { recursive: true });
    const badEntry = {
      seq: 1,
      ts: '2026-01-01T00:00:00.000Z',
      type: 'p1',
      ticket: 'T-1',
      sigAlg: 'legacy-spoof',
      prev: '0'.repeat(64),
    };
    writeFileSync(join(adlcDir, 'manifest.jsonl'), `${JSON.stringify(badEntry)}\n`);

    const res = repairChain({
      dir: adlcDir,
      key: null,
      reason: 'repair reserved sigAlg strip check',
      write: true,
    });
    assert.equal(res.ok, true);
    const lines = readFileSync(join(adlcDir, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(Object.prototype.hasOwnProperty.call(lines[0], 'sigAlg'), false);
  });
});
