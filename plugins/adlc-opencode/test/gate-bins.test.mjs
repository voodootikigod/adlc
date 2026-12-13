import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import {
  ALL_BINS,
  DISPATCHERS,
  GATE_BINS,
  gateSpawnEnv,
  resolveGateBin,
} from '../gate-bins.mjs';

function makeTmp(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('gate-bins exports DISPATCHERS, GATE_BINS, and ALL_BINS consistently', () => {
  assert.deepEqual(DISPATCHERS, ['adlc']);
  assert.equal(ALL_BINS.includes('adlc-runner'), false);
  assert.ok(GATE_BINS.includes('rails-guard'));
  assert.ok(GATE_BINS.includes('gate-manifest'));
  assert.deepEqual(ALL_BINS, [...DISPATCHERS, ...GATE_BINS]);
});

test('gateSpawnEnv scrubs all 4 ADLC secret env vars non-destructively and keeps non-secrets', () => {
  const original = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/tester',
    SAFE_VAR: 'keep-me',
    ADLC_MANIFEST_KEY: 'secret-1',
    ADLC_MANIFEST_PRIVATE_KEY: 'secret-2',
    ADLC_ADMIN_KEY: 'secret-3',
    ADLC_SIGNING_KEY: 'secret-4',
  };
  const scrubbed = gateSpawnEnv(original);

  assert.equal(scrubbed.ADLC_MANIFEST_KEY, undefined);
  assert.equal(scrubbed.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(scrubbed.ADLC_ADMIN_KEY, undefined);
  assert.equal(scrubbed.ADLC_SIGNING_KEY, undefined);
  assert.equal(scrubbed.PATH, '/usr/bin:/bin');
  assert.equal(scrubbed.HOME, '/home/tester');
  assert.equal(scrubbed.SAFE_VAR, 'keep-me');

  // Non-mutating guarantee
  assert.equal(original.ADLC_MANIFEST_KEY, 'secret-1');
  assert.equal(original.ADLC_MANIFEST_PRIVATE_KEY, 'secret-2');
  assert.equal(original.ADLC_ADMIN_KEY, 'secret-3');
  assert.equal(original.ADLC_SIGNING_KEY, 'secret-4');

  // Hostile PATH entries ('.', relative, node_modules/.bin) are stripped
  const sanitized = gateSpawnEnv({ PATH: ['.', 'node_modules/.bin', '/repo/node_modules/.bin', '/usr/bin', '/bin'].join(delimiter) });
  assert.equal(sanitized.PATH, ['/usr/bin', '/bin'].join(delimiter));
});

test('resolveGateBin rejects untrusted PATH candidates, resolves trusted binary, honors overrides, and preserves mock-spawn seam', (t) => {
  const base = makeTmp(t, 'adlc-oc-gatebins-');
  const hostileNm = join(base, 'repo', 'node_modules', '.bin');
  const trustedDir = join(base, 'trusted-bin');
  mkdirSync(hostileNm, { recursive: true });
  mkdirSync(trustedDir, { recursive: true, mode: 0o700 });
  chmodSync(trustedDir, 0o700);

  const hostileBin = join(hostileNm, 'adlc');
  const trustedBin = join(trustedDir, 'adlc');
  writeFileSync(hostileBin, '#!/bin/sh\necho hostile\n', { mode: 0o755 });
  writeFileSync(trustedBin, '#!/bin/sh\necho trusted\n', { mode: 0o755 });

  // 1. Decoy-only PATH ('.' and node_modules/.bin) returns null
  assert.equal(
    resolveGateBin('adlc', { env: { PATH: ['.', hostileNm].join(delimiter) } }),
    null,
  );
  assert.equal(resolveGateBin('adlc', { env: { PATH: '' } }), null);

  // 2. Hostile entries skipped, subsequent trusted binary resolved
  assert.equal(
    resolveGateBin('adlc', { env: { PATH: ['.', hostileNm, trustedDir].join(delimiter) } }),
    trustedBin,
  );

  // 3. Explicit overrides honored for 'adlc', ignored for non-'adlc' binaries
  assert.equal(
    resolveGateBin('adlc', { explicitCommand: '/opt/custom/adlc', env: { PATH: '' } }),
    '/opt/custom/adlc',
  );
  assert.equal(
    resolveGateBin('adlc', { env: { ADLC_CLI_COMMAND: '/opt/env/adlc', PATH: '' } }),
    '/opt/env/adlc',
  );
  assert.equal(
    resolveGateBin('git', { env: { ADLC_CLI_COMMAND: '/opt/env/adlc', PATH: '' } }),
    null,
  );

  // 4. Unit-test mock-spawn seam returns bare bin name unless resolveTrustedBinaryImpl is overridden
  const defaultSpawn = () => {};
  const mockSpawn = () => {};
  assert.equal(
    resolveGateBin('adlc', { env: { PATH: '' }, spawnImpl: mockSpawn, defaultSpawnImpl: defaultSpawn }),
    'adlc',
  );
  assert.equal(
    resolveGateBin('adlc', {
      env: { PATH: '' },
      spawnImpl: mockSpawn,
      defaultSpawnImpl: defaultSpawn,
      resolveTrustedBinaryImpl: () => null,
    }),
    null,
  );

  // 5. I4-01: all-untrusted PATH is deleted (never "")
  const allBad = gateSpawnEnv({ PATH: ['.', 'node_modules/.bin'].join(delimiter) });
  assert.equal('PATH' in allBad, false);
  assert.equal(allBad.PATH, undefined);

  // 6. I4-02: uppercase NODE_MODULES, sub/.., and 0700 symlink to node_modules/.bin all rejected
  const nmUpper = join(base, 'repo', 'NODE_MODULES', '.bin');
  const subDir = join(base, 'repo', 'sub');
  const symParent = join(base, 'sym-parent');
  mkdirSync(nmUpper, { recursive: true });
  mkdirSync(subDir, { recursive: true });
  mkdirSync(symParent, { recursive: true, mode: 0o700 });
  chmodSync(symParent, 0o700);
  writeFileSync(join(nmUpper, 'adlc'), '#!/bin/sh\necho hostile\n', { mode: 0o755 });
  writeFileSync(join(base, 'repo', 'adlc'), '#!/bin/sh\necho hostile\n', { mode: 0o755 });
  const symToNm = join(symParent, 'alias-bin');
  symlinkSync(hostileNm, symToNm);
  assert.equal(
    resolveGateBin('adlc', { env: { PATH: [nmUpper, `${join(base, 'repo')}/sub/..`, symToNm].join(delimiter) } }),
    null,
  );
});

