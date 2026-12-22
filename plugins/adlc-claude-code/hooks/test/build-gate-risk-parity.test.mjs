import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHook } from './helpers/run-hook.mjs';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'adlc-hook.mjs');

function makeDegradedTranscript(dir, count = 42) {
  const line = JSON.stringify({ type: 'assistant', content: [{ type: 'tool_use', name: 'Edit' }] });
  const tp = join(dir, 'transcript.jsonl');
  writeFileSync(tp, Array.from({ length: count }, () => line).join('\n'), 'utf8');
  return tp;
}

function runBuildGateForTicket(t, ticket) {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cc-risk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  writeFileSync(join(dir, '.adlc', 'tickets.json'), JSON.stringify({ tickets: [ticket] }), 'utf8');
  writeFileSync(join(dir, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: ticket.id }), 'utf8');
  const tp = makeDegradedTranscript(dir);
  const input = JSON.stringify({
    cwd: dir,
    tool_name: 'Edit',
    tool_input: { file_path: join(dir, 'src', 'app.mjs') },
    transcript_path: tp,
  });
  let out = '';
  let status = 0;
  try {
    out = runHook([HOOK, 'buildgate'], {
      input,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: '', ADLC_TICKET: ticket.id },
    });
  } catch (e) {
    out = e.stdout ?? '';
    status = e.status;
  }
  return {
    verdict: out.includes('"permissionDecision":"deny"') || status === 2 ? 'deny' : 'allow',
    out,
    status,
  };
}

test('buildgate matches .adlc/manifest.d/** bidirectionally for mutates-manifest risk', (t) => {
  assert.equal(
    runBuildGateForTicket(t, { id: 'T-M1', title: 'M1', status: 'in-progress', scope: ['.adlc/manifest.d/seg-001.jsonl'], rails: [] }).verdict,
    'deny',
  );
  assert.equal(
    runBuildGateForTicket(t, { id: 'T-M2', title: 'M2', status: 'in-progress', scope: [], rails: ['.adlc/manifest.d/**'] }).verdict,
    'deny',
  );
  assert.equal(
    runBuildGateForTicket(t, { id: 'T-M3', title: 'M3', status: 'in-progress', scope: ['.adlc/**'], rails: [] }).verdict,
    'deny',
  );
  assert.equal(
    runBuildGateForTicket(t, { id: 'T-M4', title: 'M4', status: 'in-progress', scope: ['src/app.mjs'], rails: [] }).verdict,
    'allow',
  );
});

test('rails deny message accurately describes @adlc/core Bash shell classification', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'adlc-cc-rail-msg-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.adlc'), { recursive: true });
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(join(dir, 'test', 'frozen.test.mjs'), '// rail\n', 'utf8');
  writeFileSync(
    join(dir, '.adlc', 'tickets.json'),
    JSON.stringify({ tickets: [{ id: 'T-R1', title: 'R1', status: 'in-progress', scope: ['src/**'], rails: ['test/frozen.test.mjs'] }] }),
    'utf8',
  );
  writeFileSync(join(dir, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-R1' }), 'utf8');

  const input = JSON.stringify({
    cwd: dir,
    tool_name: 'Edit',
    tool_input: { file_path: join(dir, 'test', 'frozen.test.mjs') },
  });
  let out = '';
  try {
    out = runHook([HOOK, 'rails'], {
      input,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PROJECT_DIR: '', ADLC_TICKET: 'T-R1', ADLC_P4_ENFORCEMENT: '1' },
    });
  } catch (e) {
    out = e.stdout ?? '';
  }
  assert.ok(out.includes('"permissionDecision":"deny"'), `expected deny output, got: ${out}`);
  assert.match(out, /classifies Bash commands via the @adlc\/core shell classifier/);
  assert.doesNotMatch(out, /does not parse Bash/);
});
