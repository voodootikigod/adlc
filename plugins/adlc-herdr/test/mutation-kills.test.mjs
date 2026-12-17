import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ACTION_BIN = fileURLToPath(new URL('../bin/action.mjs', import.meta.url));
const REPO_ROOT_LIB = pathToFileURL(fileURLToPath(new URL('../lib/repo-root.mjs', import.meta.url))).href;

function findSystemGit() {
  const res = spawnSync('which', ['git'], { encoding: 'utf8' });
  return (res.stdout || '').trim() || '/usr/bin/git';
}

describe('@adlc/herdr mutation kills', () => {
  it('bin/action refuses gate when rawBin is adlc and adlc is missing from PATH', (t) => {
    const base = mkdtempSync(join(tmpdir(), 'herdr-act-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));

    const repo = join(base, 'repo');
    const binDir = join(base, 'bin');
    const logPath = join(base, 'herdr.log');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    mkdirSync(binDir, { recursive: true });

    const fakeHerdr = join(binDir, 'herdr');
    writeFileSync(
      fakeHerdr,
      `#!/bin/sh
printf '%s\\n' "$@" >> "${logPath}"
if [ "$1" = "pane" ]; then
  printf '{"ok":true,"result":{"pane":{"foreground_cwd":"${repo}"}}}\\n'
fi
exit 0
`,
    );
    chmodSync(fakeHerdr, 0o755);
    symlinkSync(findSystemGit(), join(binDir, 'git'));

    const res = spawnSync(process.execPath, [ACTION_BIN], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: binDir,
        HERDR_PLUGIN_ACTION_ID: 'gate',
        HERDR_PLUGIN_CONTEXT_JSON: JSON.stringify({
          workspace_id: 'w1',
          workspace_cwd: repo,
          focused_pane_id: 'w1:p1',
          focused_pane_cwd: repo,
          invocation_source: 'cli',
        }),
      },
    });
    assert.equal(res.status, 0);
    const logged = readFileSync(logPath, 'utf8');
    assert.match(logged, /trusted adlc binary not found on PATH/);
  });

  it('resolveRepoRoot suppresses git stderr when directory is not a git repo', (t) => {
    const nonGit = mkdtempSync(join(tmpdir(), 'herdr-nongit-'));
    t.after(() => rmSync(nonGit, { recursive: true, force: true }));

    const res = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { resolveRepoRoot } from ${JSON.stringify(REPO_ROOT_LIB)}; resolveRepoRoot(${JSON.stringify(nonGit)});`,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
  });

  it('resolveRepoRoot scrubs untrusted PATH entries via buildTrustedChildEnv before invoking git', (t) => {
    const base = mkdtempSync(join(tmpdir(), 'herdr-env-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));

    const repo = join(base, 'repo');
    const fakeBin = join(base, 'node_modules', 'fake-bin');
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    mkdirSync(fakeBin, { recursive: true });

    const fakeGit = join(fakeBin, 'git');
    writeFileSync(fakeGit, '#!/bin/sh\necho /poisoned/root\n');
    chmodSync(fakeGit, 0o755);

    const res = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { resolveRepoRoot } from ${JSON.stringify(REPO_ROOT_LIB)}; process.stdout.write(String(resolveRepoRoot(${JSON.stringify(repo)})));`,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
      },
    );
    assert.equal(res.status, 0);
    assert.equal(res.stdout, realpathSync(repo));
  });
});
