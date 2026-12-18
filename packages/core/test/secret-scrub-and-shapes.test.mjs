import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import {
  HOOK_SECRET_ENV_VARS,
  scrubHookSecrets,
  scrubHookSecretsInPlace,
} from '../lib/trusted-binary.mjs';
import { assertPublishableFinding } from '../lib/ledger.mjs';
import { redactSecrets } from '../lib/primitives.mjs';
import { maskRemovedSecrets, maskSecretText } from '../lib/diff-mask.mjs';
import { looksLikeRandomSecret } from '../lib/secret-shapes.mjs';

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

test('TOKEN_SEPARATORS splits on = and ; so unquoted 64-hex assignments and random keys are rejected and masked while 40-char SHAs stay exempt', () => {
  const detHex = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
  const sha40 = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b';

  for (const [sample, expectedMasked] of [
    [`key=${detHex}`, 'key=[redacted]'],
    [`k=${detHex};`, 'k=[redacted];'],
    [`foo=${detHex}`, 'foo=[redacted]'],
  ]) {
    assert.equal(looksLikeRandomSecret(sample), true, `looksLikeRandomSecret missed: ${sample}`);
    assert.throws(
      () => assertPublishableFinding({ file: 'a.mjs', desc: `saw ${sample}` }),
      /high-entropy|secret/i,
      `assertPublishableFinding allowed: ${sample}`,
    );
    assert.equal(maskSecretText(sample), expectedMasked, `maskSecretText failed for: ${sample}`);
    const diff = ['diff --git a/a.env b/a.env', '@@ -1,1 +1,0 @@', `-${sample}`].join('\n');
    assert.equal(maskRemovedSecrets(diff).split('\n')[2], `-${expectedMasked}`, `maskRemovedSecrets failed for: ${sample}`);
  }

  for (let i = 0; i < 100; i += 1) {
    const hex = randomBytes(32).toString('hex');
    const line = `hmac_key=${hex}`;
    assert.equal(looksLikeRandomSecret(line), true, `trial ${i}: looksLikeRandomSecret missed hmac_key`);
    assert.throws(
      () => assertPublishableFinding({ file: 'a.mjs', desc: `leaked ${line}` }),
      /high-entropy|secret/i,
      `trial ${i}: assertPublishableFinding allowed hmac_key`,
    );
    const diff = ['diff --git a/a.env b/a.env', '@@ -1,1 +1,0 @@', `-${line}`].join('\n');
    assert.equal(maskRemovedSecrets(diff).split('\n')[2], '-hmac_key=[redacted]', `trial ${i}: maskRemovedSecrets leaked hmac_key`);
  }

  // 40-char git SHAs remain exempt even after = or before ;
  assert.equal(looksLikeRandomSecret(`commit=${sha40};`), false);
  assert.doesNotThrow(() => assertPublishableFinding({ file: 'a.mjs', desc: `commit=${sha40};` }));
  assert.equal(maskSecretText(`commit=${sha40};`), `commit=${sha40};`);

  // Base64 tokens ending in = / == remain detected and masked
  const b64One = 'Ab3Cd5Ef7Gh9Ij1Kl3Mn5Op7Qr9St1Uv3Wx5Yz7A1b3=';
  const b64Two = 'Ab3Cd5Ef7Gh9Ij1Kl3Mn5Op7Qr9St1Uv3Wx5Yz7A1b==';
  assert.equal(looksLikeRandomSecret(`val=${b64One}`), true);
  assert.equal(looksLikeRandomSecret(`val=${b64Two}`), true);
  assert.throws(() => assertPublishableFinding({ file: 'a.mjs', desc: `val=${b64One}` }), /high-entropy|secret/i);
  assert.throws(() => assertPublishableFinding({ file: 'a.mjs', desc: `val=${b64Two}` }), /high-entropy|secret/i);
  assert.equal(maskSecretText(`val=${b64One}`), 'val=[redacted]=');
  assert.equal(maskSecretText(`val=${b64Two}`), 'val=[redacted]==');
  assert.equal(maskSecretText('Authorization: Basic dXNlcjpwYXNzd29yZDEyMw=='), 'Authorization: Basic [redacted]');
  assert.equal(maskSecretText('Authorization: Bearer Ab3Cd5Ef7Gh9Ij1Kl3Mn5Op7Qr=='), 'Authorization: [redacted]');
  assert.equal(maskSecretText('password=dGVzdA=='), 'password=[redacted]');
});

test('secret-shapes redacts standalone and assigned ADLC ed25519-priv keys, preserves benign prose, and stays linear on 50KB-200KB payloads', () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const pkcs8B64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  const standalone = `ed25519-priv:${pkcs8B64}`;
  const padded = 'ed25519-priv:AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/==';
  const urlSafe = 'ed25519-priv:AbCdEfGhIjKlMnOp_QrSt-UvWxYz0123456789=';
  const upper = `ED25519-PRIV:${pkcs8B64}`;

  for (const sample of [standalone, padded, urlSafe, upper]) {
    assert.equal(redactSecrets(`leaked ${sample} end`), 'leaked [REDACTED] end', `redactSecrets missed ${sample}`);
    assert.equal(maskSecretText(`leaked ${sample} end`), 'leaked [redacted] end', `maskSecretText missed ${sample}`);
    assert.throws(
      () => assertPublishableFinding({ file: 'a.mjs', desc: `leaked ${sample}` }),
      /ADLC Ed25519 private key/i,
      `assertPublishableFinding missed ${sample}`,
    );
  }

  // Assignment form matches INLINE_ASSIGNMENT first, preserving env-var name and never leaking value
  const assigned = `ADLC_MANIFEST_PRIVATE_KEY=${standalone}`;
  assert.equal(redactSecrets(assigned), 'ADLC_MANIFEST_PRIVATE_KEY=[REDACTED]');
  assert.ok(!redactSecrets(assigned).includes(pkcs8B64.slice(0, 12)));
  assert.equal(redactSecrets(`ADLC_MANIFEST_PRIVATE_KEY="${standalone}"`), 'ADLC_MANIFEST_PRIVATE_KEY="[REDACTED]"');
  assert.throws(
    () => assertPublishableFinding({ file: 'a.mjs', desc: `saw ${assigned}` }),
    /inline credential/i,
  );

  // Benign near-misses pass untouched
  for (const benign of [
    'ed25519-priv:<base64>',
    'ed25519-priv:short',
    'ed25519-priv:synthetic',
    'ed25519-priv:...',
    'ADLC_MANIFEST_KEY is configured via .env.local',
    'sk-short',
  ]) {
    assert.equal(redactSecrets(benign), benign, `benign sample must stay untouched: ${benign}`);
    assert.equal(maskSecretText(benign), benign, `maskSecretText altered benign sample: ${benign}`);
    assert.doesNotThrow(() => assertPublishableFinding({ file: 'a.mjs', desc: benign }));
  }

  // 50KB-200KB adversarial payloads stay linear (< 500ms)
  for (const [label, payload, expectUnchanged] of [
    ['50KB repeated ed25519-priv:', 'ed25519-priv:'.repeat(4_000), true],
    ['200KB repeated ed25519-priv:', 'ed25519-priv:'.repeat(15_000), true],
    ['200KB 15-char near-miss tokens', 'ed25519-priv:aaaaaaaaaaaaaaa '.repeat(7_000), true],
    ['200KB long key + trailing =', `ed25519-priv:${'A'.repeat(199_900)}====`, false],
  ]) {
    const t0 = performance.now();
    const out = redactSecrets(payload);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
    if (expectUnchanged) {
      assert.equal(out, payload, label);
    } else {
      assert.equal(out, '[REDACTED]==', label);
    }
  }
});

