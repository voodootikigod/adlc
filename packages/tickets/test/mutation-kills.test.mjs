import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalValue, sha256 } from '../lib/canonical.mjs';
import { resolveAnchor } from '../lib/manifest-chain.mjs';
import { generateEd25519KeyPair } from '../lib/manifest-crypto.mjs';
import { writeEd25519EpochCheckpoint } from '../lib/manifest-ed25519-cutover.mjs';
import { verifyManifestForest } from '../lib/manifest-forest.mjs';
import { withManifestLock } from '../lib/manifest-lock.mjs';
import {
  ED25519_EPOCH_CHECKPOINT_GATE,
  ED25519_EPOCH_CHECKPOINT_VERSION,
} from '../lib/manifest-segments.mjs';

const LINEAGE_URL = new URL('../lib/manifest-lineage.mjs', import.meta.url).href;

describe('@adlc/tickets mutation kills', () => {
  it('canonicalValue creates writable object properties', () => {
    const val = canonicalValue({ b: 2, a: 1 });
    val.a = 99;
    assert.equal(val.a, 99);
  });

  it('resolveAnchor rejects null anchor when a root exists', () => {
    const res = resolveAnchor(null, new Map(), true);
    assert.equal(res.ok, false);
  });

  it('verifyManifestForest skips JSON null lines in root cleanly', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tickets-forest-null-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const adlcDir = join(dir, '.adlc');
    mkdirSync(join(adlcDir, 'manifest.d'), { recursive: true });
    writeFileSync(join(adlcDir, 'manifest.d', '.store.json'), JSON.stringify({ format: 'adlc-manifest-segments', version: 1 }));
    writeFileSync(join(adlcDir, 'manifest.jsonl'), 'null\n');

    const res = verifyManifestForest(adlcDir, { requireSignatures: false });
    assert.equal(res.valid, false);
  });

  it('currentBranch runs silently on non-git directories (stderr is empty)', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tickets-nongit-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { currentBranch } from ${JSON.stringify(LINEAGE_URL)}; console.log(JSON.stringify(currentBranch(${JSON.stringify(dir)})));`,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(child.status, 0);
    assert.equal(child.stderr, '');
    assert.equal(child.stdout.trim(), 'null');
  });

  it('withManifestLock allocates valid 4-byte SharedArrayBuffer and retries 400 times by default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickets-lock-'));
    const origWait = Atomics.wait;
    let waitCalls = 0;
    try {
      const target = join(dir, 'manifest.jsonl');
      mkdirSync(`${target}.lock`, { recursive: true });
      Atomics.wait = (arr) => {
        assert.equal(arr.buffer.byteLength, 4);
        waitCalls += 1;
        return 'timed-out';
      };
      assert.throws(() => withManifestLock(target, () => {}), /lock|conflict|held|busy|timeout/i);
      assert.equal(waitCalls, 400);
    } finally {
      Atomics.wait = origWait;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('re-exports Ed25519 epoch checkpoint constants from manifest-segments', () => {
    assert.equal(ED25519_EPOCH_CHECKPOINT_GATE, 'ed25519-epoch-checkpoint');
    assert.equal(ED25519_EPOCH_CHECKPOINT_VERSION, 1);
  });

  it('writes single inline epoch checkpoint below 48KiB and 4 batches at 301 segments', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tickets-cutover-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const { privateKey, publicKey } = generateEd25519KeyPair();
    const ulidChars = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const encodeIdx = (idx) => {
      let n = idx;
      let out = '';
      for (let k = 0; k < 26; k += 1) {
        out = ulidChars[n % 32] + out;
        n = Math.floor(n / 32);
      }
      return out;
    };

    const smallAdlc = join(dir, 'small', '.adlc');
    mkdirSync(join(smallAdlc, 'manifest.d'), { recursive: true });
    writeFileSync(join(smallAdlc, 'admin.pub'), publicKey);
    writeFileSync(join(smallAdlc, 'manifest.d', '.store.json'), JSON.stringify({ format: 'adlc-manifest-segments', version: 1 }));
    writeFileSync(join(smallAdlc, 'manifest.jsonl'), '');
    const seg1 = `${'a'.repeat(40)}-${encodeIdx(1)}.jsonl`;
    writeFileSync(join(smallAdlc, 'manifest.d', seg1), `${JSON.stringify({ seq: 1, anchor: null, gate: 'p1', ts: '2026-01-01T00:00:00.000Z', data: {}, sigVersion: 1, sig: 'a'.repeat(64), prev: null })}\n`);

    const smallRes = writeEd25519EpochCheckpoint(smallAdlc, { key: privateKey });
    assert.equal(smallRes.entries.length, 1);

    const largeAdlc = join(dir, 'large', '.adlc');
    mkdirSync(join(largeAdlc, 'manifest.d'), { recursive: true });
    writeFileSync(join(largeAdlc, 'admin.pub'), publicKey);
    writeFileSync(join(largeAdlc, 'manifest.d', '.store.json'), JSON.stringify({ format: 'adlc-manifest-segments', version: 1 }));
    const rootLine = JSON.stringify({ seq: 1, gate: 'p0', ts: '2026-01-01T00:00:00.000Z', data: {}, sigVersion: 1, sig: 'b'.repeat(64), prev: null });
    writeFileSync(join(largeAdlc, 'manifest.jsonl'), `${rootLine}\n`);
    const rootHash = sha256(rootLine);
    const segPrefix = 'a'.repeat(40);
    for (let i = 1; i <= 301; i += 1) {
      const segName = `${segPrefix}-${encodeIdx(i)}.jsonl`;
      const entry = {
        seq: 1,
        anchor: { segment: 'root', seq: 1, lineHash: rootHash },
        gate: 'p1',
        ts: '2026-01-01T00:00:00.000Z',
        data: { i },
        sigVersion: 1,
        sig: 'c'.repeat(64),
        prev: null,
      };
      writeFileSync(join(largeAdlc, 'manifest.d', segName), `${JSON.stringify(entry)}\n`);
    }

    const largeRes = writeEd25519EpochCheckpoint(largeAdlc, { key: privateKey });
    assert.equal(largeRes.entries.length, 5);
    assert.equal(largeRes.entries[0].data.batchCount, 4);
  });
});
