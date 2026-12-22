import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOOK_SECRET_ENV_VARS } from '@adlc/core';
import { gitProbeEnv } from '../lib/gitignore-contract.mjs';

test('gitProbeEnv strips all HOOK_SECRET_ENV_VARS and GIT_* selectors without mutating input', () => {
  const input = {
    PATH: '/usr/bin:/bin',
    HOME: '/tmp/home',
    GIT_DIR: '/other/.git',
    GIT_WORK_TREE: '/other',
    GIT_INDEX_FILE: '/other/index',
  };
  for (const name of HOOK_SECRET_ENV_VARS) {
    input[name] = `secret-${name}`;
  }

  const scrubbed = gitProbeEnv(input);
  for (const name of HOOK_SECRET_ENV_VARS) {
    assert.equal(Object.hasOwn(scrubbed, name), false, `${name} should be stripped`);
    assert.equal(input[name], `secret-${name}`, 'input env must not be mutated');
  }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) {
    assert.equal(Object.hasOwn(scrubbed, name), false, `${name} should be stripped`);
  }
  assert.equal(scrubbed.PATH, '/usr/bin:/bin');
  assert.equal(scrubbed.HOME, '/tmp/home');
});
