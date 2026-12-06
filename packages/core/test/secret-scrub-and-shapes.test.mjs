import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOOK_SECRET_ENV_VARS,
  scrubHookSecrets,
  scrubHookSecretsInPlace,
} from '../lib/trusted-binary.mjs';
import { assertPublishableFinding } from '../lib/ledger.mjs';
import { redactSecrets } from '../lib/primitives.mjs';
import { maskSecretText } from '../lib/diff-mask.mjs';

test('HOOK_SECRET_ENV_VARS is frozen and lists all four ADLC signing/admin secret env vars', () => {
  assert.equal(Object.isFrozen(HOOK_SECRET_ENV_VARS), true);
  assert.deepEqual(HOOK_SECRET_ENV_VARS, [
    'ADLC_MANIFEST_KEY',
    'ADLC_MANIFEST_PRIVATE_KEY',
    'ADLC_ADMIN_KEY',
    'ADLC_SIGNING_KEY',
  ]);
});

test('scrubHookSecrets returns a fresh scrubbed copy without mutating the source env', () => {
  const source = {
    PATH: '/usr/bin',
    SAFE_VAR: 'kept',
    ADLC_MANIFEST_KEY: 'hmac-secret-value',
    ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-priv-value',
    ADLC_ADMIN_KEY: 'admin-secret-value',
    ADLC_SIGNING_KEY: 'signing-secret-value',
  };
  const scrubbed = scrubHookSecrets(source);
  assert.notEqual(scrubbed, source);
  assert.deepEqual(scrubbed, { PATH: '/usr/bin', SAFE_VAR: 'kept' });
  // Source env must remain intact
  assert.equal(source.ADLC_MANIFEST_KEY, 'hmac-secret-value');
  assert.equal(source.ADLC_MANIFEST_PRIVATE_KEY, 'ed25519-priv-value');
  assert.equal(source.ADLC_ADMIN_KEY, 'admin-secret-value');
  assert.equal(source.ADLC_SIGNING_KEY, 'signing-secret-value');

  // Custom names list and null/non-object safety
  assert.deepEqual(scrubHookSecrets({ A: '1', B: '2' }, ['A']), { B: '2' });
  assert.deepEqual(scrubHookSecrets(null), {});
});

test('scrubHookSecretsInPlace removes secrets in place and returns removed names', () => {
  const env = {
    PATH: '/usr/bin',
    ADLC_MANIFEST_KEY: 'k1',
    ADLC_MANIFEST_PRIVATE_KEY: 'k2',
    ADLC_SIGNING_KEY: 'k3',
  };
  const removed = scrubHookSecretsInPlace(env);
  assert.deepEqual(removed, ['ADLC_MANIFEST_KEY', 'ADLC_MANIFEST_PRIVATE_KEY', 'ADLC_SIGNING_KEY']);
  assert.deepEqual(env, { PATH: '/usr/bin' });
  assert.deepEqual(scrubHookSecretsInPlace(null), []);
});

test('secret-shapes detects ADLC manifest/private/signing/admin assignments and distinguishes Anthropic sk-ant- keys', () => {
  const antKey = 'sk-ant-api03-abcdefghijklmnopqrstuvwx1234';
  assert.throws(
    () => assertPublishableFinding({ file: 'a.mjs', desc: `leaked ${antKey}` }),
    /Anthropic API key/i,
  );
  const oaiKey = 'sk-proj-abcdefghijklmnopqrstuvwx1234';
  assert.throws(
    () => assertPublishableFinding({ file: 'a.mjs', desc: `leaked ${oaiKey}` }),
    /OpenAI API key/i,
  );

  for (const sample of [
    'ADLC_MANIFEST_KEY=supersecretvalue1234',
    'ADLC_MANIFEST_PRIVATE_KEY=supersecretvalue1234',
    'ADLC_ADMIN_KEY=supersecretvalue1234',
    'ADLC_SIGNING_KEY=supersecretvalue1234',
    'manifest-key: supersecretvalue1234',
    'private_key=supersecretvalue1234',
    'signing-key=supersecretvalue1234',
    'admin_key=supersecretvalue1234',
  ]) {
    assert.throws(
      () => assertPublishableFinding({ file: 'a.mjs', desc: `saw ${sample}` }),
      /inline credential/i,
      `expected inline credential rejection for: ${sample}`,
    );
    const redacted = redactSecrets(sample);
    assert.ok(redacted.includes('[REDACTED]'), `redactSecrets missed: ${sample}`);
    assert.ok(!redacted.includes('supersecretvalue1234'), `redactSecrets leaked value: ${sample}`);
    const masked = maskSecretText(sample);
    assert.ok(masked.includes('[redacted]'), `maskSecretText missed: ${sample}`);
    assert.ok(!masked.includes('supersecretvalue1234'), `maskSecretText leaked value: ${sample}`);
  }

  assert.throws(
    () => assertPublishableFinding({ file: 'a.mjs', desc: 'leaked', ADLC_MANIFEST_KEY: '12345678' }),
    /inline credential/i,
  );
  assert.throws(
    () => assertPublishableFinding({ file: 'a.mjs', desc: 'leaked', api_key: 'abcdefgh' }),
    /inline credential/i,
  );
  assert.doesNotThrow(
    () => assertPublishableFinding({ file: 'a.mjs', desc: 'short value note', token: 'short' }),
  );

  for (const note of [
    'ADLC_MANIFEST_KEY="12345678"',
    'password = "supersecret123"',
    'api_key="sk_test_12345678"',
    '"ADLC_MANIFEST_KEY": "12345678"',
    'ADLC_MANIFEST_PRIVATE_KEY="abcdefghij"',
    'ADLC_ADMIN_KEY="myadminkey99"',
    'ADLC_SIGNING_KEY="mysignkey999"',
  ]) {
    assert.throws(
      () => assertPublishableFinding({ file: 'a.mjs', desc: 'leaked', note }),
      /inline credential/i,
      `expected escaped-quote inline credential rejection for: ${note}`,
    );
  }
});

test('JWT secret pattern detects hyphen-prefixed and short JWTs, ignores mid-identifier matches, and stays linear (<500ms) on 50KB inputs', () => {
  const sampleJwt = ['eyJ', 'hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', '.', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', '.', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join('');
  assert.equal(redactSecrets(`token ${sampleJwt}`), 'token [REDACTED]');
  assert.equal(redactSecrets(`bearer ${sampleJwt}`), '[REDACTED]');
  assert.equal(redactSecrets(`session-${sampleJwt}`), 'session-[REDACTED]');
  assert.equal(redactSecrets(`-${sampleJwt}`), '-[REDACTED]');
  assert.equal(redactSecrets(`x${sampleJwt}`), `x${sampleJwt}`);
  assert.throws(
    () => assertPublishableFinding({ file: 'a.mjs', desc: `saw ${sampleJwt}` }),
    /a JWT/i,
  );

  const shortJwt = ['jwt-', 'eyJ', '0123456789', '.', '0123456789', '.'].join('');
  assert.equal(maskSecretText(shortJwt), 'jwt-[redacted]');
  assert.throws(
    () => assertPublishableFinding({ desc: 'finding', evidence: shortJwt }),
    /a JWT/i,
  );

  for (const [label, payload] of [
    ['50KB repeated eyJ-', 'eyJ-'.repeat(12_500)],
    ['50KB eyJ- prefix with dot and tail', `${'eyJ-'.repeat(64)}.${'a'.repeat(50_000)}`],
  ]) {
    const t0 = performance.now();
    assert.equal(redactSecrets(payload), payload, label);
    const msRedact = performance.now() - t0;
    assert.ok(msRedact < 500, `${label} redactSecrets took ${msRedact.toFixed(1)}ms (expected <500ms)`);

    const t1 = performance.now();
    assert.throws(
      () => assertPublishableFinding({ desc: 'ok', evidence: payload }),
      /too long|size|bytes|characters|limit|4096/i,
      label,
    );
    const msAssert = performance.now() - t1;
    assert.ok(msAssert < 500, `${label} assertPublishableFinding took ${msAssert.toFixed(1)}ms (expected <500ms)`);
  }
});
