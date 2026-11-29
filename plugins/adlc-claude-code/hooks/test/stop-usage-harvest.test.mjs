import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = join(HOOKS_DIR, 'adlc-hook.mjs');

function makeFakeAdlcOnPath(t, logFile) {
  const binDir = mkdtempSync(join(tmpdir(), 'adlc-cc-bin-'));
  t.after(() => rmSync(binDir, { recursive: true, force: true }));
  const bin = join(binDir, 'adlc');
  writeFileSync(
    bin,
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nif (process.argv[3] === 'verify') process.stdout.write(JSON.stringify({ valid: true }));\nprocess.exit(0);\n`,
    'utf8'
  );
  chmodSync(bin, 0o755);
  return binDir;
}

describe('adlc-claude-code Stop manifest mode usage harvest', () => {
  it('invokes record-session-usage before verify when manifest and transcript_path exist', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-cc-stop-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });
    writeFileSync(
      join(root, '.adlc', 'tickets.json'),
      JSON.stringify({ tickets: [{ id: 'T-CC-1', title: 'CC', status: 'in-progress', scope: [], rails: [] }] }),
      'utf8'
    );
    writeFileSync(join(root, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-CC-1' }), 'utf8');
    writeFileSync(join(root, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');

    const tp = join(root, 'transcript.jsonl');
    writeFileSync(tp, '{"message":{"id":"m1","usage":{"input_tokens":50}}}\n', 'utf8');
    const logFile = join(root, 'calls.jsonl');
    const binDir = makeFakeAdlcOnPath(t, logFile);

    const res = spawnSync(process.execPath, [HOOK, 'manifest'], {
      cwd: root,
      input: JSON.stringify({ cwd: root, session_id: 'cc-sess-1', transcript_path: tp }),
      encoding: 'utf8',
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}`, CLAUDE_PROJECT_DIR: root },
    });
    assert.equal(res.status, 0, res.stderr);
    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], ['gate-manifest', 'record-session-usage', '--transcript', tp, '--session-id', 'cc-sess-1', '--ticket', 'T-CC-1']);
    assert.deepEqual(calls[1], ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']);
  });

  it('no-ops without calling adlc when no manifest ledger exists yet', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'adlc-cc-green-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.adlc'), { recursive: true });
    writeFileSync(join(root, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [] }), 'utf8');
    const logFile = join(root, 'calls.jsonl');
    const binDir = makeFakeAdlcOnPath(t, logFile);

    const res = spawnSync(process.execPath, [HOOK, 'manifest'], {
      cwd: root,
      input: JSON.stringify({ cwd: root, transcript_path: join(root, 't.jsonl') }),
      encoding: 'utf8',
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}`, CLAUDE_PROJECT_DIR: root },
    });
    assert.equal(res.status, 0, res.stderr);
    assert.throws(() => readFileSync(logFile, 'utf8'));
  });
});
