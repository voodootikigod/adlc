import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DirectoryTicketStore, TicketService } from '../index.mjs';
import { ticket, writeDirectory } from './helpers.mjs';

const BIN = resolve(fileURLToPath(new URL('../bin/adlc-tickets.mjs', import.meta.url)));
const KEY = 'test-discard-auth-key';

function runCli(args, cwd, env = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ADLC_MANIFEST_KEY: '', ...env },
  });
}

test('CLI rejects unknown flags with UNKNOWN_FLAG and accepts known value flags', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'adlc-tickets-flags-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeDirectory(root, [ticket('T1')]);

  for (const args of [
    ['list', '--root', root, '--bogus'],
    ['list', '--root', root, '--authoriz'],
    ['discard', 'T1', '--root', root, '--unknown-flag', 'val'],
  ]) {
    const res = runCli([...args, '--json'], root);
    assert.notEqual(res.status, 0, `expected failure for ${args.join(' ')}`);
    const payload = JSON.parse(res.stderr);
    assert.equal(payload.code, 'UNKNOWN_FLAG');
  }

  const missingVal = runCli(['list', '--root'], root);
  assert.notEqual(missingVal.status, 0);
  assert.match(missingVal.stderr, /MISSING_FLAG_VALUE/);

  const ok = runCli(['list', '--root', root, '--json'], root);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).length, 1);

  const byTicketsFlag = runCli(['list', '--tickets', join(root, '.adlc', 'tickets'), '--json'], root);
  assert.equal(byTicketsFlag.status, 0, byTicketsFlag.stderr);
  assert.equal(JSON.parse(byTicketsFlag.stdout).length, 1);
});

test('planDiscard requires authorization for rail-bearing tickets and allows non-rail tickets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'adlc-tickets-discard-auth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = writeDirectory(root, [
    ticket('T-RAILED', { rails: ['src/**'] }),
    ticket('T-EMPTY', { rails: [] }),
    ticket('T-NONE'),
  ]);
  const store = new DirectoryTicketStore(path);
  const service = new TicketService(store, { root, key: KEY });

  assert.throws(
    () => service.planDiscard('T-RAILED'),
    (error) => error.code === 'AUTHORIZATION_REQUIRED',
  );
  assert.throws(
    () => service.planDiscard('T-RAILED', { authorized: false }),
    (error) => error.code === 'AUTHORIZATION_REQUIRED',
  );

  const authorizedPlan = service.planDiscard('T-RAILED', { authorized: true });
  assert.equal(authorizedPlan.operation, 'discard');
  assert.equal(authorizedPlan.ticketId, 'T-RAILED');

  assert.equal(service.planDiscard('T-EMPTY').operation, 'discard');
  assert.equal(service.planDiscard('T-NONE').operation, 'discard');
});

test('CLI discard enforces --authorize for rail-bearing tickets while allowing non-rail tickets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'adlc-tickets-cli-discard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeDirectory(root, [
    ticket('T-RAILED', { rails: ['packages/a/**'] }),
    ticket('T-PLAIN', { rails: [] }),
  ]);

  const denied = runCli(['discard', 'T-RAILED', '--root', root, '--json'], root);
  assert.notEqual(denied.status, 0);
  assert.equal(JSON.parse(denied.stderr).code, 'AUTHORIZATION_REQUIRED');

  const allowedDry = runCli(['discard', 'T-RAILED', '--root', root, '--authorize', '--json'], root);
  assert.equal(allowedDry.status, 0, allowedDry.stderr);
  assert.equal(JSON.parse(allowedDry.stdout).operation, 'discard');

  const allowedWrite = runCli(
    ['discard', 'T-RAILED', '--root', root, '--authorize', '--write', '--json'],
    root,
    { ADLC_MANIFEST_KEY: KEY },
  );
  assert.equal(allowedWrite.status, 0, allowedWrite.stderr);
  const [railedPlan, railedResult] = allowedWrite.stdout.trim().split(/\n(?=\{)/).map((chunk) => JSON.parse(chunk));
  assert.equal(railedPlan.operation, 'discard');
  assert.equal(railedResult.applied, true);

  const plainDiscard = runCli(
    ['discard', 'T-PLAIN', '--root', root, '--write', '--json'],
    root,
    { ADLC_MANIFEST_KEY: KEY },
  );
  assert.equal(plainDiscard.status, 0, plainDiscard.stderr);
  const [plainPlan, plainResult] = plainDiscard.stdout.trim().split(/\n(?=\{)/).map((chunk) => JSON.parse(chunk));
  assert.equal(plainPlan.operation, 'discard');
  assert.equal(plainResult.applied, true);
  assert.deepEqual(new DirectoryTicketStore(join(root, '.adlc', 'tickets')).load().tickets, []);
});
