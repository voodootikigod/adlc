import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkToolCall, NON_FS_UI_TOOLS } from '../rails-checker.mjs';
import { auditGateManifest } from '../lib/session-hooks.mjs';

function makeRepo(t, { withTicket = false, withManifest = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-opencode-ui-idle-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({
      tickets: [{ id: 'T-OC-1', title: 'OpenCode', status: 'in-progress', scope: ['src/**'], rails: ['test/rail.test.mjs'] }],
    }),
    'utf8'
  );
  if (withTicket) {
    writeFileSync(join(dir, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-OC-1' }), 'utf8');
  }
  if (withManifest) {
    writeFileSync(join(dir, '.adlc', 'manifest.jsonl'), '{"seq":1,"gate":"coldstart","ts":"2026-01-01T00:00:00Z","files":{},"prev":null}\n', 'utf8');
  }
  return dir;
}

describe('adlc-opencode unbound UI tool relief and session.idle usage harvest', () => {
  it('allows unbound non-FS UI tools and keeps bound active rails fail-closed', (t) => {
    assert.ok(NON_FS_UI_TOOLS.has('exit_plan_mode'));
    const unboundRoot = makeRepo(t, { withTicket: false });
    const boundRoot = makeRepo(t, { withTicket: true });
    const env = { ADLC_P4_ENFORCEMENT: '1' };

    for (const tool of ['todo_write', 'update_steps', 'task_boundary', 'enter_plan_mode', 'exit_plan_mode']) {
      const v = checkToolCall({ tool, args: { summary: 'plan' }, root: unboundRoot, env });
      assert.equal(v.decision, 'allow', `${tool} should allow when unbound`);
    }

    const boundDenied = checkToolCall({ tool: 'exit_plan_mode', args: { summary: 'plan' }, root: boundRoot, env });
    assert.equal(boundDenied.decision, 'deny');
  });

  it('spawns record-session-usage before verify when transcriptPath and manifest exist, and emits zero extra spawns otherwise', (t) => {
    const root = makeRepo(t, { withTicket: true, withManifest: true });
    const tp = join(root, 'transcript.jsonl');
    const calls1 = [];
    const res1 = auditGateManifest(root, {
      spawnImpl: (bin, args) => {
        calls1.push([bin, args]);
        return { status: 0, stdout: '{}', stderr: '' };
      },
      transcriptPath: tp,
      sessionId: 'oc-1',
      ticketId: 'T-OC-1',
    });
    assert.equal(res1.ok, true);
    assert.equal(calls1.length, 2);
    assert.deepEqual(calls1[0], ['adlc', ['gate-manifest', 'record-session-usage', '--transcript', tp, '--session-id', 'oc-1', '--ticket', 'T-OC-1']]);
    assert.deepEqual(calls1[1], ['adlc', ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']]);

    const calls2 = [];
    auditGateManifest(root, {
      spawnImpl: (bin, args) => {
        calls2.push([bin, args]);
        return { status: 0, stdout: '{}', stderr: '' };
      },
    });
    assert.equal(calls2.length, 1);
    assert.deepEqual(calls2[0], ['adlc', ['gate-manifest', 'verify', '--json', '--allow-legacy-unsigned']]);

    const greenRoot = makeRepo(t, { withTicket: false, withManifest: false });
    const calls3 = [];
    const res3 = auditGateManifest(greenRoot, {
      spawnImpl: (bin, args) => {
        calls3.push([bin, args]);
        return { status: 0, stdout: '{}', stderr: '' };
      },
      transcriptPath: tp,
    });
    assert.equal(res3.skipped, true);
    assert.equal(calls3.length, 0);
  });
});
