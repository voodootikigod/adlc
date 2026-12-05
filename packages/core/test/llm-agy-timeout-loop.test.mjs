import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROVIDER_MODELS } from '../lib/model-defaults.mjs';
import { CLAUDE_CLI_MODELS, CODEX_CLI_MODELS, sanitizeProviderEnv } from '../lib/cli-providers.mjs';
import { detectProvider, DEFAULT_PROVIDER_MODELS as fromLlm } from '../lib/llm.mjs';

test('DEFAULT_PROVIDER_MODELS aligns API and CLI provider defaults while preserving agy display labels', () => {
  assert.equal(fromLlm, DEFAULT_PROVIDER_MODELS);
  assert.equal(Object.isFrozen(DEFAULT_PROVIDER_MODELS), true);
  assert.equal(CLAUDE_CLI_MODELS, DEFAULT_PROVIDER_MODELS.anthropic);
  assert.equal(CODEX_CLI_MODELS, DEFAULT_PROVIDER_MODELS.openai);
  assert.equal(DEFAULT_PROVIDER_MODELS.anthropic.frontier, 'claude-opus-4-8');
  assert.equal(DEFAULT_PROVIDER_MODELS['claude-cli'].frontier, 'claude-opus-4-8');

  const anthropic = detectProvider({ ANTHROPIC_API_KEY: 'k' }, 'anthropic');
  const claudeCli = detectProvider({ ADLC_CLAUDE_CLI: '1' }, 'claude-cli');
  assert.deepEqual(anthropic.models, claudeCli.models);

  const openai = detectProvider({ OPENAI_API_KEY: 'k' }, 'openai');
  const codexCli = detectProvider({ ADLC_CODEX_CLI: '1' }, 'codex-cli');
  assert.deepEqual(openai.models, codexCli.models);

  const sanitized = sanitizeProviderEnv({
    PATH: '/usr/bin',
    ADLC_MANIFEST_KEY: 'a',
    ADLC_MANIFEST_PRIVATE_KEY: 'b',
    ADLC_SIGNING_KEY: 'c',
    ADLC_ADMIN_KEY: 'd',
    KEEP: 'ok',
  });
  assert.equal(sanitized.ADLC_MANIFEST_KEY, undefined);
  assert.equal(sanitized.ADLC_MANIFEST_PRIVATE_KEY, undefined);
  assert.equal(sanitized.ADLC_SIGNING_KEY, undefined);
  assert.equal(sanitized.ADLC_ADMIN_KEY, undefined);
  assert.equal(sanitized.KEEP, 'ok');
});

test('agySend timeout keeps a bare Node event loop alive without node:test keepalive (Node 18/20/22)', () => {
  const modUrl = new URL('../lib/llm.mjs', import.meta.url).href;
  const script = [
    "import { EventEmitter } from 'node:events';",
    "import { PassThrough } from 'node:stream';",
    `import { complete } from ${JSON.stringify(modUrl)};`,
    'let settled = false;',
    "process.on('beforeExit', () => { if (!settled) { process.stderr.write('PREMATURE_BEFORE_EXIT'); process.exit(42); } });",
    'const mockSpawn = () => {',
    '  const c = new EventEmitter();',
    '  c.stdin = new PassThrough();',
    '  c.stdout = new PassThrough();',
    '  c.stderr = new PassThrough();',
    '  c.kill = () => {};',
    '  return c;',
    '};',
    "try { await complete({ provider: 'agy', tier: 'cheap', prompt: 'hang', timeoutMs: 25 }, { NODE_ENV: 'test', ADLC_AGY: '1', __adlcCliSpawn: mockSpawn }); process.exit(1); }",
    'catch (err) { settled = true; if (!/agy: timed out waiting for response/.test(err.message)) process.exit(2); }',
  ].join('\n');

  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 5000,
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  assert.equal(res.status, 0, `bare event loop exited ${res.status}: ${res.stderr}`);
});

test('agySend clears its timeout timer on clean close so bare Node exits promptly', () => {
  const modUrl = new URL('../lib/llm.mjs', import.meta.url).href;
  const script = [
    "import { EventEmitter } from 'node:events';",
    "import { PassThrough } from 'node:stream';",
    `import { complete } from ${JSON.stringify(modUrl)};`,
    'const mockSpawn = () => {',
    '  const c = new EventEmitter();',
    '  c.stdin = new PassThrough();',
    '  c.stdout = new PassThrough();',
    '  c.stderr = new PassThrough();',
    '  c.kill = () => {};',
    '  setTimeout(() => { c.stdout.end("done\\n"); c.stderr.end(); c.emit("close", 0); }, 5);',
    '  return c;',
    '};',
    "const out = await complete({ provider: 'agy', tier: 'cheap', prompt: 'hi', timeoutMs: 60000 }, { NODE_ENV: 'test', ADLC_AGY: '1', __adlcCliSpawn: mockSpawn });",
    'if (out !== "done") process.exit(3);',
  ].join('\n');

  const start = Date.now();
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 5000,
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  const elapsed = Date.now() - start;
  assert.equal(res.status, 0, `bare close exited ${res.status}: ${res.stderr}`);
  assert.ok(elapsed < 3000, `process hung waiting on uncleaned timer (${elapsed}ms)`);
});
