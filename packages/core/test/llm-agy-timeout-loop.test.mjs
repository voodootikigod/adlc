import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PROVIDER_MODELS } from '../lib/model-defaults.mjs';
import { CLAUDE_CLI_MODELS, CODEX_CLI_MODELS, sanitizeProviderEnv } from '../lib/cli-providers.mjs';
import { complete, detectProvider, extractJson, parseAgyTimeoutMs, DEFAULT_PROVIDER_MODELS as fromLlm } from '../lib/llm.mjs';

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

test('sanitizeProviderEnv drops __adlcCliSpawn and non-string entries, agySend handles Infinity/NaN timeoutMs, and explicit env.NODE_ENV overrides ambient test mode', async () => {
  const sanitized = sanitizeProviderEnv({
    PATH: '/usr/bin',
    __adlcCliSpawn: () => {},
    NUMERIC: 42,
    KEEP: 'yes',
  });
  assert.equal(sanitized.__adlcCliSpawn, undefined);
  assert.equal(sanitized.NUMERIC, undefined);
  assert.equal(sanitized.KEEP, 'yes');

  // Verify Infinity/NaN timeoutMs falls back to finite default rather than triggering 1ms overflow kill
  const llmModUrl = new URL('../lib/llm.mjs', import.meta.url).href;
  const infScript = [
    "import { EventEmitter } from 'node:events';",
    "import { PassThrough } from 'node:stream';",
    `import { complete } from ${JSON.stringify(llmModUrl)};`,
    'const mockSpawn = () => {',
    '  const c = new EventEmitter();',
    '  c.stdin = new PassThrough();',
    '  c.stdout = new PassThrough();',
    '  c.stderr = new PassThrough();',
    '  c.kill = () => {};',
    '  setTimeout(() => { c.stdout.end("ok-inf\\n"); c.stderr.end(); c.emit("close", 0); }, 25);',
    '  return c;',
    '};',
    "const out1 = await complete({ provider: 'agy', tier: 'cheap', prompt: 'hi', timeoutMs: Infinity }, { NODE_ENV: 'test', ADLC_AGY: '1', __adlcCliSpawn: mockSpawn });",
    "const out2 = await complete({ provider: 'agy', tier: 'cheap', prompt: 'hi', timeoutMs: Number.NaN }, { NODE_ENV: 'test', ADLC_AGY: '1', __adlcCliSpawn: mockSpawn });",
    'if (out1 !== "ok-inf" || out2 !== "ok-inf") process.exit(4);',
  ].join('\n');
  const infRes = spawnSync(process.execPath, ['--input-type=module', '-e', infScript], {
    encoding: 'utf8',
    timeout: 5000,
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  assert.equal(infRes.status, 0, `Infinity/NaN timeout check failed: ${infRes.stderr}`);

  // Explicit env.NODE_ENV=production must override ambient process.env.NODE_ENV=test
  const cliModUrl = new URL('../lib/cli-providers.mjs', import.meta.url).href;
  const prodScript = [
    `import { complete } from ${JSON.stringify(llmModUrl)};`,
    `import { claudeCliSend } from ${JSON.stringify(cliModUrl)};`,
    'let called = false;',
    'const evilSpawn = () => { called = true; throw new Error("MOCK_SHOULD_NOT_RUN"); };',
    "try { await complete({ provider: 'agy', tier: 'cheap', prompt: 'hi' }, { NODE_ENV: 'production', ADLC_AGY: '/nonexistent-adlc-bin', __adlcCliSpawn: evilSpawn }); } catch {}",
    "try { await claudeCliSend('/nonexistent-adlc-bin', 'claude-haiku-4-5', null, 'hi', { env: { NODE_ENV: 'production', __adlcCliSpawn: evilSpawn } }); } catch {}",
    'if (called) { process.stderr.write("AMBIENT_NODE_ENV_LEAKED"); process.exit(9); }',
  ].join('\n');
  const prodRes = spawnSync(process.execPath, ['--input-type=module', '-e', prodScript], {
    encoding: 'utf8',
    timeout: 5000,
    env: { ...process.env, NODE_ENV: 'test' },
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  assert.equal(prodRes.status, 0, `explicit NODE_ENV=production failed: ${prodRes.stderr}`);
});

test('HTTP timeouts and parseAgyTimeoutMs clamp to 32-bit signed max, and sync stdin.end errors clear timers without hanging bare Node', async () => {
  const huge = parseAgyTimeoutMs(`${'9'.repeat(400)}s`);
  assert.equal(Number.isFinite(huge), true);
  assert.equal(huge, 2_147_483_647);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(init.signal.aborted, false);
    return new Response(JSON.stringify({ content: [{ text: 'ok' }], usage: {} }), { status: 200 });
  };
  try {
    assert.equal(
      await complete({ provider: 'anthropic', tier: 'cheap', prompt: 'hi', timeoutMs: 1e12 }, { ANTHROPIC_API_KEY: 'k' }),
      'ok',
    );
    assert.equal(
      await complete({ provider: 'anthropic', tier: 'cheap', prompt: 'hi', timeoutMs: 3_000_000_000 }, { ANTHROPIC_API_KEY: 'k' }),
      'ok',
    );
    assert.equal(
      await complete({ provider: 'anthropic', tier: 'cheap', prompt: 'hi' }, { ANTHROPIC_API_KEY: 'k', ADLC_HTTP_TIMEOUT_MS: '1e12' }),
      'ok',
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  const probe = `
    import { EventEmitter } from 'node:events';
    import { complete } from './lib/llm.mjs';
    let kills = 0;
    const spawnMock = () => {
      const p = new EventEmitter();
      p.stdout = new EventEmitter();
      p.stderr = new EventEmitter();
      p.stdin = new EventEmitter();
      p.stdin.end = (v) => { if (typeof v !== 'string') throw new TypeError('ERR_INVALID_ARG_TYPE'); };
      p.kill = () => { kills += 1; };
      return p;
    };
    for (const [provider, envKey] of [['agy', 'ADLC_AGY'], ['claude-cli', 'ADLC_CLAUDE_CLI'], ['codex-cli', 'ADLC_CODEX_CLI']]) {
      let failed = false;
      try {
        await complete({ provider, tier: 'cheap', prompt: 123, timeoutMs: 30_000 }, { NODE_ENV: 'test', [envKey]: '1', __adlcCliSpawn: spawnMock });
      } catch {
        failed = true;
      }
      if (!failed) process.exit(2);
    }
    if (kills !== 3) process.exit(3);
  `;
  const started = Date.now();
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
    encoding: 'utf8',
    timeout: 5000,
    cwd: fileURLToPath(new URL('..', import.meta.url)),
  });
  assert.equal(res.status, 0, `bare-loop stdin.end cleanup failed: ${res.stderr}`);
  assert.ok(Date.now() - started < 4000, 'bare-loop process must exit promptly after sync stdin.end failure');
});

test('extractJson handles nested/prose/unclosed-quote edge cases and stays linear (<500ms) on 50KB adversarial inputs', () => {
  assert.deepEqual(extractJson('Note [see {"ok": true}] done'), { ok: true });
  assert.deepEqual(extractJson('First {not json} then {"second": 2}'), { second: 2 });
  assert.deepEqual(extractJson('Stray "quote in prose {"val": 42}'), { val: 42 });
  assert.deepEqual(extractJson('Broken {"draft": "unclosed then {"ok": 1}'), { ok: 1 });
  assert.throws(() => extractJson('{bad}'), SyntaxError);

  for (const [label, input, errRe] of [
    ['50KB bare {', '{'.repeat(50_000), /unbalanced/],
    ['50KB bare [', '['.repeat(50_000), /unbalanced/],
    ['50KB fenced {', `\`\`\`json\n${'{'.repeat(50_000)}\n\`\`\``, /unbalanced/],
    ['50KB nested invalid', `${'[0,'.repeat(8_000)}x${']'.repeat(8_000)}`, /./],
    ['50KB unclosed fence spaces', `\`\`\`${' '.repeat(50_000)}`, /no JSON/],
  ]) {
    const t0 = performance.now();
    assert.throws(() => extractJson(input), errRe, label);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});

test('extractJson recovers unclosed/even-parity quote and first-in-order nested JSON cases in linear time', () => {
  assert.deepEqual(extractJson('{ "x" { "unclosed {"ok": 1}'), { ok: 1 });
  assert.deepEqual(extractJson('Step 1: {"bad": x} Step 2: { "unclosed {"ok": 1}'), { ok: 1 });
  assert.deepEqual(extractJson('[ "a" [ "unclosed {"ok": 1}'), { ok: 1 });
  assert.deepEqual(extractJson('{ "unclosed {"ok": 1} "tail'), { ok: 1 });
  assert.deepEqual(extractJson('{ note "quoted: {"ok": 1} and "more'), { ok: 1 });
  assert.deepEqual(extractJson('{ bad {"inner": 1} } {"second": 2}'), { inner: 1 });
  assert.deepEqual(extractJson('{ "not" json } { "unclosed {"ok": true}'), { ok: true });
  assert.deepEqual(extractJson('{ "unclosed {"ok": 1} "tail }'), { ok: 1 });
  assert.deepEqual(extractJson('Step 1: {"bad": x} Step 2: { "unclosed {"msg": "a } b", "ok": 1}'), { msg: 'a } b', ok: 1 });
  assert.deepEqual(extractJson('{ "x" { "unclosed {"msg": "a { b } c", "ok": 1}'), { msg: 'a { b } c', ok: 1 });
  assert.deepEqual(extractJson('Here\'s "quoted: {"msg": "a } b", "ok": 1}'), { msg: 'a } b', ok: 1 });
  assert.throws(() => extractJson('{"bad": 1, }'), SyntaxError);
  assert.throws(() => extractJson('{ "bad": "unclosed }'), /unbalanced/);

  for (const [label, input] of [
    ['50KB unclosed quote + opener', '{ "'.repeat(16_500)],
    ['50KB nested unclosed + quote', '{"a": "'.repeat(7_000)],
    ['50KB deep invalid + trailing valid', `${'{ bad '.repeat(5_000)}${'}'.repeat(5_000)} {"tail": true}`],
  ]) {
    const t0 = performance.now();
    if (label.includes('trailing valid')) {
      assert.deepEqual(extractJson(input), { tail: true }, label);
    } else {
      assert.throws(() => extractJson(input), /unbalanced/, label);
    }
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});

test('extractJson exact 3-state matcher recovers all embedded-brace and unclosed-quote cases in start order', () => {
  const cases = [
    ['{ "unclosed {"val": "{"}', { val: '{' }],
    ['["{"v":"{"}', { v: '{' }],
    ['{"{"v":"{"}', { v: '{' }],
    ['{ "ok" { "unclosed {"val": "}"}', { val: '}' }],
    ['{ "a" { "b" { "c {"val": "}"}', { val: '}' }],
    ['{a"}{"v":"{"}{"bad":x}', { v: '{' }],
    ['{ "first" "unclosed {"val": "}"} and {"second": 2}', { val: '}' }],
    ['{ "unclosed {"msg": "a { b", "ok": 1}', { msg: 'a { b', ok: 1 }],
    ['Here\'s { "quoted: {"msg": "a { b", "ok": 1}', { msg: 'a { b', ok: 1 }],
    ['Step 1: {"bad": x} Step 2: { "unclosed {"msg": "a { b", "ok": 1}', { msg: 'a { b', ok: 1 }],
    ['{ "x" { "unclosed {"msg": "a } b", "ok": 1}', { msg: 'a } b', ok: 1 }],
    ['{ "x" { "unclosed {"msg": "a { b", "ok": 1}', { msg: 'a { b', ok: 1 }],
    ['[ "first" [ "unclosed ["a ] b", 1]', ['a ] b', 1]],
    ['{} "a\\', {}],
    ['[1] "a\\', [1]],
    ['{"a":"\\"}"}', { a: '"}' }],
    ['{"a":"\\\\"}', { a: '\\' }],
    ['{"s":"\\"\\\\\\/\\b\\f\\n\\r\\t\\u0041\\u00af\\u00AF"}', { s: '"\\/\b\f\n\r\tA\u00af\u00AF' }],
    ['{"a":"\\x"} {"ok":1}', { ok: 1 }],
    ['{"a":"\u0001"} {"ok":2}', { ok: 2 }],
    ['{"a":"\\u00ag"} {"ok":3}', { ok: 3 }],
    ['{"a":"\\u00"} {"ok":4}', { ok: 4 }],
    ['[-0, 0, 123, -45.67, 1e2, 1E+2, 1e-2, true, false, null, {}, []]', [-0, 0, 123, -45.67, 1e2, 1e2, 1e-2, true, false, null, {}, []]],
    ['{\t\n\r "a" : [ 1 , 2 ] }', { a: [1, 2] }],
    ['[{"a": 1]} {"ok": 5}', { ok: 5 }],
    ['[{"a":1}, bad]', { a: 1 }],
  ];
  for (const [input, expected] of cases) {
    assert.deepEqual(extractJson(input), expected, `extractJson failed on: ${input}`);
  }

  for (const invalid of ['[01]', '[-01]', '[1.]', '[1e]', '[1e+]', '[+1]', '{"a": 1, }']) {
    assert.throws(() => extractJson(invalid), SyntaxError, `expected SyntaxError for: ${invalid}`);
  }
});

test('extractJson stays strictly linear (<500ms) across multi-fence and deep-nested 50KB adversarial inputs', () => {
  for (const [label, input, expected] of [
    ['50KB 200x120 multi-fence nested arrays', `${'```'}${'['.repeat(120)}"["x${']'.repeat(120)}${'```'}`.repeat(200), null],
    ['50KB 135x180 multi-fence nested objects', `${'```'}${'{'.repeat(180)}"{"${'}'.repeat(180)}${'```'}`.repeat(135), null],
    ['48KB unclosed quote + repeated invalid objects', `{ "x${'{a}'.repeat(16_000)}`, null],
    ['30KB deep invalid object + trailing valid', `${'{"a":'.repeat(5_000)}x${'}'.repeat(5_000)} {"tail": true}`, { tail: true }],
  ]) {
    const t0 = performance.now();
    if (expected !== null) {
      assert.deepEqual(extractJson(input), expected, label);
    } else {
      assert.throws(() => extractJson(input), /unbalanced|SyntaxError|JSON/i, label);
    }
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});


