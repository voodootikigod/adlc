import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const RAILS_GUARD = join(HOOKS_DIR, 'adlc-rails-guard.mjs');
const LIFECYCLE = join(HOOKS_DIR, 'adlc-lifecycle.mjs');

function makeRepo(t, { withTicket = false, withManifest = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-copilot-ui-stop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({
      tickets: [{ id: 'T-1', title: 'Railed', status: 'in-progress', scope: ['src/**'], rails: ['test/rail.test.mjs'] }],
    }),
    'utf8'
  );
  if (withTicket) {
    writeFileSync(join(dir, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-1' }), 'utf8');
  }
  if (withManifest) {
    writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');
  }
  return dir;
}

function makeFakeAdlc(t, logFile) {
  const binDir = mkdtempSync(join(tmpdir(), 'adlc-fake-bin-'));
  t.after(() => rmSync(binDir, { recursive: true, force: true }));
  const bin = join(binDir, 'adlc');
  writeFileSync(
    bin,
    `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nprocess.exit(0);\n`,
    'utf8'
  );
  chmodSync(bin, 0o755);
  return bin;
}

describe('adlc-copilot unbound UI tool relief and Stop usage harvest', () => {
  it('allows unbound non-FS UI tools under ADLC_P4_ENFORCEMENT=1 and still denies when ticket is bound', (t) => {
    const unboundRoot = makeRepo(t, { withTicket: false });
    const boundRoot = makeRepo(t, { withTicket: true });
    const env = { ...process.env, ADLC_P4_ENFORCEMENT: '1' };

    for (const toolName of ['update_steps', 'todo_write', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']) {
      const res = spawnSync(process.execPath, [RAILS_GUARD], {
        input: JSON.stringify({ cwd: unboundRoot, toolName, toolArgs: JSON.stringify({ summary: 'step' }) }),
        encoding: 'utf8',
        env,
      });
      assert.equal(res.status, 0, res.stderr);
      assert.equal(res.stdout.trim(), '', `${toolName} should be allowed (empty stdout) when unbound`);
    }

    const boundDenied = spawnSync(process.execPath, [RAILS_GUARD], {
      input: JSON.stringify({ cwd: boundRoot, toolName: 'exit_plan_mode', toolArgs: JSON.stringify({ summary: 'step' }) }),
      encoding: 'utf8',
      env,
    });
    assert.equal(boundDenied.status, 0);
    assert.ok(boundDenied.stdout.trim().length > 0, 'exit_plan_mode must still deny when ticket is bound');
  });

  it('spawns record-session-usage on verify only when manifest and transcript_path exist', (t) => {
    const rootWithManifest = makeRepo(t, { withTicket: true, withManifest: true });
    const log1 = join(rootWithManifest, 'calls.jsonl');
    const fakeAdlc = makeFakeAdlc(t, log1);
    const tp = join(rootWithManifest, 'transcript.jsonl');
    writeFileSync(tp, '{"message":{"id":"m1","usage":{"input_tokens":10}}}\n', 'utf8');

    const r1 = spawnSync(process.execPath, [LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: rootWithManifest, transcript_path: tp, session_id: 'cop-1' }),
      encoding: 'utf8',
      env: { ...process.env, ADLC_CLI_COMMAND: fakeAdlc },
    });
    assert.equal(r1.status, 0, r1.stderr);
    const calls1 = readFileSync(log1, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls1.length, 2);
    assert.deepEqual(calls1[0], ['gate-manifest', 'record-session-usage', '--transcript', tp, '--session-id', 'cop-1', '--ticket', 'T-1']);
    assert.deepEqual(calls1[1], ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']);

    const rootGreenfield = makeRepo(t, { withTicket: false, withManifest: false });
    const log2 = join(rootGreenfield, 'calls.jsonl');
    const fakeAdlc2 = makeFakeAdlc(t, log2);
    const r2 = spawnSync(process.execPath, [LIFECYCLE, 'verify'], {
      input: JSON.stringify({ cwd: rootGreenfield, transcript_path: tp }),
      encoding: 'utf8',
      env: { ...process.env, ADLC_CLI_COMMAND: fakeAdlc2 },
    });
    assert.equal(r2.status, 0, r2.stderr);
    const calls2 = readFileSync(log2, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls2.length, 1);
    assert.deepEqual(calls2[0], ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']);
  });
});
