import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NON_FS_UI_TOOL_NAMES } from '../rails-checker.mjs';
import { decide } from '../hooks/adlc-rails-guard.mjs';
import { stopAudit } from '../hooks/adlc-stop.mjs';

function makeRepo(t, { withTicket = false, withManifest = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cursor-ui-stop-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({
      tickets: [{ id: 'T-CUR-1', title: 'Cursor', status: 'in-progress', scope: ['src/**'], rails: ['test/rail.test.mjs'] }],
    }),
    'utf8'
  );
  if (withTicket) {
    writeFileSync(join(dir, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-CUR-1' }), 'utf8');
  }
  if (withManifest) {
    writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');
  }
  return dir;
}

describe('adlc-cursor unbound UI tool relief and stopAudit usage harvest', () => {
  it('allows unbound non-FS UI tools and denies them when a railed ticket is bound (except todo_write)', (t) => {
    assert.ok(NON_FS_UI_TOOL_NAMES.has('exitplanmode'));
    const unboundRoot = makeRepo(t, { withTicket: false });
    const boundRoot = makeRepo(t, { withTicket: true });
    const env = { ...process.env, ADLC_P4_ENFORCEMENT: '1' };

    for (const tool_name of ['update_steps', 'todo_write', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']) {
      const v = decide({ workspace_roots: [unboundRoot], tool_name, tool_input: { summary: 'plan' } }, { env });
      assert.equal(v.permission, 'allow', `${tool_name} should be allowed when unbound`);
    }

    const boundDenied = decide({ workspace_roots: [boundRoot], tool_name: 'exit_plan_mode', tool_input: { summary: 'plan' } }, { env });
    assert.equal(boundDenied.permission, 'deny');
  });

  it('spawns record-session-usage only when manifest and transcript_path exist, and emits zero extra spawns when absent', (t) => {
    const root = makeRepo(t, { withTicket: true, withManifest: true });
    const tp = join(root, 'transcript.jsonl');
    const calls1 = [];
    const spawnImpl1 = (bin, args) => {
      calls1.push([bin, args]);
      return { status: 0, stdout: '', stderr: '' };
    };
    stopAudit(root, { spawnImpl: spawnImpl1, env: {}, payload: { transcript_path: tp, session_id: 'cur-1' } });
    assert.deepEqual(calls1[0], ['adlc', ['gate-manifest', 'record-session-usage', '--transcript', tp, '--session-id', 'cur-1', '--ticket', 'T-CUR-1']]);
    assert.deepEqual(calls1[1], ['adlc', ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']]);

    const calls2 = [];
    const spawnImpl2 = (bin, args) => {
      calls2.push([bin, args]);
      return { status: 0, stdout: '', stderr: '' };
    };
    stopAudit(root, { spawnImpl: spawnImpl2, env: {}, payload: {} });
    assert.deepEqual(calls2[0], ['adlc', ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']]);

    const greenRoot = makeRepo(t, { withTicket: false, withManifest: false });
    const calls3 = [];
    stopAudit(greenRoot, {
      spawnImpl: (bin, args) => {
        calls3.push([bin, args]);
        return { status: 0, stdout: '', stderr: '' };
      },
      env: {},
      payload: { transcript_path: tp },
    });
    assert.ok(calls3.every(([, args]) => !args.includes('record-session-usage')));
  });
});
