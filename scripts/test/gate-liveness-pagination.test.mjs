import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from '@adlc/core/test-kit';
import { isRepoSlug, main } from '../gate-liveness.mjs';

const SCRIPT = fileURLToPath(new URL('../gate-liveness.mjs', import.meta.url));

const TWO_CTX_GATES = {
  branch: 'main',
  pullRequestReview: 'none',
  workflows: {
    '.github/workflows/ci.yml': {
      test: { blocking: true, contexts: ['test (20)'] },
      'rails-guard': { blocking: true, contexts: ['rails-guard'] },
    },
  },
};

test('isRepoSlug rejects path traversal (.. and .) while allowing valid owner/repo and default placeholder', () => {
  assert.equal(isRepoSlug('{owner}/{repo}'), true);
  assert.equal(isRepoSlug('voodootikigod/adlc'), true);
  assert.equal(isRepoSlug('my.org/my.repo-1_2'), true);

  for (const bad of ['../evil', 'owner/..', '../..', './.', './repo', 'owner/.', 'a..b/repo', 'owner/a..b', 'owner/repo/extra']) {
    assert.equal(isRepoSlug(bad), false, `expected invalid slug: ${bad}`);
  }
});

test('main passes --paginate --slurp after the endpoint URL and flattens multi-page slurped rules', () => {
  let capturedArgs = null;
  let out = '';
  let err = '';

  const page1 = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test (20)' }] } }];
  const page2 = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'rails-guard' }] } }];

  const code = main(['--repo', 'owner/repo'], {
    readGates: () => TWO_CTX_GATES,
    runGh: (args) => {
      capturedArgs = args;
      return { ok: true, stdout: JSON.stringify([page1, page2]) };
    },
    stdout: (s) => { out += s; },
    stderr: (s) => { err += s; },
  });

  assert.equal(code, 0, `expected PASS on multi-page rules, stderr=${err}`);
  assert.equal(capturedArgs[0], 'api');
  assert.equal(capturedArgs[1], 'repos/owner/repo/rules/branches/main?per_page=100');
  assert.deepEqual(capturedArgs.slice(2), ['--paginate', '--slurp']);
  assert.match(out, /PASS/);
});

test('main handles empty slurped [[]] (exit 2 missing contexts) and fails closed on mixed slurped payload (exit 1)', () => {
  let errEmpty = '';
  const codeEmpty = main([], {
    readGates: () => TWO_CTX_GATES,
    runGh: () => ({ ok: true, stdout: JSON.stringify([[]]) }),
    stdout: () => {},
    stderr: (s) => { errEmpty += s; },
  });
  assert.equal(codeEmpty, 2);
  assert.match(errEmpty, /test \(20\)/);

  let errMixed = '';
  const codeMixed = main([], {
    readGates: () => TWO_CTX_GATES,
    runGh: () => ({ ok: true, stdout: JSON.stringify([[{ type: 'pull_request' }], { type: 'pull_request' }]) }),
    stdout: () => {},
    stderr: (s) => { errMixed += s; },
  });
  assert.equal(codeMixed, 1);
  assert.match(errMixed, /malformed paginated response/);
});

test('main rejects --repo traversal slugs before invoking gh', () => {
  for (const bad of ['../evil', 'owner/..', '../..', './.', './repo', 'owner/.', 'a..b/repo', 'owner/a..b']) {
    let called = false;
    let err = '';
    const code = main(['--repo', bad], {
      readGates: () => TWO_CTX_GATES,
      runGh: () => { called = true; return { ok: true, stdout: '[]' }; },
      stdout: () => {},
      stderr: (s) => { err += s; },
    });
    assert.equal(code, 1, `expected exit 1 for --repo ${bad}`);
    assert.equal(called, false, `must not invoke gh for invalid --repo ${bad}`);
    assert.match(err, /invalid --repo/);
  }
});

test('CLI executes via symlink using realpathSync direct-entry guard', (t) => {
  const dir = tmp(t, 'adlc-gate-liveness-link-');
  const link = join(dir, 'gate-liveness-link.mjs');
  symlinkSync(SCRIPT, link);
  const out = execFileSync(process.execPath, [link, '--help'], { encoding: 'utf8' });
  assert.match(out, /Usage: gate-liveness/);
});
