import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decide, runFromStdin } from '../hooks/adlc-rails-guard.bundle.mjs';

test('compiled gemini bundle refuses string or array envArg.env bypass attempts', () => {
  const stringEnv = runFromStdin('', { env: '1', ADLC_P4_ENFORCEMENT: '1' });
  assert.equal(stringEnv.decision, 'deny');

  const arrayEnv = runFromStdin('', { env: ['1'], ADLC_P4_ENFORCEMENT: '1' });
  assert.equal(arrayEnv.decision, 'deny');

  const optionsBag = runFromStdin('', { env: { ADLC_P4_ENFORCEMENT: '1' } });
  assert.equal(optionsBag.decision, 'deny');
});

test('compiled gemini bundle denies edits through multi-hop symlink chain a -> b -> frozen-rail', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'adlc-gemini-symchain-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, '.adlc'), { recursive: true });
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'links'), { recursive: true });

  const railFile = join(root, 'src', 'frozen.mjs');
  writeFileSync(railFile, 'export const v = 1;\n', 'utf8');

  const hopB = join(root, 'links', 'b.mjs');
  const hopA = join(root, 'links', 'a.mjs');
  symlinkSync(railFile, hopB);
  symlinkSync(hopB, hopA);

  writeFileSync(
    join(root, '.adlc', 'tickets.json'),
    JSON.stringify({
      tickets: [
        {
          id: 'T-SYM-1',
          title: 'Symlink chain test',
          status: 'in-progress',
          scope: ['links/**'],
          rails: ['src/frozen.mjs'],
        },
      ],
    }),
    'utf8',
  );
  writeFileSync(join(root, '.adlc', 'current-ticket.json'), JSON.stringify({ ticket: 'T-SYM-1' }), 'utf8');

  const env = { ADLC_P4_ENFORCEMENT: '1', ADLC_TICKET: 'T-SYM-1' };
  const payload = {
    cwd: root,
    workspaceRoots: [root],
    toolCall: {
      name: 'write_to_file',
      args: { TargetFile: hopA, CodeContent: 'export const v = 2;\n' },
    },
  };

  const d1 = decide(payload, { env });
  assert.equal(d1.decision, 'deny', `decide should deny symlink chain edit, got: ${JSON.stringify(d1)}`);
  assert.match(d1.reason, /frozen rail/i);

  const d2 = runFromStdin(JSON.stringify(payload), env);
  assert.equal(d2.decision, 'deny', `runFromStdin should deny symlink chain edit, got: ${JSON.stringify(d2)}`);
  assert.match(d2.reason, /frozen rail/i);
});
