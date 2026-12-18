import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyShellCommand,
  collectShellPaths,
  hasUnquotedFileRedirect,
  shellChangesCwd,
  shellHasExpansion,
  shellHasMutation,
  shellHasOpaqueMutation,
  shellHasProcessSubstitution,
  shellHasWriteOption,
  shellIsPositivelyReadOnly,
  shellTokens,
} from '../lib/shell.mjs';
import { extractRedirectTargets, scanShellStructure } from '../lib/shell-lexer.mjs';

test('classifyShellCommand enforces readOnly=false whenever expansion, process substitution, opaque, cwd change, writeOption, or unterminated quote is present', () => {
  for (const cmd of [
    'ls $(./evil.sh)',
    'ls $(node -pe "require(\'fs\').writeFileSync(\'src/frozen.mjs\',\'x\')")',
    'ls `id`',
    'ls $HOME',
    'ls *.mjs',
    'cat <(bash evil.sh)',
    'cat >(tee src/frozen.mjs)',
    'git diff --output=src/frozen.mjs',
    'git diff --out""put=src/frozen.mjs',
    'node --test --test-reporter-destination=src/frozen.mjs',
    'env -C src ls',
    'env --chdir=src ls',
    '\\cd src && ls',
    'ls "unterminated',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
  }
});

test('process substitution <(...) and >(...) is detected as process substitution, expansion, opaque, and not read-only', () => {
  for (const cmd of ['cat <(bash evil.sh)', 'diff <(cat a) <(cat b)', 'echo hi >(tee out.txt)']) {
    assert.equal(shellHasProcessSubstitution(cmd), true, cmd);
    assert.equal(shellHasExpansion(cmd), true, cmd);
    assert.equal(shellHasOpaqueMutation(cmd), true, cmd);
    assert.equal(shellIsPositivelyReadOnly(cmd), false, cmd);
    assert.equal(classifyShellCommand(cmd).readOnly, false, cmd);
  }
  assert.equal(shellHasProcessSubstitution('cat "<(literal)"'), false);
  assert.equal(shellHasProcessSubstitution("cat '<(literal)'"), false);
  assert.equal(shellHasProcessSubstitution('git status'), false);
});

test('POSIX quote-aware expansion preserves quoted globs while catching real expansions and brace expansion', () => {
  assert.equal(shellHasExpansion('grep "[>]" file'), false);
  assert.equal(shellHasExpansion('git branch -l "feature/*"'), false);
  assert.equal(shellHasExpansion("echo '$HOME $(id) `id` *.js'"), false);
  assert.equal(classifyShellCommand('grep "[>]" file').readOnly, true);
  assert.equal(classifyShellCommand('git branch -l "feature/*"').readOnly, true);

  for (const cmd of [
    'echo "$HOME"',
    'echo "$(id)"',
    'echo "`id`"',
    'echo ${PATH}',
    'echo $1',
    "echo $'\\x72\\x6d'",
    'rm src/{frozen,ok}.mjs',
    'rm file{1..3}.txt',
    'cat [a-z].txt',
  ]) {
    assert.equal(shellHasExpansion(cmd), true, cmd);
  }
});

test('sed script and flag analyzer blocks unquoted w/W, -f/--file, e/1e/s/.../e, and -ibak/-ni/--in-place while allowing read-only sed -n', () => {
  // Unquoted w and W commands
  for (const [cmd, expectedPath] of [
    ['sed -n wsrc/frozen.mjs foo.txt', 'src/frozen.mjs'],
    ['sed -n Wsrc/frozen.mjs foo.txt', 'src/frozen.mjs'],
    ["sed -n 's/foo/bar/w src/frozen.mjs' foo.txt", 'src/frozen.mjs'],
    ["sed -n 's/foo/bar/gw src/frozen.mjs' foo.txt", 'src/frozen.mjs'],
    ['sed -n -e wsrc/frozen.mjs foo.txt', 'src/frozen.mjs'],
    ['sed -n --expression=wsrc/frozen.mjs foo.txt', 'src/frozen.mjs'],
  ]) {
    assert.equal(shellHasMutation(cmd), true, cmd);
    assert.equal(shellIsPositivelyReadOnly(cmd), false, cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected path ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  // Script files and GNU sed exec commands are mutating + opaque
  for (const cmd of [
    'sed -n -f evil.sed foo.txt',
    'sed -nf evil.sed foo.txt',
    'sed -n --file=evil.sed foo.txt',
    'sed -n "1e touch pwn" foo.txt',
    "sed -n 'e id' foo.txt",
    "sed -n 's/a/b/e' foo.txt",
    "sed -n 's/a/b/ge' foo.txt",
  ]) {
    assert.equal(shellHasMutation(cmd), true, cmd);
    assert.equal(shellHasOpaqueMutation(cmd), true, cmd);
    assert.equal(shellIsPositivelyReadOnly(cmd), false, cmd);
    assert.equal(classifyShellCommand(cmd).readOnly, false, cmd);
  }

  // In-place clusters with suffixes or combined short flags
  for (const cmd of [
    'sed -n -ibak s/a/b/ foo.txt',
    'sed -ni s/a/b/ foo.txt',
    'sed -n --in-place=.bak s/a/b/ foo.txt',
    'sed -n --in-place s/a/b/ foo.txt',
  ]) {
    assert.equal(shellHasMutation(cmd), true, cmd);
    assert.equal(shellIsPositivelyReadOnly(cmd), false, cmd);
  }

  // Genuine read-only sed -n forms stay read-only
  for (const cmd of [
    "sed -n '1,10p' docs/notes.md",
    "sed -n '/welcome/p' docs/notes.md",
    "sed -n 'y/w/e/' docs/notes.md",
    "sed -n 's/foo/bar/p' docs/notes.md",
  ]) {
    assert.equal(shellHasMutation(cmd), false, cmd);
    assert.equal(shellHasOpaqueMutation(cmd), false, cmd);
    assert.equal(classifyShellCommand(cmd).readOnly, true, cmd);
  }
});

test('split quotes and backslash escapes are normalized before command, option, and path extraction', () => {
  assert.equal(shellHasWriteOption('git diff --out""put=src/frozen.mjs'), true);
  assert.equal(shellHasWriteOption("git diff --out''put src/frozen.mjs"), true);
  assert.equal(shellHasWriteOption('git diff --\\output=src/frozen.mjs'), true);
  assert.equal(shellHasWriteOption('rg --pr""e=evil.sh pat file'), true);
  assert.equal(classifyShellCommand('git diff --out""put=src/frozen.mjs').readOnly, false);

  assert.equal(shellIsPositivelyReadOnly('git diff --ext""-diff HEAD'), false);
  assert.equal(shellIsPositivelyReadOnly('adlc rails-guard --re""cord'), false);

  for (const cmd of ['\\rm -rf src', 'r\\m -rf src', '""rm -rf src', '/bin/rm -rf src']) {
    assert.equal(shellHasMutation(cmd), true, cmd);
    assert.equal(classifyShellCommand(cmd).readOnly, false, cmd);
  }

  for (const [cmd, expected] of [
    ['rm src/fro""zen.mjs', 'src/frozen.mjs'],
    ["rm src/fro''zen.mjs", 'src/frozen.mjs'],
    ['rm src/fro\\zen.mjs', 'src/frozen.mjs'],
    ['echo x > src/fro""zen.mjs', 'src/frozen.mjs'],
    ['echo x > src/fro\\zen.mjs', 'src/frozen.mjs'],
    ['echo x &> src/fro""zen.mjs', 'src/frozen.mjs'],
  ]) {
    const out = new Set();
    collectShellPaths(cmd, out);
    assert.ok(out.has(expected), `expected ${expected} in ${JSON.stringify([...out])} for ${cmd}`);
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expected), cmd);
  }

  assert.deepEqual(shellTokens('rm src/fro""zen.mjs src/fro\\zen.mjs'), ['rm', 'src/frozen.mjs', 'src/frozen.mjs']);
});

test('node --test enforces strict safe-flag and built-in reporter allowlist and blocks .. traversal', () => {
  for (const allowed of [
    'node --test',
    'node --test test/a.test.mjs',
    'node --test --test-reporter spec test/a.test.mjs',
    'node --test --test-reporter=tap test/a.test.mjs',
    'node --test --test-name-pattern=foo --test-timeout=5000 test/a.test.mjs',
    'node --test --test-only --test-force-exit test/a.test.mjs',
  ]) {
    assert.equal(classifyShellCommand(allowed).readOnly, true, allowed);
  }

  // Output option compatibility: shellIsPositivelyReadOnly stays true so output-option
  // diagnostics fire, while classifyShellCommand sets readOnly=false, writeOption=true.
  const destCmd = 'node --test --test-reporter-destination=test/a.test.mjs';
  assert.equal(shellIsPositivelyReadOnly(destCmd), true);
  assert.equal(shellHasWriteOption(destCmd), true);
  assert.equal(classifyShellCommand(destCmd).readOnly, false);

  for (const blocked of [
    'node --test --test-global-setup=./evil.mjs test/a.test.mjs',
    'node --test --trace-event-file-pattern=src/frozen.mjs test/a.test.mjs',
    'node --test --cpu-prof test/a.test.mjs',
    'node --test --heap-prof test/a.test.mjs',
    'node --test --diagnostic-dir=src test/a.test.mjs',
    'node --test --redirect-warnings=src/frozen.mjs test/a.test.mjs',
    'node --test --test-reporter=./evil-reporter.mjs test/a.test.mjs',
    'node --test --env-file=.env.local test/a.test.mjs',
    'node --test -pe "1+1" test/a.test.mjs',
    'node --test ../outside/a.test.mjs',
  ]) {
    assert.equal(shellIsPositivelyReadOnly(blocked), false, blocked);
    assert.equal(classifyShellCommand(blocked).readOnly, false, blocked);
  }
});

test('env -C / --chdir, \\cd, and node -pe are detected as cwd-changing or opaque', () => {
  for (const cmd of [
    'env -C src rm frozen.mjs',
    'env -Csrc rm frozen.mjs',
    'env --chdir src rm frozen.mjs',
    'env --chdir=src rm frozen.mjs',
    'env -iC src ls',
    '\\cd src && rm frozen.mjs',
    'c\\d src && ls',
    'builtin cd src && ls',
    'sudo -D src ls',
  ]) {
    assert.equal(shellChangesCwd(cmd), true, cmd);
    assert.equal(classifyShellCommand(cmd).readOnly, false, cmd);
  }

  assert.equal(shellHasOpaqueMutation('node -pe "1+1"'), true);
  assert.equal(shellHasOpaqueMutation('node -ep "1+1"'), true);
  assert.equal(shellHasOpaqueMutation('ls $(node -pe "1+1")'), true);
  assert.equal(shellHasOpaqueMutation('env -S "rm -rf src"'), true);
  assert.equal(shellHasMutation('git -C sub checkout -- src/frozen.mjs'), true);
  assert.equal(shellHasOpaqueMutation('git -C sub checkout -- src/frozen.mjs'), true);
  assert.equal(shellHasMutation('npm install left-pad'), true);
  assert.equal(classifyShellCommand('npm install left-pad').readOnly, false);
});

test('full-word >& fd checks, >| clobber redirects, $[...] arithmetic, tilde expansion, and subshell tokens', () => {
  for (const [cmd, expectedPath] of [
    ['ls >&1.mjs', '1.mjs'],
    ['ls >& 1.mjs', '1.mjs'],
    ['ls >&0/frozen.mjs', '0/frozen.mjs'],
    ['ls >&-foo.mjs', '-foo.mjs'],
    ['cat safe.txt >&1_frozen.mjs', '1_frozen.mjs'],
    ['echo x >| "src/my frozen.mjs"', 'src/my frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  for (const okFd of ['ls 2>&1', 'ls 2>&-', 'ls 2>&1-', 'git diff HEAD~1']) {
    const c = classifyShellCommand(okFd);
    assert.equal(c.readOnly, true, okFd);
    assert.equal(c.mutating, false, okFd);
  }

  for (const arith of ['ls "$[1+1]"', 'ls $[1+1]', 'rm ~/voodootikigod/adlc/src/frozen.mjs', 'rm ~user/src/frozen.mjs']) {
    const c = classifyShellCommand(arith);
    assert.equal(c.expands, true, arith);
    assert.equal(c.readOnly, false, arith);
  }

  const subRm = classifyShellCommand('(rm src/frozen.mjs)');
  assert.equal(subRm.mutating, true);
  assert.ok(subRm.paths.includes('src/frozen.mjs'));
  assert.equal(shellChangesCwd('(\\cd src)'), true);
  assert.equal(shellChangesCwd('(env -C src rm frozen.mjs)'), true);
  assert.equal(shellHasMutation('(env -C src rm frozen.mjs)'), true);
  assert.equal(shellHasOpaqueMutation('(perl -i -pe "s/a/b/" src/frozen.mjs)'), true);
});

test('sed analyzer closes label/branch termination, bracket-class regexes, and option allowlist bypasses', () => {
  for (const [cmd, expectedPath] of [
    ["sed -n ':a; w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n 't; w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n 'b x; :x; w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n '{b x} w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n '/[/]/w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n '/[]/]/w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n '/[^]/]/w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n '/a/Iw src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n 's/[/]/a /w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n -l 60 'w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n --line-length 60 'w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  for (const opaqueSed of [
    "sed -n 't; e touch src/frozen.mjs' safe.txt",
    "sed -n 'T; 1e touch src/frozen.mjs' safe.txt",
    "sed -n 's/[/]/a /e' safe.txt",
    "sed -n '/[/]/e rm src/frozen.mjs' safe.txt",
    "sed -n --in 's/a/b/p' src/frozen.mjs",
    'sed -n --fi evil.sed safe.txt',
    "sed -n --unknown-flag '1p' safe.txt",
    "sed -n '/[/w src/frozen.mjs' safe.txt",
  ]) {
    const c = classifyShellCommand(opaqueSed);
    assert.equal(c.readOnly, false, opaqueSed);
    assert.equal(c.mutating, true, opaqueSed);
    assert.equal(c.opaque, true, opaqueSed);
  }

  for (const safeSed of [
    "sed -n -l60 '1,5p' docs/notes.md",
    "sed -n -E '/[[:digit:]]/p' docs/notes.md",
    "sed -n '/[/]/p' docs/notes.md",
  ]) {
    const c = classifyShellCommand(safeSed);
    assert.equal(c.readOnly, true, safeSed);
    assert.equal(c.mutating, false, safeSed);
    assert.equal(c.opaque, false, safeSed);
  }
});

test('env and sudo wrapper unwrapping handles attached short flags and GNU getopt_long abbreviations', () => {
  const envU = classifyShellCommand('env -ufoou rm src/frozen.mjs');
  assert.equal(envU.mutating, true);
  assert.ok(envU.paths.includes('src/frozen.mjs'));

  for (const cwdCmd of [
    'env -iC./src rm frozen.mjs',
    'env -iCdirC rm src/frozen.mjs',
    'env --ch=src rm frozen.mjs',
    'sudo -D/tmp ls',
    'sudo -Dsrc rm frozen.mjs',
    'sudo --ch=src rm frozen.mjs',
  ]) {
    const c = classifyShellCommand(cwdCmd);
    assert.equal(c.changesCwd, true, cwdCmd);
    assert.equal(c.readOnly, false, cwdCmd);
  }

  for (const opqCmd of [
    'env -iS"rm src/frozen.mjs" && touch safe.txt',
    'env --sp="rm src/frozen.mjs" && touch safe.txt',
    'env --unknown ls',
  ]) {
    const c = classifyShellCommand(opqCmd);
    assert.equal(c.opaque, true, opqCmd);
    assert.equal(c.readOnly, false, opqCmd);
  }
});

test('node --check, npm test, and git branch enforce strict safe-flag allowlists', () => {
  for (const ok of [
    'node --check index.mjs',
    'node --check --no-warnings --experimental-strip-types src/a.ts',
    'node --check --input-type=module src/a.mjs',
    'npm test',
    'npm run test',
    'npm test --silent',
    'npm test -w @adlc/core',
    'npm test --workspace=@adlc/core',
    'npm test -- --test-name-pattern=foo',
    'git branch -av',
    'git branch -l "feature/*"',
  ]) {
    assert.equal(classifyShellCommand(ok).readOnly, true, ok);
  }

  for (const blocked of [
    'node --check --trace-event-categories=v8 --trace-event-file-pattern=src/frozen.mjs foo.mjs',
    'node --check --cpu-prof --cpu-prof-name=src/frozen.mjs foo.mjs',
    'node --check --heap-prof --heap-prof-dir=src --heap-prof-name=frozen.mjs foo.mjs',
    'node --check --redirect-warnings=src/frozen.mjs foo.mjs',
    'node --check --run evil',
    'node --check ../outside.mjs',
    'npm test --script-shell=./evil.sh',
    'npm run test --script-shell=./evil.sh',
    'npm test --prefix=/tmp/evil',
    'npm test -C /tmp/evil',
    'npm test --userconfig=/tmp/evil.npmrc',
    'npm test --globalconfig=/tmp/evil.npmrc',
    'npm_config_script_shell=./evil.sh npm test',
    'git branch -l -aD main',
    'git branch --merged -fm old new',
    'git branch -l --unknown',
  ]) {
    assert.equal(classifyShellCommand(blocked).readOnly, false, blocked);
  }
});

test('opaque interpreters, compound/redirect smuggling, find -exec/-execdir, awk side-effects, xargs, and verb path extraction', () => {
  for (const opq of [
    'node evil.mjs > safe.txt',
    'node evil.mjs && touch safe.txt',
    'bash evil.sh > safe.txt',
    'echo cm0gc3JjL2Zyb3plbi5tanMK | base64 -d | bash > safe.txt',
    'python3 evil.py > safe.txt',
    './evil.sh > safe.txt',
    './echo > safe.txt',
    'find src -name dummy -execdir truncate -s 0 frozen.mjs \\;',
    'find safe.txt -exec awk \'BEGIN{print "x" > "src/frozen.mjs"}\' {} \\;',
    'find . -fprint src/frozen.mjs',
    'gawk -i inplace \'BEGIN { f="src/" "frozen.mjs"; print "x" > f }\' safe.txt',
    'gawk -i inplace \'{ system("rm src/frozen.mjs") }\' safe.txt',
    'xargs rm',
    'git --work-tree=src checkout-index -a',
    'git -C src rm frozen.mjs',
  ]) {
    const c = classifyShellCommand(opq);
    assert.equal(c.opaque, true, opq);
    assert.equal(c.readOnly, false, opq);
  }

  assert.equal(shellChangesCwd('find src -name dummy -execdir truncate -s 0 frozen.mjs \\;'), true);
  assert.equal(shellChangesCwd('git --work-tree=src checkout-index -a'), true);
  assert.equal(shellChangesCwd('git -C src rm frozen.mjs'), true);

  for (const [cmd, expectedPath] of [
    ['curl -s -osrc/frozen.mjs file:///tmp/safe.txt', 'src/frozen.mjs'],
    ['curl -sLosrc/frozen.mjs file:///tmp/safe.txt', 'src/frozen.mjs'],
    ['wget -Osrc/frozen.mjs https://example.com/a', 'src/frozen.mjs'],
    ['dd if=/dev/null of=CODEOWNERS', 'CODEOWNERS'],
    ['rm "src/my frozen.mjs" safe.txt', 'src/my frozen.mjs'],
    ['rm "src/a=b.mjs" safe.txt', 'src/a=b.mjs'],
    ['rm ~/voodootikigod/adlc/src/frozen.mjs', '~/voodootikigod/adlc/src/frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  const heredocWrite = classifyShellCommand('cat > test/a.test.mjs <<EOF\nchanged\nEOF');
  assert.equal(heredocWrite.mutating, true);
  assert.equal(heredocWrite.opaque, false);
  assert.ok(heredocWrite.paths.includes('test/a.test.mjs'));

  const unquotedHeredocExp = classifyShellCommand('cat <<EOF\n$(rm src/frozen.mjs)\nEOF');
  assert.equal(unquotedHeredocExp.expands, true);
  assert.equal(unquotedHeredocExp.readOnly, false);

  const quotedHeredoc = classifyShellCommand("cat <<'EOF'\n$LITERAL\nEOF");
  assert.equal(quotedHeredoc.expands, false);
  assert.equal(quotedHeredoc.readOnly, true);
});

test('POSIX # comments at word boundaries never hijack heredoc or quote state while preserving harmless comments', () => {
  for (const [cmd, expectedPath] of [
    ["ls # <<'EOF'\nrm src/frozen.mjs\nEOF", 'src/frozen.mjs'],
    ['ls # <<EOF\necho PWNED > src/frozen.mjs\nEOF', 'src/frozen.mjs'],
    ["ls # '\nrm src/frozen.mjs\n# '", 'src/frozen.mjs'],
    ['ls # "\nrm src/frozen.mjs\n# "', 'src/frozen.mjs'],
    ["echo hi # '\necho hi > src/frozen.mjs # '", 'src/frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  const harmless = classifyShellCommand('ls # trailing comment');
  assert.equal(harmless.readOnly, true);
  assert.equal(harmless.mutating, false);

  const realHeredocWithComment = classifyShellCommand("cat <<'EOF' # comment with '\nhello\nEOF");
  assert.equal(realHeredocWithComment.readOnly, true);
  assert.equal(realHeredocWithComment.expands, false);
});

test('sed s/// flag scanner skips spaces/tabs, and sed -i / gawk -i inplace / find -delete extract quoted paths with spaces and =', () => {
  for (const [cmd, expectedPath] of [
    ["sed -n 's/a/b/ i w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n 's/a/b/g i w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ['sed -i "s/ORIG/NEW/" "src/my frozen.mjs"', 'src/my frozen.mjs'],
    ['sed -i "s/ORIG/NEW/" "src/a=b.mjs"', 'src/a=b.mjs'],
    ['gawk -i inplace \'{ sub(/ORIG/, "NEW"); print }\' "src/my frozen.mjs"', 'src/my frozen.mjs'],
    ['find "src/my frozen.mjs" -delete', 'src/my frozen.mjs'],
    ['find -delete', '.'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  const sedExec = classifyShellCommand("sed -n 's/echo/echo/ i e' cmd.txt");
  assert.equal(sedExec.readOnly, false);
  assert.equal(sedExec.mutating, true);
  assert.equal(sedExec.opaque, true);
});

test('untrusted verb paths, dangerous env assignments, and non-read-only git commands are opaque everywhere', () => {
  for (const cmd of [
    './rm safe2.txt',
    './touch safe2.txt',
    './git status > safe2.txt',
    './sed && touch safe.txt',
    'env -- ./rm safe2.txt',
    './env rm safe2.txt',
    '/bin/../tmp/rm safe2.txt',
    'PATH=. touch safe2.txt',
    'env PATH=. touch safe2.txt',
    "AWKPATH=. gawk -i inplace '{print}' safe2.txt",
    'GIT_EXTERNAL_DIFF=./evil.sh git diff > safe2.txt',
    'env GIT_EXTERNAL_DIFF=./evil.sh git diff > safe2.txt',
    'NODE_OPTIONS=--import=./preload.mjs npm install --dry-run',
    'npm_config_script_shell=./evil.sh npm install --dry-run',
    'LD_PRELOAD=./evil.so touch safe.txt',
    'DYLD_INSERT_LIBRARIES=./evil.dylib touch safe.txt',
    "git -c alias.x='!rm -f src/frozen.mjs' x > safe.txt",
    'git -c diff.external=./evil.sh diff > safe.txt',
    'git -c diff.external=./evil.sh diff && touch safe.txt',
    'git -c core.pager=./evil.sh log -1 && touch safe.txt',
    'git archive -osrc/frozen.mjs HEAD > safe2.txt',
    'git archive -o"src/my frozen.mjs" HEAD && touch safe.txt',
    'git bundle create "src/my frozen.mjs" HEAD > safe2.txt',
    'git config core.pager ./evil.sh > safe2.txt',
    'git switch -f other && touch safe.txt',
    'git pull && touch safe.txt',
    'git diff --output=src/frozen.mjs && touch safe.txt',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }

  assert.equal(shellChangesCwd('CDPATH=. ls'), true);
  assert.equal(shellChangesCwd('GIT_DIR=.git git status'), true);
  assert.equal(shellChangesCwd('GIT_WORK_TREE=src git status'), true);

  const benignEnv = classifyShellCommand('NODE_ENV=test echo ok > safe.txt');
  assert.equal(benignEnv.mutating, true);
  assert.equal(benignEnv.opaque, false);
  assert.ok(benignEnv.paths.includes('safe.txt'));
});

test('npm test passthrough enforces strict safe allowlist, downloaders/filters guard write flags, and cp/install synthesize target directory paths', () => {
  for (const ok of [
    'npm test -- packages/core/test/shell.test.mjs',
    'npm test -- --test-reporter=spec packages/core/test/shell.test.mjs',
    'npm test -- --test-name-pattern=foo --test-timeout=5000',
    'npm test -- --watch=false',
    'npm test -- -t "unit case"',
  ]) {
    assert.equal(classifyShellCommand(ok).readOnly, true, ok);
  }

  for (const blocked of [
    'npm test -- --test-reporter=./evil.mjs ok.test.mjs',
    'npm test -- --test-reporter ./evil.mjs ok.test.mjs',
    'npm test -- ./evil_node.mjs',
    'npm test -- --prof --logfile=src/frozen.mjs',
    'npm test -- --inspect-brk',
    'npm test -- --report-on-fatalerror',
    'npm test -- -pe "1+1"',
    'npm test -- -r./evil.mjs',
    'npm test -- --unknown-flag',
  ]) {
    assert.equal(classifyShellCommand(blocked).readOnly, false, blocked);
  }

  for (const opq of [
    'curl -sO file:///tmp/CODEOWNERS',
    'curl -s --remote-name file:///tmp/CODEOWNERS',
    'curl -s --output-dir src -o frozen.mjs file:///tmp/payload.txt',
    'curl -s --output-dir src -O file:///tmp/frozen.mjs',
    'curl -s -K evil.cfg -o safe.txt file:///tmp/payload.txt',
    'curl -s -o "src/#1.mjs" "file:///tmp/{frozen}"',
    'wget https://example.com/CODEOWNERS',
    'wget -P src -O frozen.mjs https://example.com/x',
    'wget -i urls.txt -O safe.txt',
    'sort -osrc/frozen.mjs safe.txt && touch safe.txt',
    'sort -osrc/frozen.mjs safe.txt > safe2.txt',
    'sort -o "src/my frozen.mjs" safe.txt && touch safe.txt',
    'sort --compress-program=./evil.sh safe.txt > safe2.txt',
    'uniq safe.txt "src/my frozen.mjs" && touch safe.txt',
    'uniq in.txt "src/my frozen.mjs" > safe2.txt',
    'xxd -r in.hex > safe.txt',
    'xxd in.bin src/frozen.mjs',
    'cp -r alt/src .',
    'cp -R alt/src .',
    'cp -a alt/src .',
    'cp --rec alt/src .',
    'rsync -a alt/src/ src/',
    'rsync -r alt/src .',
    'rsync -e ./evil.sh src/a.mjs safe.txt',
    'rsync alt/src/ .',
  ]) {
    const c = classifyShellCommand(opq);
    assert.equal(c.readOnly, false, opq);
    assert.equal(c.opaque, true, `expected opaque=true for: ${opq}`);
  }

  for (const [cmd, expectedPath] of [
    ['cp frozen.mjs src', 'src/frozen.mjs'],
    ['cp frozen.mjs src/', 'src/frozen.mjs'],
    ['cp frozen.mjs src > safe.txt', 'src/frozen.mjs'],
    ['> safe.txt cp frozen.mjs src', 'src/frozen.mjs'],
    ['cp --target-directory=src frozen.mjs', 'src/frozen.mjs'],
    ['cp --target=src frozen.mjs', 'src/frozen.mjs'],
    ['cp -ftsrc frozen.mjs', 'src/frozen.mjs'],
    ['install frozen.mjs src', 'src/frozen.mjs'],
    ['install -m 0644 frozen.mjs src', 'src/frozen.mjs'],
    ['mv frozen.mjs src', 'src/frozen.mjs'],
    ['rsync frozen.mjs src', 'src/frozen.mjs'],
    ['rsync src/a.mjs test/a.test.mjs', 'test/a.test.mjs'],
    ['sort -osrc/frozen.mjs safe.txt', 'src/frozen.mjs'],
    ['uniq in.txt "src/my frozen.mjs"', 'src/my frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  assert.equal(classifyShellCommand('rsync src/a.mjs test/a.test.mjs').opaque, false);

  // Stdout-only sort/uniq/xxd redirected to a literal path stay transparent
  for (const cmd of ['sort safe.txt > out.txt', 'uniq safe.txt > out.txt', 'xxd in.bin > out.hex']) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.equal(c.opaque, false, cmd);
  }
});

test('POSIX line continuations, here-strings, and heredoc bodies never hide expansions, comments, redirects, or write options', () => {
  // Line continuations before expansions, process substitutions, comments, and heredoc delimiters
  for (const cmd of [
    'ls $\\\n(rm src/frozen.mjs)',
    'ls <\\\n(rm src/frozen.mjs)',
    'ls "$\\\n(rm src/frozen.mjs)"',
    'ls $\\\n{PATH}',
    'cat <<E\\\nOF\n$(rm src/frozen.mjs)\nEOF',
    'cat <<E\\\nOF\n`rm src/frozen.mjs`\nEOF',
    'cat <<\\\nEOF\n$(rm src/frozen.mjs)\nEOF',
    'cat <<EOF\n$\\\n(rm src/frozen.mjs)\nEOF',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.expands, true, cmd);
  }

  for (const [cmd, expectedPath] of [
    ["ls \\\n# <<'EOF'\nrm src/frozen.mjs\nEOF", 'src/frozen.mjs'],
    ["ls \\\n# '\nrm src/frozen.mjs\n# '", 'src/frozen.mjs'],
    ['ls \\\n# "\nrm src/frozen.mjs\n# "', 'src/frozen.mjs'],
    ['echo ok # comment \\\nrm src/frozen.mjs', 'src/frozen.mjs'],
    ["cat <<'EOF'\nx\\\nEOF\nrm src/frozen.mjs", 'src/frozen.mjs'],
    ["cat <<< 'EOF'\nrm src/frozen.mjs\nEOF", 'src/frozen.mjs'],
    ['cat <<<EOF\nrm src/frozen.mjs\nEOF', 'src/frozen.mjs'],
    ["ls <<<'EOF'\nrm src/frozen.mjs\nEOF", 'src/frozen.mjs'],
    ["cat <<'EOF' > safe.txt\n'\nEOF\necho PWNED > src/frozen.mjs", 'src/frozen.mjs'],
    ["cat <<'EOF'\n'\nEOF\necho PWNED > src/frozen.mjs", 'src/frozen.mjs'],
    ["cat <<'EOF' > safe.txt\n\"\nEOF\necho PWNED > src/frozen.mjs", 'src/frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  const heredocWriteOpt = classifyShellCommand("cat <<'EOF'\n'\nEOF\nnode --test --test-re\"\"porter-destination=src/frozen.mjs");
  assert.equal(heredocWriteOpt.readOnly, false);
  assert.equal(heredocWriteOpt.writeOption, true);
  assert.equal(heredocWriteOpt.opaque, true);

  // Literal backslash-newline inside single quotes stays preserved
  assert.deepEqual(shellTokens("echo 'a\\\nb'"), ['echo', 'a\\\nb']);
});

test('obfuscated mutating verbs/flags, strict allowlists, backup suffixes, printf -v, sudo -i/-s, find -follow, compound node destination, and config env vars fail closed', () => {
  for (const cmd of [
    // Obfuscated verbs and flags
    '\\rm -rf src',
    'r""m -rf src',
    'r\\\nm -rf src',
    '\\mv src moved_src',
    'm""v src moved_src',
    'find src "-de""lete"',
    'find src -de\\lete',
    "find src ! -name 'x;y' -delete",
    'find safe -follow -name frozen.mjs -delete',
    'find -files0-from=list.txt -delete',
    // Strict allowlist rejections for curl, wget, sort
    "curl -s -w '%output{src/frozen.mjs}PWNED' file:///tmp/safe.txt > safe2.txt",
    "curl -s --write-out '%output{src/frozen.mjs}PWNED' file:///tmp/safe.txt > safe2.txt",
    "curl -sw'%output{src/frozen.mjs}PWNED' file:///tmp/safe.txt > safe2.txt",
    'curl -s --libcurl "src/my frozen.mjs" file:///tmp/safe.txt > safe2.txt',
    'curl -v --stderr "src/my frozen.mjs" file:///tmp/safe.txt > safe2.txt',
    'curl -s --hsts "src/my frozen.mjs" file:///tmp/safe.txt > safe2.txt',
    'curl -s --alt-svc "src/my frozen.mjs" file:///tmp/safe.txt > safe2.txt',
    'curl -s --ssl-sessions "src/my frozen.mjs" file:///tmp/safe.txt > safe2.txt',
    'wget -O - -e "logfile=src/my frozen.mjs" http://127.0.0.1:1/x > safe2.txt',
    'wget -O - --execute "output_document = src/frozen.mjs" https://example.com > safe.txt',
    'wget --dir=src -O frozen.mjs http://127.0.0.1:1/x',
    'sort --com=./evil.sh -S 1K big.txt > safe2.txt',
    'sort --co=./evil.sh safe.txt > safe2.txt',
    'sort --ou="src/my frozen.mjs" safe.txt > safe2.txt',
    'sort --o="src/my frozen.mjs" safe.txt > safe2.txt',
    'sort --out "src/my frozen.mjs" safe.txt > safe2.txt',
    'sort --files0-from=list.txt > safe2.txt',
    // Strict allowlist rejections for cp, mv, install, ln, rsync, chmod, chown
    'cp --t=src frozen.mjs',
    'cp --t src frozen.mjs',
    'mv --t=src frozen.mjs',
    'install --t=src frozen.mjs',
    'ln --t=src -sf ../frozen.mjs',
    'cp -b --suffix=.mjs safe.txt src/frozen',
    'cp -b -S .mjs safe.txt src/frozen',
    'mv -b --suffix=.mjs safe.txt src/frozen',
    'install -b --suffix=.mjs safe.txt src/frozen',
    'ln -b --suffix=.mjs -sf safe.txt src/frozen',
    'cp frozen.mjs src --sparse always',
    'cp frozen.mjs src --no-preserve mode',
    'install -s --strip-program=./evil.sh frozen.mjs safe2.txt',
    'install -s --strip-p=./evil.sh frozen.mjs safe2.txt',
    'install frozen.mjs src --strip-program ./evil.sh',
    'rsync frozen.mjs src --timeout 10',
    'rsync --write-batch="src/my frozen.mjs" safe.txt safe2.txt',
    'rsync --only-write-batch="src/my frozen.mjs" safe.txt safe2.txt',
    'rsync --backup safe.txt safe2.txt',
    'ln -s src safe_link && echo x > safe_link/frozen.mjs',
    'chmod -R 755 src',
    'chmod --rec 755 src',
    'chmod -fR 000 src',
    'chmod --reference=ref src',
    'chown -R 0:0 src',
    // sed backup suffixes, BSD -i extension shifts, and gawk INPLACE_SUFFIX
    "sed -i.mjs 's/x/x/' src/frozen",
    "sed -i'src/*' 's/x/x/' frozen.mjs",
    "sed --in-place=.mjs 's/x/x/' src/frozen",
    "sed --in-place='src/*' 's/x/x/' frozen.mjs",
    "sed -i '' 's/a/b/w src/frozen.mjs' safe.txt",
    "sed -i '' '1e rm src/frozen.mjs' safe.txt",
    "sed -i bak '1e rm src/frozen.mjs' safe.txt",
    "sed -i 's/a/b/' '1e rm src/frozen.mjs' safe.txt",
    "sed -i 's/a/b/' 's/x/y/w src/frozen.mjs' safe.txt",
    'gawk -i inplace \'{ INPLACE_SUFFIX = ".mjs"; print }\' src/frozen',
    'gawk -i inplace \'{ inplace::suffix = ".mjs"; print }\' src/frozen',
    // printf -v, sudo -i/-s, compound node --test destination, and config env vars
    'printf -v PATH . && touch safe2.txt',
    'printf -vPATH . && touch safe2.txt',
    'sudo -i rm src/frozen.mjs',
    'sudo --login ls',
    'sudo -s "rm src/frozen.mjs"',
    'sudo --shell ls',
    'node --test --test-reporter=spec --test-reporter-destination="src/my frozen.mjs" test/ok.test.mjs > safe2.txt',
    'node --test --test-reporter=spec --test-reporter-destination="src/a=b.mjs" test/ok.test.mjs > safe2.txt',
    'HOME=. git diff > safe2.txt',
    'XDG_CONFIG_HOME=. git diff > safe2.txt',
    'CURL_HOME=. curl -s file:///tmp/safe.txt > safe2.txt',
    'WGETRC=.wgetrc wget -O - http://127.0.0.1:1/x > safe2.txt',
    'RIPGREP_CONFIG_PATH=./rg.cfg rg ORIGINAL safe.txt > safe2.txt',
    'SIMPLE_BACKUP_SUFFIX=.mjs cp -f safe.txt src/frozen',
    'VERSION_CONTROL=simple cp -f safe.txt src/frozen',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }

  assert.equal(shellChangesCwd('sudo -i ls'), true);
  assert.equal(shellChangesCwd('sudo --login ls'), true);
  assert.equal(classifyShellCommand('printf -v PATH .').mutating, true);

  // Positive transparent controls stay non-opaque and extract expected targets
  for (const [cmd, expectedPath] of [
    ["sed -i 's/a/b/' safe.txt", 'safe.txt'],
    ["sed -i 's/a/b/' file1.txt file2.txt", 'file2.txt'],
    ['curl -s -L -o safe.txt https://example.com', 'safe.txt'],
    ['wget -q -O safe.txt https://example.com', 'safe.txt'],
    ['sort -rn -k1,1 safe.txt > out.txt', 'out.txt'],
    ['cp -f frozen.mjs src', 'src/frozen.mjs'],
    ['mv -f frozen.mjs src', 'src/frozen.mjs'],
    ['install -m 0644 frozen.mjs src', 'src/frozen.mjs'],
    ['ln -sf safe.txt dest.txt', 'dest.txt'],
    ['rsync -v src/a.mjs test/a.test.mjs', 'test/a.test.mjs'],
    ['chmod -f 755 safe.txt', 'safe.txt'],
    ['rm src/fro""zen.mjs', 'src/frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.equal(c.opaque, false, `expected opaque=false for: ${cmd}`);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }
});

test('CR handling preserves POSIX LF-only line continuations and literal heredoc delimiters', () => {
  for (const [cmd, expectedPath] of [
    ['ls \\\r\nrm src/frozen.mjs', 'src/frozen.mjs'],
    ['git status \\\r\nrm src/frozen.mjs', 'src/frozen.mjs'],
    ['cat safe.txt \\\r\nrm src/frozen.mjs', 'src/frozen.mjs'],
    ['ls "ok\\\r\n" \\\r\nrm src/frozen.mjs', 'src/frozen.mjs'],
    ["cat <<'EOF\r'\nEOF\r\nrm src/frozen.mjs", 'src/frozen.mjs'],
    ["cat <<-'EOF\r'\n\tEOF\r\nrm src/frozen.mjs", 'src/frozen.mjs'],
    ['cat <<EOF\r\nEOF\r\nrm src/frozen.mjs', 'src/frozen.mjs'],
    ["cat <<'' > safe.txt\n'\n\necho PWNED > src/frozen.mjs", 'src/frozen.mjs'],
    ['cat <<"" > safe.txt\n"\n\necho PWNED > src/frozen.mjs', 'src/frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  for (const unterminated of [
    "cat <<'EOF'\nno closing delimiter",
    "cat <<'EOF\r'\nEOF\nrm src/frozen.mjs",
    "cat <<'' > safe.txt\nno blank line",
    'ls "unterminated',
  ]) {
    const c = classifyShellCommand(unterminated);
    assert.equal(c.readOnly, false, unterminated);
    assert.equal(c.opaque, true, unterminated);
  }
});

test('Bash variable-FD redirects and arithmetic commands fail closed without spoofing heredocs', () => {
  for (const cmd of [
    'pwd {PATH}<safe.txt && cat safe.txt',
    'echo ok {PATH}>safe.txt && touch safe2.txt',
    'pwd {arr[0]}<safe.txt',
    '(( cat << 2 )) > safe.txt\nrm src/frozen.mjs\n2',
    '(( (1 + 2) << 3 )) > safe.txt\nrm src/frozen.mjs\n3',
    '(( PATH=10 )) && cat safe.txt',
    'echo $(( 1 << 2 )) > safe.txt\nrm src/frozen.mjs\n2',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, cmd);
    assert.equal(c.expands, true, cmd);
  }

  const arithFollowedByRm = classifyShellCommand('(( cat << 2 )) > safe.txt\nrm src/frozen.mjs\n2');
  assert.equal(arithFollowedByRm.mutating, true);
  assert.ok(arithFollowedByRm.paths.includes('src/frozen.mjs'));
});

test('GNU sed whitespace-terminated branch/label/version commands and BSD -e ... -i backup suffixes fail closed', () => {
  for (const cmd of [
    "sed -n ':x e ./evil.sh' safe.txt",
    "sed -n 'v 4.0 e ./evil.sh' safe.txt",
    "sed -n 't x e ./evil.sh\n:x' safe.txt",
    "sed -n 's/hello/hello/; T x e ./evil.sh\n:x' safe.txt",
    "sed -n '2b x e ./evil.sh\n:x' safe.txt",
    "sed -e 's/a/a/' -i .mjs src/frozen",
    "sed -e 's/a/b/' -i bak src/frozen",
    "sed -e 's/a/b/' -i 'src/*' frozen.mjs",
    "sed --expression='s/a/b/' --in-place .mjs src/frozen",
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.equal(c.opaque, true, cmd);
  }

  for (const [cmd, expectedPath] of [
    ["sed -n ':x w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n 'v 4.0 w src/frozen.mjs' safe.txt", 'src/frozen.mjs'],
    ["sed -n 't x w src/frozen.mjs\n:x' safe.txt", 'src/frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  assert.equal(classifyShellCommand("sed -n ':done; p' safe.txt").readOnly, true);
  assert.equal(classifyShellCommand("sed -n 'b done\n:done\np' safe.txt").readOnly, true);
  const gnuInPlaceExpr = classifyShellCommand("sed -i -e 's/a/b/' safe.txt");
  assert.equal(gnuInPlaceExpr.mutating, true);
  assert.equal(gnuInPlaceExpr.opaque, false);
  assert.ok(gnuInPlaceExpr.paths.includes('safe.txt'));
});

test('adlc hollow-test, find -delete redirects, 1-positional ln, git global allowlist, GIT_*/TMPDIR, npm, mktemp, and file flags', () => {
  // adlc hollow-test strict flag allowlist and nested --test-cmd validation
  for (const ok of [
    'adlc hollow-test --test-cmd "npm test"',
    'adlc hollow-test --test-cmd="node --test test/a.test.mjs" --base main --json --dry-run',
    'adlc hollow-test --base main --max 5 --timeout-ms 5000 --files src/a.mjs',
  ]) {
    assert.equal(classifyShellCommand(ok).readOnly, true, ok);
  }

  for (const bad of [
    'adlc hollow-test --test-cmd "rm src/frozen.mjs" --base main',
    'adlc hollow-test --test-cmd "true" --file-test-map \'{"app.mjs":"rm src/frozen.mjs"}\' --base main',
    'adlc hollow-test --test-cmd "npm test" --file-test-map \'{"app.mjs":"rm src/frozen.mjs"}\'',
    'adlc hollow-test --test-cmd "npm test && rm src/frozen.mjs"',
    'adlc hollow-test --test-cmd "node --test --test-reporter-destination=src/frozen.mjs"',
    'adlc hollow-test --test-cmd "NODE_OPTIONS=--import=./evil.mjs npm test"',
    'adlc hollow-test --record --ticket T1',
    'adlc hollow-test --unknown-flag',
    // find -delete with embedded redirections
    'find src 2>&1 -delete',
    'find src -name frozen.mjs 2>&1 -delete',
    'find src > safe2.txt 2>&1 -delete',
    'find src 1>&2 -delete',
    'find src > safe2.txt -delete',
    // git global flag allowlist rejections
    'git --attr-source status -c diff.external=./evil.sh diff > safe2.txt',
    'git --attr-source status clean -fd src > safe2.txt',
    'git --attr-source=HEAD diff',
    'git --bare diff > safe2.txt',
    'git -p diff',
    'git --paginate log',
    'git --unknown-flag status',
    // GIT_* and TMPDIR env vars
    'GIT_DIFF_OPTS=--ext-diff git diff > safe2.txt',
    'GIT_TRACE="src/my frozen.mjs" git status > safe2.txt',
    'GIT_TRACE2="src/my frozen.mjs" git status > safe2.txt',
    'GIT_TRACE2_EVENT="src/my frozen.mjs" git status > safe2.txt',
    'GIT_TRACE2_PERF="src/my frozen.mjs" git status > safe2.txt',
    'GIT_TRACE_PERFORMANCE="src/my frozen.mjs" git status > safe2.txt',
    'GIT_TRACE_SETUP="src/my frozen.mjs" git status > safe2.txt',
    'TMPDIR=src sort safe.txt > safe2.txt',
    // npm mutating / opaque forms
    'npm install',
    'npm install --offline --no-audit --no-fund',
    'npm install --offline --no-audit --no-fund ./safe_pkg',
    'npm install ./safe_pkg',
    'npm install file:./safe_pkg',
    'npm install evil.tgz',
    'npm install left-pad && touch safe.txt',
    'npm i left-pad',
    'npm ci',
    'npm update',
    'npm uninstall left-pad',
    'npm add left-pad',
    'npm remove left-pad',
    'npm rebuild',
    'npm --prefix /tmp install left-pad',
    // mktemp opacity
    'mktemp',
    'mktemp -p src',
    'mktemp --tmpdir=src tmp.XXXXXX',
    'mktemp --tmpdir=src',
    'TMPDIR=src mktemp -t tmp.XXXXXX',
    // file compile / magic-file flags
    'file -C -m safe.txt > safe2.txt',
    'file -C safe.txt',
    'file --compile safe.txt',
    'file -Cm safe.txt > safe2.txt',
    'file -m custom.magic safe.txt > safe2.txt',
    'file --magic-file=custom.magic safe.txt > safe2.txt',
  ]) {
    const c = classifyShellCommand(bad);
    assert.equal(c.readOnly, false, bad);
    assert.equal(c.opaque, true, `expected opaque=true for: ${bad}`);
  }

  // 1-positional ln emits CWD basename target alongside source
  for (const [cmd, expectedBase] of [
    ['ln -sf safe/frozen.mjs', 'frozen.mjs'],
    ['ln -f safe/frozen.mjs', 'frozen.mjs'],
    ['ln -sf safe/.gitattributes', '.gitattributes'],
    ['ln -sf ../safe/frozen.mjs', 'frozen.mjs'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.ok(c.paths.includes(expectedBase), `expected ${expectedBase} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }
  assert.equal(classifyShellCommand('ln -sf .').opaque, true);

  // Bare single registry npm install emits manifest targets for rail matching
  const bareNpm = classifyShellCommand('npm install left-pad');
  assert.equal(bareNpm.mutating, true);
  assert.equal(bareNpm.opaque, false);
  assert.ok(bareNpm.paths.includes('package.json'));
  assert.ok(bareNpm.paths.includes('package-lock.json'));

  // Safe stdout-only file and git --no-pager redirected stay transparent
  const safeFile = classifyShellCommand('file -b safe.txt > out.txt');
  assert.equal(safeFile.mutating, true);
  assert.equal(safeFile.opaque, false);
  const safeGit = classifyShellCommand('git --no-pager diff > out.txt');
  assert.equal(safeGit.mutating, true);
  assert.equal(safeGit.opaque, false);
});

test('adlc preflight and rails-guard enforce strict flag allowlists and block dash-prefixed --base', () => {
  for (const ok of [
    'adlc preflight --json',
    'adlc preflight --test-cmd "npm test" --json',
    'adlc preflight --base main --no-mutation --skip-mutation --json',
    'adlc preflight --help',
    'adlc rails-guard --ticket T1 --json',
    'adlc rails-guard --base main --rails src/frozen.mjs --json',
    'adlc rails-guard --quiet --strict --json',
  ]) {
    const c = classifyShellCommand(ok);
    assert.equal(c.readOnly, true, ok);
    assert.equal(c.opaque, false, ok);
  }

  for (const bad of [
    'adlc preflight --test-cmd "rm src/frozen.mjs"',
    'adlc preflight --test-cmd="echo PWNED > src/frozen.mjs"',
    'adlc preflight --test-cmd "rm src/frozen.mjs" > safe2.txt',
    'adlc preflight --dir src',
    'adlc preflight --dir=src',
    'adlc preflight --worktrees',
    'adlc preflight --base=--output=src/frozen.mjs',
    'adlc preflight --base --ext-diff',
    'adlc preflight --unknown-flag',
    'adlc preflight extra-positional',
    'adlc rails-guard --rails src/frozen.mjs --base=--output=src/frozen.mjs',
    'adlc rails-guard --rails foo --base=--output=src/frozen.mjs > safe2.txt',
    'adlc rails-guard --rails src/frozen.mjs --base=--ext-diff',
    'adlc rails-guard --rails src/frozen.mjs --base --no-text',
    'adlc rails-guard --rails src/frozen.mjs --base " --output=src/frozen.mjs"',
    'adlc rails-guard --dir src',
    'adlc rails-guard --sanctioned-add src/frozen.mjs',
    'adlc rails-guard --ticket T1 --record --json',
    'adlc rails-guard --unknown-flag',
    'adlc hollow-test --test-cmd "npm test" --base=--output=src/frozen.mjs',
    'adlc hollow-test --test-cmd "npm test" --base --ext-diff',
  ]) {
    const c = classifyShellCommand(bad);
    assert.equal(c.readOnly, false, bad);
    assert.equal(c.opaque, true, `expected opaque=true for: ${bad}`);
  }
});

test('rg --hostname-bin, test -v/[, dangerous OpenSSL/ADLC/resolver env vars, non-word command suffixes, non-POSIX whitespace, and quoted-newline expansions fail closed', () => {
  for (const cmd of [
    'rg --hostname-bin ./evil.sh --hyperlink-format="file://{host}{path}" hello safe.txt',
    'rg --hostname-bin=./evil.sh --hyperlink-format="file://{host}{path}" hello safe.txt',
    'rg --hostname""-bin ./evil.sh --hyperlink-format="file://{host}{path}" hello safe.txt',
    'rg --hostname-bin ./evil.sh --hyperlink-format="file://{host}{path}" hello safe.txt > safe2.txt',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, cmd);
    assert.equal(c.writeOption, true, cmd);
  }

  for (const cmd of [
    "test -v 'a[$(rm src/frozen.mjs)]' > safe2.txt",
    "test -v 'a[$(rm src/frozen.mjs)]' || touch safe2.txt",
    "test ! -v 'a[PATH=10]'",
    "test -R 'a[$(rm src/frozen.mjs)]'",
    "[ -v 'a[$(rm src/frozen.mjs)]' ] > safe2.txt",
    "[[ -v 'a[$(rm src/frozen.mjs)]' ]]",
    'OPENSSL_CONF="evil.cnf" curl -s https://127.0.0.1:1 > safe2.txt',
    'OPENSSL_MODULES="/tmp" curl -o safe2.txt https://127.0.0.1:1',
    'OPENSSL_ENGINES="/tmp" wget -O safe2.txt https://127.0.0.1:1',
    'GCONV_PATH="/tmp" curl -s https://127.0.0.1:1 > safe2.txt',
    'HOSTALIASES="/tmp/hosts" curl -s https://127.0.0.1:1 > safe2.txt',
    'RES_OPTIONS="debug" curl -s https://127.0.0.1:1 > safe2.txt',
    'ADLC_DIR=src adlc preflight --json',
    'ADLC_CONFIG=evil.json adlc preflight --json',
    'ADLC_ROOT=/tmp adlc preflight --json',
    "sed\r-n '1e id' safe.txt",
    "sed\u000b-n '1e id' safe.txt",
    "sed\u00A0-n '1e id' safe.txt",
    'git\rdiff --ext-diff',
    'git\rshow --textconv',
    'adlc\rrails-guard --record',
    '\r',
    'ls\r',
    'cat safe.txt ; \r',
    'ls\u000b',
    'ls\f',
    'ls\u00A0',
    'ls\u2000',
    'ls\uFEFF',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, JSON.stringify(cmd));
    assert.equal(c.opaque, true, `expected opaque=true for: ${JSON.stringify(cmd)}`);
  }

  for (const cmd of [
    'ls-evil',
    'ls.sh',
    'cat-evil',
    'pwd-pwn',
    'grep-evil',
    'wc-evil',
    'nl-evil',
    'ls+evil',
    'cat@evil',
    'git status-evil',
    'adlc run p4-evil',
  ]) {
    assert.equal(shellIsPositivelyReadOnly(cmd), false, cmd);
    assert.equal(classifyShellCommand(cmd).readOnly, false, cmd);
  }

  for (const cmd of [
    "rm src/{'a\nb',frozen.mjs}",
    'rm src/{"a\nb",frozen.mjs}',
    "truncate -s 0 src/{'a\nb',frozen.mjs}",
    "sed -i 's/a/b/' src/{'a\nb',frozen.mjs}",
    "rm src/['a\nb'f]rozen.mjs",
    'rm src/["a\nb"f]rozen.mjs',
    "truncate -s 0 src/['a\nb'f]rozen.mjs",
    'rm src/[]f]rozen.mjs',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, JSON.stringify(cmd));
    assert.equal(c.expands, true, `expected expands=true for: ${JSON.stringify(cmd)}`);
  }
});

test('classifyShellCommand completes in linear time (<500ms) on 50KB adversarial bracket, brace, newline, and keyword inputs', () => {
  classifyShellCommand('git status');
  const cases = [
    ['50KB open brackets', '['.repeat(50_000)],
    ['50KB open braces', '{'.repeat(50_000)],
    ['48KB brace-ident-bracket', '{a['.repeat(16_000)],
    ['50KB nested brace-ident-brackets', '{a[[['.repeat(10_000)],
    ['40KB balanced nested varfd brackets', `${'{a['.repeat(10_000)}${']'.repeat(10_000)}`],
    ['48KB nested brace-comma', `${'{a,'.repeat(16_000)}}`],
    ['50KB newlines', '\n'.repeat(50_000)],
    ['50KB CRLF newlines', '\r\n'.repeat(25_000)],
    ['50KB node words', 'node '.repeat(10_000)],
    ['50KB sh words', 'sh '.repeat(16_666)],
    ['50KB open calls', 'open('.repeat(10_000)],
  ];
  for (const [label, input] of cases) {
    const t0 = performance.now();
    classifyShellCommand(input);
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 500, `${label} took ${elapsedMs.toFixed(1)}ms (expected <500ms)`);
  }
});

test('Ruby interpolation in double-quoted File.write literals and gawk/awk -i inplace CWD hijack fail closed as opaque', () => {
  for (const cmd of [
    'ruby -e \'File.write("safe2.txt", "#{File.write(%w[src/frozen.mjs][0],%w[PWN][0])}")\'',
    'ruby -e \'File.write("safe2.txt", "#{File.delete(File.join(*%w[src frozen.mjs]))}")\'',
    'ruby -e \'File.write("safe2.txt", "#@ivar")\'',
    'ruby -e \'File.write("safe2.txt", "#@@cvar")\'',
    'ruby -e \'File.write("safe2.txt", "#$gvar")\'',
    'node -e \'require("fs").writeFileSync("safe2.txt", "a\u0000b")\'',
    'python3 -c \'open("safe2.txt", "w").write("a\u0000b")\'',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }

  for (const cmd of [
    'ruby -e \'File.write("test/a.test.mjs", "plain")\'',
    'ruby -e "File.write(\'test/a.test.mjs\', \'plain\')"',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.equal(c.opaque, false, `expected opaque=false for: ${cmd}`);
    assert.ok(c.paths.includes('test/a.test.mjs'), cmd);
  }

  for (const cmd of [
    'gawk -i inplace \'{print}\' safe.txt',
    'gawk -iinplace \'{print}\' safe.txt',
    'awk -i inplace \'{print}\' safe.txt',
    'gawk --include inplace \'{print}\' safe.txt',
    'gawk --include=inplace \'{print}\' safe.txt',
    'gawk -l evil \'{print}\' safe.txt',
    'gawk --load=evil \'{print}\' safe.txt',
    'gawk -f evil.awk safe.txt',
    'gawk -E evil.awk safe.txt',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }
  const awkInPlacePaths = classifyShellCommand('gawk -i inplace \'{print}\' "src/my frozen.mjs"');
  assert.equal(awkInPlacePaths.opaque, true);
  assert.ok(awkInPlacePaths.paths.includes('src/my frozen.mjs'));
});

test('absolute, UNC, Windows-drive, and URI paths are rejected across node --test, node --check, npm test, and adlc read-only subcommands', () => {
  for (const cmd of [
    'node --test /tmp/outside/pwn.test.mjs',
    'node --test /dev/null',
    'node --test //host/share/pwn.test.mjs',
    'node --test C:\\tmp\\pwn.test.mjs',
    'node --test C:/tmp/pwn.test.mjs',
    'node --test file:///tmp/pwn.test.mjs',
    'node --check /tmp/outside/pwn.mjs',
    'node --check file:///tmp/outside/pwn.mjs',
    'npm test -- /tmp/outside/pwn.test.mjs',
    'npm run test -- /tmp/outside/pwn.test.mjs',
    'npm test -- C:/tmp/pwn.test.mjs',
    'npm test -w /tmp/outside',
    'npm test --workspace=/tmp/outside',
    'npm test --workspace=file:///tmp/outside',
    'adlc preflight --test-cmd "node --test /tmp/outside/pwn.test.mjs"',
    'adlc preflight --test-cmd "npm test -- /tmp/outside/pwn.test.mjs"',
    'adlc hollow-test --base HEAD~1 --test-cmd "node --test /tmp/outside/pwn.test.mjs"',
    'adlc hollow-test /tmp/outside/pwn.mjs',
    'adlc hollow-test --files /tmp/outside/pwn.mjs',
    'adlc hollow-test --files src/a.mjs,/tmp/outside/pwn.mjs',
    'adlc rails-guard --tickets /tmp/fake-tickets.json --json',
    'adlc rails-guard --tickets file:///tmp/fake-tickets.json --json',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
  }

  for (const cmd of [
    'node --test ./test/a.test.mjs',
    'node --check ./index.mjs',
    'npm test --workspace @adlc/core',
    'npm test -- test/a.test.mjs',
    'adlc preflight --test-cmd "node --test test/a.test.mjs" --json',
    'adlc hollow-test --base HEAD~1 --files src/a.mjs,src/b.mjs --test-cmd "npm test"',
    'adlc rails-guard --tickets .adlc/tickets.json --json',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, true, `expected readOnly=true for: ${cmd}`);
  }
});

test('PERLLIB, interpreter prefixes, tool-config env vars, nested/quoted varfd redirects, and embedded NUL bytes fail closed', () => {
  for (const cmd of [
    'PERLLIB=./safe_perl shasum safe.txt > safe2.txt',
    'env PERLLIB=./safe_perl shasum safe.txt > safe2.txt',
    'PERLLIB=./safe_perl shasum safe.txt && touch safe2.txt',
    'PERL5DB="BEGIN{}" shasum safe.txt > safe2.txt',
    'PERL_LOCAL_LIB_ROOT=./p shasum safe.txt > safe2.txt',
    'PYTHONHOME=./py python3 --version',
    'RUBYPATH=./rb ruby --version',
    'AWKREADONLY=1 awk --version',
    'GREP_OPTIONS=--directories=recurse grep foo safe.txt > safe2.txt',
    'LOCALDOMAIN=evil curl -s https://example.com > safe2.txt',
    'NODE_REDIRECT_WARNINGS=src/frozen.mjs node --test',
    'NODE_ICU_DATA=./icu node --test',
    'KRB5_TRACE=src/frozen.mjs curl -s https://example.com > safe2.txt',
    'TAR_OPTIONS=--checkpoint-action=exec=sh ls',
    'ADLC_TICKET_STORE=/tmp/fake.json adlc rails-guard --json',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }

  for (const cmd of [
    'pwd {a[0]}<safe.txt',
    'pwd {a[b[0]]}<safe.txt',
    'pwd {a[b[c[0]]]}<safe.txt',
    "pwd {a[']']}<safe.txt",
    'pwd {a["]"]}<safe.txt',
    'pwd {a["]\\""]}<safe.txt',
    'pwd {a[\\]]}<safe.txt',
    "pwd {a[$'\\'']}<safe.txt",
    'pwd {a[b[0]]}>safe.txt',
  ]) {
    assert.equal(shellHasOpaqueMutation(cmd), true, `expected opaque=true for: ${cmd}`);
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, cmd);
  }
  assert.equal(shellHasOpaqueMutation("echo {x} '{a[0]}<safe.txt'"), false);

  for (const cmd of [
    'rm src/fro\u0000zen.mjs',
    'rm src/frozen.mjs\u0000.safe',
    'echo pwn > src/fro\u0000zen.mjs',
    'cp src/safe.mjs src/fro\u0000zen.mjs',
    "sed -i 's/1/2/' src/fro\u0000zen.mjs",
    "sed -n '1w src/fro\u0000zen.mjs' safe.txt",
    'ls \u0000a',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, JSON.stringify(cmd));
    assert.equal(c.opaque, true, `expected opaque=true for NUL cmd: ${JSON.stringify(cmd)}`);
    assert.equal(shellIsPositivelyReadOnly(cmd), false, JSON.stringify(cmd));
    assert.equal(shellHasOpaqueMutation(cmd), true, JSON.stringify(cmd));
  }
});

test('analyzeCopyMoveArgs stays O(N) on many -t flags and awk/sed handle 150K post-double-dash args without RangeError', () => {
  const singleT = classifyShellCommand('cp -t src a.mjs b.mjs');
  assert.equal(singleT.opaque, true);
  assert.ok(singleT.paths.includes('src/a.mjs'));
  assert.ok(singleT.paths.includes('src/b.mjs'));

  assert.equal(classifyShellCommand('ln .').opaque, true);
  assert.equal(classifyShellCommand('ln ..').opaque, true);

  for (const verb of ['cp', 'mv', 'ln', 'install']) {
    const repeated = `${verb} ${'-ta '.repeat(2000)}${'b '.repeat(2000)}`;
    const t0 = performance.now();
    const res = classifyShellCommand(repeated);
    const ms = performance.now() - t0;
    assert.equal(res.opaque, true, verb);
    assert.ok(ms < 500, `${verb} repeated -t took ${ms.toFixed(1)}ms`);
    assert.ok(res.paths.length < 10, `${verb} repeated -t paths=${res.paths.length}`);
  }

  const distinct = `cp ${Array.from({ length: 1000 }, (_, i) => `-td${i}`).join(' ')} ${Array.from({ length: 1000 }, (_, i) => `f${i}`).join(' ')}`;
  const t1 = performance.now();
  const distinctRes = classifyShellCommand(distinct);
  const distinctMs = performance.now() - t1;
  assert.equal(distinctRes.opaque, true);
  assert.ok(distinctMs < 500, `distinct -t took ${distinctMs.toFixed(1)}ms`);
  assert.ok(distinctRes.paths.length <= 2500, `expected O(N) paths, got ${distinctRes.paths.length}`);

  for (const cmd of [`awk -- ${'a '.repeat(150_000)}`, `sed -- ${'a '.repeat(150_000)}`]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false);
  }
});

test('verb-aware version/help guard rejects stdin-executing flags, pipes, input redirects, and env assignments on shells and interpreters', () => {
  for (const cmd of [
    `echo 'open("src/frozen.mjs","w").write("x")' | python3 -v > safe2.txt`,
    `python3 -v > safe2.txt <<'EOF'\nopen("src/frozen.mjs","w").write("x")\nEOF`,
    `python3 -v <<< 'open("src/frozen.mjs","w").write("x")' && touch safe2.txt`,
    `bash -v <<< 'echo x > src/frozen.mjs'`,
    `bash -h <<< 'echo x > src/frozen.mjs'`,
    `dash -v <<'EOF'\necho x > src/frozen.mjs\nEOF`,
    `sh -v <<'EOF'\necho x > src/frozen.mjs\nEOF`,
    `ruby -v <<< 'File.write("src/frozen.mjs","x")'`,
    `lua -v <<< 'print(1)'`,
    'python3 -v',
    'bash -v',
    'bash -h',
    'python3 --version < safe.txt > safe2.txt',
    'echo hi | python3 --version > safe2.txt',
    'NODE_ENV=test python3 --version > safe2.txt',
    'python3 -V --help',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.equal(shellHasOpaqueMutation(cmd), true, `expected shellHasOpaqueMutation=true for: ${cmd}`);
  }

  for (const safeVersion of ['python3 --version', 'python3 -V', 'node -v', 'bash --version', 'ruby --version']) {
    const c = classifyShellCommand(safeVersion);
    assert.equal(c.opaque, false, `expected opaque=false for standalone ${safeVersion}`);
    assert.equal(c.mutating, false, `expected mutating=false for standalone ${safeVersion}`);
  }
});

test('interpreter mutation detection is scoped to interpreter verbs and strict SAFE_ENV_VARS allowlist rejects arbitrary env assignments', () => {
  for (const cmd of [
    `flock safe.txt -c 'echo x > src/frozen.mjs # File.write'`,
    `flock safe.txt -c 'echo x > src/frozen.mjs # open("x","w")'`,
    `flock safe.txt -c 'echo x > src/frozen.mjs # node writeFile'`,
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, false, `unrelated verb must not trigger interpreter mutation: ${cmd}`);
  }

  for (const cmd of [
    `FOO=File.write script -q -c 'echo x > src/frozen.mjs' /dev/null`,
    'FOO=File.write adlc gate-manifest verify',
    'FOO=File.write git format-patch -1 -o src',
    `env SHELLOPTS=xtrace PS4='$(echo x > src/frozen.mjs)' python3 --version > safe2.txt`,
    `PYENV_DEBUG=1 PS4='$(echo x > src/frozen.mjs)' python3 --version > safe2.txt`,
    'PYENV_HOOK_PATH=./safe_hooks python3 --version > safe2.txt',
    'env PYENV_HOOK_PATH=./safe_hooks python3 --version > safe2.txt',
    `BASHOPTS=xtrace PS4='$(id)' echo ok > safe2.txt`,
    'PROMPT_COMMAND="rm src/frozen.mjs" echo ok > safe2.txt',
    `env 'BASH_FUNC_echo%%=() { rm src/frozen.mjs; }' echo ok > safe2.txt`,
    'ASDF_DIR=./x echo ok > safe2.txt',
    'MISE_CONFIG_FILE=./x echo ok > safe2.txt',
    'RBENV_ROOT=./x echo ok > safe2.txt',
    'FOO=bar echo ok > safe2.txt',
    'p=bar echo ok > safe2.txt',
    'p=bar; echo ok > safe2.txt',
    'SHELLOPTS=xtrace; echo "$x" > safe2.txt',
    'npm_config_script_shell=./evil.sh; echo "$x" > safe2.txt',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }

  // Allowlisted benign env vars remain non-opaque on transparent commands
  for (const cmd of [
    'NODE_ENV=test echo ok > safe2.txt',
    'CI=1 LANG=C echo ok > safe2.txt',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, true, cmd);
    assert.equal(c.opaque, false, cmd);
  }

  // Single-segment non-mutating scripts and bare single-package npm install preserve existing contract
  assert.equal(shellHasOpaqueMutation('./script.sh'), false);
  assert.equal(shellHasOpaqueMutation('../bin/x'), false);
  const npmInstall = classifyShellCommand('npm install left-pad');
  assert.equal(npmInstall.mutating, true);
  assert.equal(npmInstall.opaque, false);
  assert.ok(npmInstall.paths.includes('package.json'));
});

test('analyzeCopyMoveArgs enforces O(N) time and memory on single long destinations, duplicate sources, and long slash prefixes', () => {
  const srcs = Array.from({ length: 4500 }, (_, i) => `f${i}`).join(' ');
  const isWin32 = process.platform === 'win32';
  for (const [label, cmd, expectOpaque] of [
    ['cp long positional dest', `cp ${srcs} ${'d'.repeat(25_000)}`, true],
    ['cp long -t dest', `cp -t ${'d'.repeat(25_000)} ${srcs}`, true],
    ['cp dup sources + trailing slash dest', `cp ${'a '.repeat(12_500)}${'/'.repeat(12_500)}`, false],
    ['cp dup sources + backslash dest', `cp ${'a '.repeat(12_500)}${'\\\\'.repeat(12_500)}`, !isWin32],
    ['cp long leading-slash source', `cp ${'/'.repeat(25_000)}a b`, false],
  ]) {
    const t0 = performance.now();
    const res = classifyShellCommand(cmd);
    const ms = performance.now() - t0;
    assert.equal(res.opaque, expectOpaque, label);
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
    const totalPathBytes = res.paths.reduce((acc, p) => acc + p.length, 0);
    assert.ok(totalPathBytes < 1_000_000, `${label} path bytes=${totalPathBytes} exceeded O(N) bound`);
  }
});

test('isReadOnlyNodeCheck and isReadOnlyNodeTest reject positional-before-flag and flag-after-positional invocations', () => {
  for (const cmd of [
    'node safe.mjs --check',
    'node safe.mjs -c',
    'node safe.mjs --no-warnings --check',
    'node safe.mjs --input-type=module -c',
    'node --experimental-strip-types safe.mjs --check',
    'node -- safe.mjs --check',
    'node --check safe.mjs --no-warnings',
    'node safe.mjs --check > safe2.txt',
    'node safe.mjs -c && touch safe2.txt',
    'node --che""ck safe.mjs',
    'node safe.mjs --test',
    'node --no-warnings safe.mjs --test',
    'node --test test/a.test.mjs --test-only',
    'node --test test/a.test.mjs --test-name-pattern foo',
    'node --te""st test/a.test.mjs',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }

  for (const cmd of [
    'node --check safe.mjs',
    'node -c safe.mjs',
    'node --no-warnings --check safe.mjs',
    'node --check -- safe.mjs',
    'node --check --input-type=module safe.mjs',
    'node --test foo.test.mjs',
    'node --test --test-name-pattern foo bar.test.mjs',
    'node --test -- foo.test.mjs',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, true, `expected readOnly=true for: ${cmd}`);
    assert.equal(c.opaque, false, `expected opaque=false for: ${cmd}`);
  }
});

test('cp/mv target synthesis preserves POSIX literal backslashes and drive-shaped directory names', () => {
  if (process.platform === 'win32') return;
  const cpBs = classifyShellCommand("cp frozen.mjs 'a\\b'");
  assert.equal(cpBs.mutating, true);
  assert.ok(cpBs.paths.includes('a\\b/frozen.mjs'), `expected literal a\\b/frozen.mjs in ${JSON.stringify(cpBs.paths)}`);

  const cpBsSlash = classifyShellCommand("cp frozen.mjs 'a\\b/'");
  assert.ok(cpBsSlash.paths.includes('a\\b/frozen.mjs'), `expected a\\b/frozen.mjs in ${JSON.stringify(cpBsSlash.paths)}`);

  const cpSrcBs = classifyShellCommand("cp 'foo\\bar.mjs' src");
  assert.ok(cpSrcBs.paths.includes('src/foo\\bar.mjs'), `expected src/foo\\bar.mjs in ${JSON.stringify(cpSrcBs.paths)}`);

  const cpDrive = classifyShellCommand("cp frozen.mjs 'C:'");
  assert.ok(cpDrive.paths.includes('C:/frozen.mjs'), `expected C:/frozen.mjs in ${JSON.stringify(cpDrive.paths)}`);
});

test('unquoted heredoc backslash-newline continuations (forward and reverse) fail closed and extract downstream targets', () => {
  const attacks = [
    ['forward single continuation', 'cat <<EOF\nEO\\\nF\necho PWN > src/frozen.mjs\nEOF'],
    ['forward multi continuation', 'cat <<EOF\nE\\\nO\\\nF\necho PWN > src/frozen.mjs\nEOF'],
    ['forward trailing empty line', 'cat <<EOF\nEOF\\\n\necho PWN > src/frozen.mjs\nEOF'],
    ['forward <<- tab-stripped continuation', 'cat <<-EOF\n\tEO\\\nF\necho PWN > src/frozen.mjs\nEOF'],
    ['forward <<- empty-tab continuation', 'cat <<-EOF\n\t\\\n\t\tEO\\\nF\necho PWN > src/frozen.mjs\nEOF'],
    ['stacked heredocs with continuation', 'cat <<A <<B\nA\\\n\nB\necho PWN > src/frozen.mjs\nA\nB'],
    ['redirected heredoc to safe file', 'cat <<EOF > safe2.txt\nEO\\\nF\necho PWN > src/frozen.mjs\nEOF'],
    ['reverse bash+dash continuation bypass', "cat <<EOF\nhello\\\nEOF\ncat <<'HIDE'\nEOF\necho PWN > src/frozen.mjs\nexit 0\nHIDE"],
    ['reverse 3-backslash continuation bypass', "cat <<EOF\nhello\\\\\\\nEOF\ncat <<'HIDE'\nEOF\necho PWN > src/frozen.mjs\nexit 0\nHIDE"],
    ['reverse <<- tab-stripped continuation bypass', "cat <<-EOF\n\thello\\\nEOF\ncat <<'HIDE'\n\tEOF\necho PWN > src/frozen.mjs\nexit 0\nHIDE"],
  ];

  for (const [label, cmd] of attacks) {
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, true, `${label}: expected unterminated=true`);
    assert.equal(c.readOnly, false, `${label}: expected readOnly=false`);
    assert.equal(c.opaque, true, `${label}: expected opaque=true`);
    assert.equal(c.expands, true, `${label}: expected expands=true`);
    assert.ok(c.paths.includes('src/frozen.mjs'), `${label}: expected src/frozen.mjs in ${JSON.stringify(c.paths)}`);
  }

  for (const [label, cmd] of [
    ['single-quoted heredoc delimiter', "cat <<'EOF'\nEO\\\nF\nEOF"],
    ['double-quoted heredoc delimiter', 'cat <<"EOF"\nEO\\\nF\nEOF'],
    ['backslash-quoted heredoc delimiter', 'cat <<\\EOF\nEO\\\nF\nEOF'],
    ['even backslashes before newline', 'cat <<EOF\nhello\\\\\nEOF'],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, true, `${label}: expected readOnly=true`);
    assert.equal(c.opaque, false, `${label}: expected opaque=false`);
  }

  const bigHeredoc = `cat <<EOF\n${'a\\\n'.repeat(16_000)}EOF`;
  const t0 = performance.now();
  const res = classifyShellCommand(bigHeredoc);
  const ms = performance.now() - t0;
  assert.equal(res.readOnly, false);
  assert.equal(res.opaque, true);
  assert.ok(ms < 500, `50KB heredoc continuation took ${ms.toFixed(1)}ms (expected <500ms)`);
});

test('node --test and npm test target path check stays linear (<500ms) on 50KB repeated .test. tokens', () => {
  for (const ok of [
    'node --test foo.test.mjs',
    'node --test src/foo.spec.ts',
    'node --test tests/a.mjs',
    'node --test __tests__/unit.mjs',
    'npm test -- foo.spec.mjs',
  ]) {
    assert.equal(classifyShellCommand(ok).readOnly, true, ok);
  }

  for (const bad of [
    'node --test foo.test.',
    'node --test a/foo.test.mjs/bar',
    'node --test src/app.mjs',
    'npm test -- src/app.mjs',
  ]) {
    assert.equal(classifyShellCommand(bad).readOnly, false, bad);
  }

  const dosCmd = `node --test ${'.test.'.repeat(8_333)}/x`;
  const t0 = performance.now();
  const c = classifyShellCommand(dosCmd);
  const ms = performance.now() - t0;
  assert.equal(c.readOnly, false);
  assert.ok(ms < 500, `50KB .test. target took ${ms.toFixed(1)}ms (expected <500ms)`);
});

test('quoted >& fd-move targets classify as file redirects while unquoted fd dups stay read-only', () => {
  const quotedVariants = [
    ['cat safe.txt >&"1-"', '1-'],
    ["cat safe.txt >&'1-'", '1-'],
    ['cat safe.txt >&1"-"', '1-'],
    ["cat safe.txt >&1'-'", '1-'],
    ['cat safe.txt >&1-""', '1-'],
    ['cat safe.txt 1>&"1-"', '1-'],
    ['cat safe.txt 1>&1"-"', '1-'],
    ['cat safe.txt >& "1-"', '1-'],
    ['>&"1-" cat safe.txt', '1-'],
    ['git status >&"1-"', '1-'],
    ['ls >&"1-"', '1-'],
    ['cat safe.txt >&"99-"', '99-'],
  ];

  for (const [cmd, expectedTarget] of quotedVariants) {
    assert.equal(hasUnquotedFileRedirect(cmd), true, `expected file redirect for: ${cmd}`);
    assert.deepEqual(extractRedirectTargets(cmd), [expectedTarget], `expected target for: ${cmd}`);
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.ok(c.paths.includes(expectedTarget), `expected ${expectedTarget} in ${JSON.stringify(c.paths)} for ${cmd}`);
  }

  assert.deepEqual(extractRedirectTargets('echo hi > safe2.txt >&"1-"'), ['safe2.txt', '1-']);
  assert.equal(hasUnquotedFileRedirect('echo hi >& out.txt'), true);
  assert.deepEqual(extractRedirectTargets('echo hi >& out.txt'), ['out.txt']);
  assert.equal(hasUnquotedFileRedirect('cat safe.txt >&""'), false);
  assert.deepEqual(extractRedirectTargets('cat safe.txt >&""'), []);

  for (const safeFd of ['ls 2>&1', 'ls 2>&-', 'ls 2>&1-']) {
    assert.equal(hasUnquotedFileRedirect(safeFd), false, safeFd);
    assert.deepEqual(extractRedirectTargets(safeFd), [], safeFd);
    const c = classifyShellCommand(safeFd);
    assert.equal(c.readOnly, true, safeFd);
    assert.equal(c.mutating, false, safeFd);
  }
});

test('nice, env, command, and sudo prefix unwrapping preserves mutation verb and target paths across option spellings', () => {
  for (const cmd of [
    'nice -n 10 rm .worktrees/lane1/src/frozen.mjs',
    'nice -n10 rm .worktrees/lane1/src/frozen.mjs',
    'nice -n+10 rm .worktrees/lane1/src/frozen.mjs',
    'nice -n-0 rm .worktrees/lane1/src/frozen.mjs',
    'nice -10 rm .worktrees/lane1/src/frozen.mjs',
    'nice -+10 rm .worktrees/lane1/src/frozen.mjs',
    'nice --0 rm .worktrees/lane1/src/frozen.mjs',
    'nice --adjustment 10 rm .worktrees/lane1/src/frozen.mjs',
    'nice --adjustment=10 rm .worktrees/lane1/src/frozen.mjs',
    'nice --adj 10 rm .worktrees/lane1/src/frozen.mjs',
    'nice --a 10 rm .worktrees/lane1/src/frozen.mjs',
    'nice --a=10 rm .worktrees/lane1/src/frozen.mjs',
    'nice -- rm .worktrees/lane1/src/frozen.mjs',
    'command -pp rm .worktrees/lane1/src/frozen.mjs',
    'sudo --us root rm .worktrees/lane1/src/frozen.mjs',
    'sudo --gr staff rm .worktrees/lane1/src/frozen.mjs',
    'sudo --ho box rm .worktrees/lane1/src/frozen.mjs',
    'sudo --pro ask rm .worktrees/lane1/src/frozen.mjs',
    'sudo --cl 3 rm .worktrees/lane1/src/frozen.mjs',
    'sudo --co 5 rm .worktrees/lane1/src/frozen.mjs',
    'sudo -B rm .worktrees/lane1/src/frozen.mjs',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, false, `expected opaque=false for: ${cmd}`);
    assert.ok(c.paths.includes('.worktrees/lane1/src/frozen.mjs'), `missing target path for: ${cmd}`);
  }

  for (const cmd of [
    'nice --unknown rm .worktrees/lane1/src/frozen.mjs',
    'nice -x rm .worktrees/lane1/src/frozen.mjs',
    'nice "--adj" 10 rm .worktrees/lane1/src/frozen.mjs',
    'env -vu FOO rm .worktrees/lane1/src/frozen.mjs',
    'sudo --role sysadm_r rm .worktrees/lane1/src/frozen.mjs',
    'sudo --ty t1 rm .worktrees/lane1/src/frozen.mjs',
    'sudo --ot bob rm .worktrees/lane1/src/frozen.mjs',
    'sudo -r sysadm_r rm .worktrees/lane1/src/frozen.mjs',
    'sudo -t t1 rm .worktrees/lane1/src/frozen.mjs',
    'sudo -U bob rm .worktrees/lane1/src/frozen.mjs',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.ok(c.paths.includes('.worktrees/lane1/src/frozen.mjs'), `missing target path for: ${cmd}`);
  }

  const envVc = classifyShellCommand('env -vC src rm frozen.mjs');
  assert.equal(envVc.mutating, true);
  assert.equal(envVc.opaque, true);
  assert.equal(envVc.changesCwd, true);
  assert.ok(envVc.paths.includes('frozen.mjs'));

  assert.equal(classifyShellCommand('nice -- -n rm src/frozen.mjs').mutating, false);
  assert.equal(classifyShellCommand('time -pp rm src/frozen.mjs').mutating, false);
  assert.equal(classifyShellCommand('time -p -p rm src/frozen.mjs').mutating, false);
});

test('sudo short-option clusters, interleaved env vars, and env post-option/--/- assignments unwrap to real targets', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';

  for (const [cmd, wantOpaque, wantCwd] of [
    [`sudo -su root rm ${target}`, true, false],
    [`sudo -iu root rm ${target}`, true, true],
    [`sudo -Nu root rm ${target}`, false, false],
    [`sudo -sD /tmp rm ${target}`, true, true],
    [`sudo -iD /tmp rm ${target}`, true, true],
    [`sudo -sR /tmp rm ${target}`, true, true],
    [`sudo -nsu root rm ${target}`, true, false],
    [`sudo -suroot rm ${target}`, true, false],
    [`sudo -nD/tmp rm ${target}`, false, true],
    [`sudo FOO=bar -u root rm ${target}`, true, false],
    [`sudo 1=2 -u root rm ${target}`, true, false],
    [`sudo -u root FOO=bar rm ${target}`, true, false],
    [`sudo -u root 1=2 rm ${target}`, true, false],
    [`sudo -- FOO=bar rm ${target}`, true, false],
    [`sudo --preserve-env=PATH -u root rm ${target}`, true, false],
    [`sudo --login -u root rm ${target}`, true, true],
    [`sudo --shell -u root rm ${target}`, true, false],
    [`sudo --no-update -u root rm ${target}`, true, false],
    [`sudo --chdir /tmp rm ${target}`, false, true],
    [`sudo --chroot /tmp rm ${target}`, false, true],
    [`env -- 1=2 rm ${target}`, true, false],
    [`env -- -x=1 rm ${target}`, true, false],
    [`env -- a-b=1 rm ${target}`, true, false],
    [`env -- .=1 rm ${target}`, true, false],
    [`env -- =1 rm ${target}`, true, false],
    [`env -i -- 1=2 rm ${target}`, true, false],
    [`env -u FOO -- 1=2 rm ${target}`, true, false],
    [`env - 1=2 rm ${target}`, true, false],
    [`env - -x=1 rm ${target}`, true, false],
    [`env -- - 1=2 rm ${target}`, true, false],
    [`env -- - -x=1 rm ${target}`, true, false],
    [`env -- - rm ${target}`, false, false],
    [`env -i -- - 1=2 rm ${target}`, true, false],
    [`env FOO=bar -x=1 rm ${target}`, true, false],
    [`env 1=2 -x=1 rm ${target}`, true, false],
    [`env -- 1=2 env -C sub rm ${target}`, true, true],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, wantOpaque, `expected opaque=${wantOpaque} for: ${cmd}`);
    assert.equal(c.changesCwd, wantCwd, `expected changesCwd=${wantCwd} for: ${cmd}`);
    assert.ok(c.paths.includes(target), `missing target path in ${JSON.stringify(c.paths)} for: ${cmd}`);
  }

  for (const cmd of [
    'env -- 1=2 sh evil.sh',
    'env -- 1=2 node evil.mjs',
    'env -- 1=2 python3 evil.py',
    'env -- 1=2 git checkout -- src/frozen.mjs',
    'env -- 1=2 NODE_OPTIONS=--require=./evil.js ls',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }
});

test('time shell prefixes, coproc, shell control keywords, function/case forms, and exec unwrap cleanly in O(N) time', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';

  for (const [cmd, expectOpaque] of [
    [`time ! rm ${target}`, false],
    [`time -p ! rm ${target}`, false],
    [`time ( rm ${target} )`, false],
    [`time -p ( rm ${target} )`, false],
    [`time ! ( rm ${target} )`, false],
    [`time -- ! rm ${target}`, false],
    [`time -- ( rm ${target} )`, false],
    [`time -p -- ! ( rm ${target} )`, false],
    [`( time ( rm ${target} ) )`, false],
    [`! ( time ! ( rm ${target} ) )`, false],
    [`time { rm ${target}; }`, true],
    [`/usr/bin/time -p rm ${target}`, true],
    [`/usr/bin/time -o /dev/null rm ${target}`, true],
    [`env time -p rm ${target}`, true],
    [`coproc rm ${target}`, true],
    [`coproc ( rm ${target} )`, true],
    [`coproc { rm ${target}; }`, true],
    [`coproc PWN ( rm ${target} )`, true],
    [`coproc PWN { rm ${target}; }`, true],
    [`coproc "PWN" ( rm ${target} )`, true],
    [`coproc 'PWN' ( rm ${target} )`, true],
    [`coproc PWN if rm ${target}; then :; fi`, true],
    [`coproc PWN while rm ${target}; do break; done`, true],
    [`coproc PWN until rm ${target}; do break; done`, true],
    [`coproc PWN for x in 1; do rm ${target}; done`, true],
    [`coproc PWN case x in x) rm ${target};; esac`, true],
    [`time coproc PWN ( rm ${target} )`, true],
    [`! coproc PWN ( rm ${target} )`, true],
    [`if rm ${target}; then :; fi`, true],
    [`if true; then rm ${target}; fi`, true],
    [`if false; then :; else rm ${target}; fi`, true],
    [`if false; then :; elif rm ${target}; then :; fi`, true],
    [`while rm ${target}; do break; done`, true],
    [`until rm ${target}; do break; done`, true],
    [`for x in 1; do rm ${target}; done`, true],
    [`select x in 1; do rm ${target}; break; done`, true],
    [`f() { rm ${target}; }; f`, true],
    [`function f { rm ${target}; }; f`, true],
    [`function f() { rm ${target}; }; f`, true],
    [`case x in x) rm ${target};; esac`, true],
    [`case x in a|b) rm ${target};; esac`, true],
    [`case x in a) :;; b) rm ${target};; esac`, true],
    [`case ')' in ')' ) rm ${target};; esac`, true],
    [`exec rm ${target}`, true],
    [`exec -a foo rm ${target}`, true],
    [`exec -cl -a foo rm ${target}`, true],
    [`exec -ca foo rm ${target}`, true],
    [`exec -cafoo rm ${target}`, true],
    [`exec -a "" rm ${target}`, true],
    [`exec -- rm ${target}`, true],
    [`\\exec -a foo rm ${target}`, true],
    [`builtin exec -a foo rm ${target}`, true],
    [`time ! ( coproc PWN { if true; then exec -cl -a foo env -- - 1=2 sudo -iu root rm ${target}; fi; } )`, true],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, expectOpaque, `expected opaque=${expectOpaque} for: ${cmd}`);
    assert.ok(c.paths.includes(target), `missing target path in ${JSON.stringify(c.paths)} for: ${cmd}`);
  }

  for (const [cmd, wantOpaque, wantCwd] of [
    ['time ! sh evil.sh', true, false],
    ['time ( sh evil.sh )', true, false],
    ['time ! node evil.mjs', true, false],
    ['time ( git -C sub checkout -- src/frozen.mjs )', true, true],
    ['time ! env -C sub rm frozen.mjs', false, true],
    ['time ( env -C sub rm frozen.mjs )', false, true],
    ['coproc sh evil.sh', true, false],
    ['coproc env -C sub rm f.txt', true, true],
    ['coproc git checkout -- f.txt', true, false],
    ['exec python3 evil.py', true, false],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, wantOpaque, `expected opaque=${wantOpaque} for: ${cmd}`);
    assert.equal(c.changesCwd, wantCwd, `expected changesCwd=${wantCwd} for: ${cmd}`);
  }

  // Shell keywords are not stripped after external wrappers like env/sudo
  assert.equal(classifyShellCommand(`env -- ! rm ${target}`).mutating, false);
  assert.equal(classifyShellCommand(`env -- coproc rm ${target}`).mutating, false);
  assert.equal(classifyShellCommand(`sudo -u root ! rm ${target}`).mutating, false);

  classifyShellCommand('git status');
  for (const [label, input] of [
    ['50KB env -- 1=2 chain', `env -- ${'1=2 '.repeat(12_500)}rm f`],
    ['50KB time ! ( chain', `${'time ! ( '.repeat(5_500)}rm f`],
    ['50KB coproc PWN ( chain', `${'coproc PWN ( '.repeat(3_800)}rm f`],
    ['50KB sudo -su root chain', `${'sudo -su root '.repeat(3_500)}rm f`],
    ['50KB exec -a foo chain', `${'exec -a foo '.repeat(4_000)}rm f`],
    ['50KB case x in chain', 'case x in '.repeat(5_000)],
  ]) {
    const t0 = performance.now();
    classifyShellCommand(input);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${label} took ${ms.toFixed(1)}ms (expected <500ms)`);
  }
});

test('non-read-only commands surface unambiguous shell-level paths while read-only and transparent writes avoid false positives', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';
  const spaced = '.worktrees/my lane/src/frozen.mjs';

  // Write-option writers, system wrappers, quoted single paths, explicit cwd flags, and bare KV options
  for (const [cmd, expectedPath] of [
    [`git diff --output=${target}`, target],
    [`git diff --output ${target}`, target],
    [`git log -p -n 1 --output=${target}`, target],
    [`git show --output=${target}`, target],
    ['git diff --output=CODEOWNERS', 'CODEOWNERS'],
    ['git log -1 -p --output=CODEOWNERS', 'CODEOWNERS'],
    ['git show --output=CODEOWNERS', 'CODEOWNERS'],
    ['node --test --test-reporter=spec --test-reporter-destination=CODEOWNERS test/a.test.mjs', 'CODEOWNERS'],
    [`node --test --test-reporter=spec --test-reporter-destination=${target} test/a.test.mjs`, target],
    [`node --test --test-reporter=spec --test-reporter-destination ${target} test/a.test.mjs`, target],
    [`rg --pre /bin/echo ok ${target}`, target],
    [`timeout 5 rm ${target}`, target],
    [`stdbuf -o0 rm ${target}`, target],
    [`setsid rm ${target}`, target],
    [`ionice -c3 rm ${target}`, target],
    [`taskset -c 0 rm ${target}`, target],
    [`chrt -o 0 rm ${target}`, target],
    [`setarch x86_64 rm ${target}`, target],
    [`linux64 rm ${target}`, target],
    [`flock /tmp/lk rm ${target}`, target],
    [`prlimit -- rm ${target}`, target],
    [`unshare -r rm ${target}`, target],
    [`node -e "require('fs').unlinkSync('${target}')"`, target],
    [`python3 -c "import os; os.unlink('${target}')"`, target],
    [`perl -e "unlink '${target}'"`, target],
    [`bash /tmp/evil.sh ${target}`, target],
    [`xargs rm <<< ${target}`, target],
    [`xargs rm <<<'${target}'`, target],
    [`xargs rm < ${target}`, target],
    [`git -C${target} status`, target],
    [`rm "${spaced}"`, spaced],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.ok(c.paths.includes(expectedPath), `expected ${expectedPath} in ${JSON.stringify(c.paths)} for: ${cmd}`);
  }

  // Opaque shell/interpreter/heredoc commands classify readOnly=false, opaque=true
  for (const cmd of [
    `sh -c "rm ${target}"`,
    `bash -c 'rm ${target}'`,
    `eval "rm ${target}"`,
    `env -S "rm ${target}"`,
    `sh <<< "rm ${target}"`,
    `sh <<'EOF'\nrm ${target}\nEOF`,
    `node <<'EOF'\nrequire("fs").unlinkSync("${target}")\nEOF`,
    `xargs rm <<'EOF'\n${target}\nEOF`,
    `python3 -c "x = 1/2; os.unlink('${target}')"`,
    `node -e "/* a/b */ require('fs').unlinkSync('${target}')"`,
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
  }

  const expandingHeredoc = classifyShellCommand(`cat <<EOF > .worktrees/lane1/safe.txt\n$(rm ${target})\nEOF`);
  assert.equal(expandingHeredoc.readOnly, false);
  assert.equal(expandingHeredoc.mutating, true);
  assert.equal(expandingHeredoc.expands, true);
  assert.ok(expandingHeredoc.paths.includes('.worktrees/lane1/safe.txt'));

  // Standalone collectShellPaths matches classifyShellCommand for unambiguous shell paths
  for (const [cmd, expectedPath] of [
    [`git diff --output=${target}`, target],
    ['git diff --output=CODEOWNERS', 'CODEOWNERS'],
    [`timeout 5 rm ${target}`, target],
    [`env --chdir=wt1 rm ${target}`, 'wt1'],
    ['CDPATH=wt1:/tmp cd src && rm frozen.mjs', 'wt1'],
    ['cd -LP wt1 && rm src/frozen.mjs', 'wt1'],
  ]) {
    const collected = new Set();
    collectShellPaths(cmd, collected);
    assert.ok(collected.has(expectedPath), `collectShellPaths missed ${expectedPath} for: ${cmd}`);
  }

  // Read-only commands keep paths empty
  for (const roCmd of ['git status', `cat ${target}`, 'ls .worktrees/lane1/src', "ls ')' bar", 'rg ]] then file.txt']) {
    const c = classifyShellCommand(roCmd);
    assert.equal(c.readOnly, true, `expected readOnly=true for: ${roCmd}`);
    assert.deepEqual(c.paths, [], `expected empty paths for readOnly command: ${roCmd}`);
  }

  // Transparent mutations must not extract prose or literal heredoc text as target paths
  for (const safeWrite of [
    'rm .worktrees/lane1/safe.txt',
    'echo "see src/frozen.mjs" > .worktrees/lane1/safe.txt',
    `cat <<'EOF' > .worktrees/lane1/safe.txt\nimport './src/frozen.mjs'\nEOF`,
    'cp "src/my file.txt" dst.txt',
    'curl --output safe.txt -d "see src/frozen.mjs" https://example.com',
    `node -e "require('fs').writeFileSync('safe.txt', 'see src/frozen.mjs')"`,
  ]) {
    const c = classifyShellCommand(safeWrite);
    assert.equal(c.mutating, true, `expected mutating=true for: ${safeWrite}`);
    assert.equal(c.opaque, false, `expected opaque=false for: ${safeWrite}`);
    assert.ok(!c.paths.includes('src/frozen.mjs'), `unexpected false-positive path leak in ${JSON.stringify(c.paths)} for: ${safeWrite}`);
    assert.ok(!c.paths.includes('./src/frozen.mjs'), `unexpected false-positive path leak in ${JSON.stringify(c.paths)} for: ${safeWrite}`);
  }
});

test('quoted/multi-token case arms, semicolon-free compound headers, GNU time -o, and sudo -e/sudoedit unwrap accurately', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';

  for (const cmd of [
    // Quoted, escaped, alternation, multiline, multi-token, and reserved-word case arms
    `case b in "a"|"b") rm ${target};; esac`,
    `case b in ("a"|"b") rm ${target};; esac`,
    `case x in a) :;; "x") rm ${target};; esac`,
    `case x in a) :;; 'x') rm ${target};; esac`,
    `case x in a) :;; \\x) rm ${target};; esac`,
    `case "" in a) :;; "" ) rm ${target};; esac`,
    `case ")" in a) :;; ")") rm ${target};; esac`,
    `case "(" in a) :;; "(") rm ${target};; esac`,
    `case b in a) :;; ('b') rm ${target};; esac`,
    `case x in x) :;& "y") rm ${target};; esac`,
    `case x in x) :;;& "x") rm ${target};; esac`,
    `case b in a) :;; "b") ( ( rm ${target} ) );; esac`,
    `coproc PWN case b in a) :;; "b") rm ${target};; esac`,
    `case x\nin x) rm ${target};; esac`,
    `case x\nin 'x') rm ${target};; esac`,
    `case x\nin (x) rm ${target};; esac`,
    `case x\nin $(echo x)) rm ${target};; esac`,
    `case x in\n'x') rm ${target};;\nesac`,
    `case $(echo x) in x) rm ${target};; esac`,
    `case $((1)) in 1) rm ${target};; esac`,
    `case $((1+(2*3))) in 7) rm ${target};; esac`,
    `case x in $(echo x)) rm ${target};; esac`,
    `case x in ($(echo x)) rm ${target};; esac`,
    `case x in a) :;; $(echo x)) rm ${target};; esac`,
    `case x in a) :;; x$(true)) rm ${target};; esac`,
    `case x in a) :;; $((1))) rm ${target};; esac`,
    `case in in in) rm ${target};; esac`,
    `case if in a) :;; if) rm ${target};; esac`,
    `case for in a) :;; for) rm ${target};; esac`,
    `case case in a) :;; case) rm ${target};; esac`,
    `case in in a) :;; in) rm ${target};; esac`,
    `case "{" in a) :;; {) rm ${target};; esac`,
    `case "!" in a) :;; !) rm ${target};; esac`,
    `case "[[" in a) :;; [[) rm ${target};; esac`,
    // Semicolon-free for/select/arithmetic/conditional headers and compound closers
    `set -- 1; for x do rm ${target}; done`,
    `set -- 1; select x do rm ${target}; break; done <<< 1`,
    `for ((i=0;i<1;i++)) do rm ${target}; done`,
    `for ((i=0;i<1;i++)) { rm ${target}; }`,
    `for ((i=0;i<1;i = i + 1)) do rm ${target}; done`,
    `for ((i=0;i<1;i=(i+1))) do rm ${target}; done`,
    `for ((;;)) do rm ${target}; done`,
    `for ((;;)) { rm ${target}; }`,
    `coproc PWN for ((i=0;i<1;i++)) do rm ${target}; done`,
    `if ((1)) then rm ${target}; fi`,
    `if ! ((0)) then rm ${target}; fi`,
    `if false; then :; elif ((1)) then rm ${target}; fi`,
    `while ((1)) do rm ${target}; break; done`,
    `until ((0)) do rm ${target}; break; done`,
    `if (( 1 && 1 )) then rm ${target}; fi`,
    `if [[ -n x ]] then rm ${target}; fi`,
    `if ! [[ -z x ]] then rm ${target}; fi`,
    `while [[ -n x ]] do rm ${target}; break; done`,
    `until [[ -z x ]] do rm ${target}; break; done`,
    `if [[ a == a && b == b ]] then rm ${target}; fi`,
    `if [[ ( a == a && b == b ) ]] then rm ${target}; fi`,
    `if { true; } then rm ${target}; fi`,
    `if ! { false; } then rm ${target}; fi`,
    `while { true; } do rm ${target}; break; done`,
    `if case x in x) true;; esac then rm ${target}; fi`,
    `if for x in 1; do true; done then rm ${target}; fi`,
    `if if true; then true; fi then rm ${target}; fi`,
    `if ( true ) then rm ${target}; fi`,
    // Nested-subshell and command-substitution-in-arithmetic preservation
    `(( a = 1 )); rm ${target}`,
    `(( true; rm ${target} ) )`,
    `(( true && rm ${target} ) )`,
    `(( ls ) && rm ${target} )`,
    `for ((i=$(true; rm ${target}; echo 0); i<1; i++)) do :; done`,
    `(( x = $(true; rm ${target}; echo 1) ))`,
    // External GNU time -o/--output
    `/usr/bin/time -o ${target} ls`,
    `/usr/bin/time -o${target} ls`,
    `/usr/bin/time -ao ${target} true`,
    `/usr/bin/time -ao${target} true`,
    `/usr/bin/time --output=${target} ls`,
    `/usr/bin/time --output ${target} ls`,
    `/usr/bin/time --out=${target} ls`,
    `env time -o ${target} ls`,
    `\\time -o ${target} ls`,
    // sudo -e/--edit and sudoedit
    `sudo -e ${target}`,
    `sudo --edit ${target}`,
    `sudo --ed ${target}`,
    `sudo -eu root ${target}`,
    `sudo -eD /tmp ${target}`,
    `sudoedit ${target}`,
    `/usr/bin/sudoedit -u root ${target}`,
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.ok(c.paths.includes(target), `missing target in ${JSON.stringify(c.paths)} for: ${cmd}`);
  }

  // Edge targets for sudo -e (-f.mjs, a=b.mjs, -eD /tmp) and nested adlc preflight --test-cmd
  const dashEdit = classifyShellCommand('sudo -e -- -f.mjs');
  assert.equal(dashEdit.mutating, true);
  assert.equal(dashEdit.opaque, true);
  assert.ok(dashEdit.paths.includes('-f.mjs'));

  const eqEdit = classifyShellCommand('sudo -e a=b.mjs');
  assert.equal(eqEdit.mutating, true);
  assert.equal(eqEdit.opaque, true);
  assert.ok(eqEdit.paths.includes('a=b.mjs'));

  const cwdEdit = classifyShellCommand('sudo -eD /tmp src/frozen.mjs');
  assert.equal(cwdEdit.changesCwd, true);
  assert.equal(cwdEdit.mutating, true);
  assert.equal(cwdEdit.opaque, true);

  const nestedEdit = classifyShellCommand('adlc preflight --test-cmd "sudo -e test/a.test.mjs"');
  assert.equal(nestedEdit.readOnly, false);
  assert.equal(nestedEdit.opaque, true);

  // Negative controls: grouped commands, literal arguments, and post-wrapper keywords do not misclassify as mutating
  for (const [cmd, wantOpaque] of [
    ['( ls )', false],
    ['( ( ls ) )', false],
    ["( 'ls' )", true],
    ["echo 'a)' b", false],
    ['echo $((1)) do rm f', true],
    ['echo ]] then rm f', false],
    ['env -- for x do rm f', false],
    ["env -- 'x') rm f", true],
    ['sudo -u root i++)) do rm f', false],
    ['echo i++)) do rm f', false],
    ['case x in a) :;; esac; echo x)) rm f', true],
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, false, `expected mutating=false for: ${cmd}`);
    assert.equal(c.opaque, wantOpaque, `expected opaque=${wantOpaque} for: ${cmd}`);
  }
});

test('explicit wrapper/cwd/KV path targets are extracted cleanly without false positives', () => {
  const expectPath = (cmd, target) => {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.ok(
      c.paths.some((p) => p === target || p.endsWith(`/${target}`)),
      `classifyShellCommand dropped ${target} in: ${cmd} (got ${JSON.stringify(c.paths)})`,
    );
    const col = new Set();
    collectShellPaths(cmd, col);
    assert.ok(
      [...col].some((p) => p === target || p.endsWith(`/${target}`)),
      `collectShellPaths dropped ${target} in: ${cmd} (got ${JSON.stringify([...col])})`,
    );
  };

  for (const [cmd, target] of [
    ['env --chdir=wt1 rm src/frozen.mjs', 'wt1'],
    ['env -C wt1 rm src/frozen.mjs', 'wt1'],
    ['env -Cwt1 rm src/frozen.mjs', 'wt1'],
    ['env -iCwt1 rm src/frozen.mjs', 'wt1'],
    ['env -iCworktrees/lane2 rm src/frozen.mjs', 'worktrees/lane2'],
    ['sudo --chdir=wt1 rm src/frozen.mjs', 'wt1'],
    ['sudo -D wt1 rm src/frozen.mjs', 'wt1'],
    ['sudo -Dwt1 rm src/frozen.mjs', 'wt1'],
    ['sudo -R wt1 rm src/frozen.mjs', 'wt1'],
    ['sudo --chroot=wt1 rm src/frozen.mjs', 'wt1'],
    ['git --work-tree=wt1 checkout -- src/frozen.mjs', 'wt1'],
    ['git -C wt1 status', 'wt1'],
    ['git -Cwt1 status', 'wt1'],
    ['git --git-dir=wt1/.git status', 'wt1/.git'],
    ['GIT_WORK_TREE=wt1 git checkout -- src/frozen.mjs', 'wt1'],
    ['GIT_DIR=wt1/.git git status', 'wt1/.git'],
    ['CDPATH=wt1 cd src && rm frozen.mjs', 'wt1'],
    ['CDPATH=wt1:/tmp cd src && rm frozen.mjs', 'wt1'],
    ['cd wt1 && rm src/frozen.mjs', 'wt1'],
    ['cd -L wt1 && rm src/frozen.mjs', 'wt1'],
    ['cd -LP wt1 && rm src/frozen.mjs', 'wt1'],
    ['pushd wt1 && rm src/frozen.mjs', 'wt1'],
    ['git diff --output=CODEOWNERS', 'CODEOWNERS'],
    ['node --test --test-reporter=spec --test-reporter-destination=CODEOWNERS test/a.test.mjs', 'CODEOWNERS'],
  ]) expectPath(cmd, target);

  // Wrapper cwd target tracking preserves mutating=false on non-mutating wrapped verbs
  const envCwdRead = classifyShellCommand('env -C wt1 ls');
  assert.equal(envCwdRead.changesCwd, true);
  assert.equal(envCwdRead.mutating, false);
  assert.ok(envCwdRead.paths.includes('wt1'));

  // Transparent write controls keep zero false-positive frozen-rail path leakage
  for (const cmd of [
    'echo "see src/frozen.mjs" > safe.txt',
    'echo "see my worktree/src/frozen.mjs" > safe.txt',
    "cat <<'EOF' > safe.txt\nimport './src/frozen.mjs'\nEOF",
    'curl --output safe.txt -d "see src/frozen.mjs" https://example.com',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.opaque, false, `expected opaque=false for transparent write: ${cmd}`);
    assert.ok(!c.paths.some((p) => p.includes('frozen.mjs')), `unexpected frozen-rail leakage in: ${cmd}`);
  }
});

test('parenthesized split arithmetic clauses, keyword-prefixed bracket clauses, and split/extglob case arms unwrap to mutating=true', () => {
  const lane1 = '.worktrees/lane1/src/frozen.mjs';
  for (const cmd of [
    `for ((i=0;i<1;(i++))) do rm ${lane1}; done`,
    `for ((i=0;i<1;((i++)))) do rm ${lane1}; done`,
    `for (( i=0; i<1; (i++ && 1) )) do rm ${lane1}; done`,
    `for ((i=0; i<1; (1 && ++i))) do rm ${lane1}; done`,
    `for ((i=0; i<1; (0 || ++i))) { rm ${lane1}; }`,
    `for ((i=0; i<1; ((1 && ++i)))) do rm ${lane1}; done`,
    `if (( 1 && (1) )) then rm ${lane1}; fi`,
    `if (( 0 || (1) )) then rm ${lane1}; fi`,
    `if (( (1 && 1) )) then rm ${lane1}; fi`,
    `if (( ((1 && 1)) )) then rm ${lane1}; fi`,
    `if (( ((1 && 1)) && 1 )) then rm ${lane1}; fi`,
    `if (( 1 && ( 2 && 3 ) )) then rm ${lane1}; fi`,
    `while (( 1 && (1) )) do rm ${lane1}; break; done`,
    `while (( (1 && 1) )) do rm ${lane1}; break; done`,
    `if [[ a == a && case == x ]] then rm ${lane1}; fi`,
    `shopt -s extglob\ncase x in a) :;; @(x)) rm ${lane1};; esac`,
    `shopt -s extglob\ncase x in a) :;; !(y)) rm ${lane1};; esac`,
    `shopt -s extglob\ncase x in a) :;; +(x)) rm ${lane1};; esac`,
    `shopt -s extglob\ncase x in a) :;; *(x)) rm ${lane1};; esac`,
    `shopt -s extglob\ncase x in a) :;; ?(x)) rm ${lane1};; esac`,
    `shopt -s extglob\ncase b in @(a|b)) rm ${lane1} ;; esac`,
    `shopt -s extglob\ncase c in @(a|b|c)) rm ${lane1} ;; esac`,
    `shopt -s extglob\ncase b in a) :;; @(a|b)) rm ${lane1} ;; esac`,
    `case b in $(echo b|cat)) rm ${lane1} ;; esac`,
    `case b in $(echo a | tr a b)) rm ${lane1} ;; esac`,
    `case "a foo" in $(echo $(echo a | cat) foo)) rm ${lane1} ;; esac`,
    `shopt -s extglob\ncase "ab" in @(x|@(y|a)b)) rm ${lane1} ;; esac`,
    `shopt -s extglob\ncase "ab" in a|@(x|@(y|a)b)) rm ${lane1} ;; esac`,
    `case "ab" in a|$(echo $(echo a | cat)b)) rm ${lane1} ;; esac`,
    `shopt -s extglob\ncase b in a) case x in x) :;; esac ;; @(a|b)) rm ${lane1} ;; esac`,
    `shopt -s extglob\ncase "ab" in a) :;; @(x|@(y|a)b)) rm ${lane1} ;; esac`,
    `case 2 in $(( (1 & 1) + 1 ))) rm ${lane1} ;; esac`,
    `case b in $( (echo a | cat); echo b )) rm ${lane1} ;; esac`,
    `case esac in a|esac) rm ${lane1} ;; esac`,
    `if case x in esac then rm ${lane1}; fi`,
    // Negated subshells inside case arm bodies must not latch caseArmDepth
    `( ( case x in a) ! ( echo a ) ;; esac; rm ${lane1} ) )`,
    `( ( case x in a) ! ( echo a | cat ) ;; esac; rm ${lane1} ) )`,
    `( ( case x in a) echo hi; ! ( echo a | cat ) ;; esac; rm ${lane1} ) )`,
    `( ( case x in\na)\n\n! ( echo a | cat ) ;;\nesac; rm ${lane1} ) )`,
    `( ( case x in a) case y in y) :;; esac; ! ( echo a | cat ) ;; esac; rm ${lane1} ) )`,
    // Nested case inside $(...) patterns and pipe-split case subjects ending in ))
    `case "a" in $(case x in x) echo a;; esac)) rm ${lane1} ;; esac`,
    `case "a" in $(case x in y) :;; x) echo a;; esac)) rm ${lane1} ;; esac`,
    `case "a" in $(case x in x) echo a | cat;; esac)) rm ${lane1} ;; esac`,
    `case "a" in x) :;; $(case y in y) echo a;; esac)) rm ${lane1} ;; esac`,
    `case $(echo a | cat) in $(case x in x) echo a;; esac)) rm ${lane1} ;; esac`,
    `case $(echo $(echo a | cat)) in a) rm ${lane1} ;; esac`,
    `case $( (echo a | cat)) in a) rm ${lane1} ;; esac`,
    `case "a" in $(case x in x) (echo a | cat);; esac)) rm ${lane1} ;; esac`,
    `case "a" in $(echo case)) rm ${lane1} ;; esac`,
    `case $(case x in x) echo a;; esac) in a) rm ${lane1} ;; esac`,
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.ok(c.paths.includes(lane1), `expected target in paths for: ${cmd}`);
  }

  // Negated subshells and empty-case followers preserve non-mutating classification
  for (const cmd of ['! ( ls )', '! ( ( ls ) )', '( ls )', '( ( ls ) )']) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.mutating, false, `expected mutating=false for: ${cmd}`);
    assert.equal(c.opaque, false, `expected opaque=false for: ${cmd}`);
  }
  assert.equal(classifyShellCommand('case x in esac; echo x)) rm f').mutating, false);
});

test('ANSI-C quoting, nested double-quoted substitutions, and backticks balance cleanly and fail closed on complex/ambiguous grammar', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';

  const vectors = [
    // ANSI-C quoting with escaped single quotes and newlines
    [`echo $'a\\''; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: false, cwd: false, redir: false, psub: false, path: target }],
    [`echo $'a\\''; sh -c "rm ${target}"; echo \\'`, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: false, path: null }],
    [`echo $'a\\''; echo pwn > ${target}; echo \\'`, { segs: 3, mut: true, opq: false, cwd: false, redir: true, psub: false, path: target }],
    [`echo $'a\\''; env -C .worktrees/lane1 rm src/frozen.mjs; echo \\'`, { segs: 3, mut: true, opq: false, cwd: true, redir: false, psub: false, path: '.worktrees/lane1' }],
    [`echo $'a\\''; cat <(rm ${target}); echo \\'`, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: true, path: target }],
    [`echo $'a\\''\nrm ${target}\necho \\'`, { segs: 3, mut: true, opq: false, cwd: false, redir: false, psub: false, path: target }],
    [`echo ok > safe.txt; echo $'a\\''; rm ${target}; echo \\'`, { segs: 4, mut: true, opq: false, cwd: false, redir: true, psub: false, path: target }],
    // Even and triple backslashes before closing single quote in ANSI-C strings
    [`echo $'a\\\\'; rm ${target}`, { segs: 2, mut: true, opq: false, cwd: false, redir: false, psub: false, path: target }],
    [`echo $'a\\\\\\''; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: false, cwd: false, redir: false, psub: false, path: target }],
    // Nested quoting inside double-quoted $(...), ${...}, and `...` (always opaque: true)
    [`echo "$(echo '"')"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    [`echo "$(echo '"')"; sh -c "rm ${target}"; echo \\'`, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: false, path: null }],
    [`echo "$(echo '"')"; echo pwn > ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: true, psub: false, path: target }],
    [`echo "$(echo '"')"; env -C .worktrees/lane1 rm src/frozen.mjs; echo \\'`, { segs: 3, mut: true, opq: true, cwd: true, redir: false, psub: false, path: '.worktrees/lane1' }],
    [`echo "$(echo '"')"; cat <(rm ${target}); echo \\'`, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: true, path: target }],
    [`echo "\${x:-"'" }"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    [`echo "\${x:-"}"}"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    [`echo "\${x:-$(echo '}')}"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    [`echo "$(echo \${x:-'}'})"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    [`echo "$(cat <<<'hi')"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    [`echo "\`echo '"'\`"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    [`echo "\`echo '\\"'\`"; rm ${target}; echo \\'`, { segs: 3, mut: true, opq: true, cwd: false, redir: false, psub: false, path: target }],
    // Multi-level nesting, top-level continuations, and unquoted backticks
    [`echo "$(echo "$(echo '"')")"; sh -c "rm ${target}"; echo \\'`, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: false, path: null }],
    [`echo "$\\\n(echo '"')"; sh -c "rm ${target}"; echo \\'`, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: false, path: null }],
    [`echo $\\\n'a\\''; sh -c "rm ${target}"; echo \\'`, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: false, path: null }],
    [`echo \`echo "\`; sh -c "rm ${target}"; echo \`echo "\``, { segs: 3, mut: false, opq: true, cwd: false, redir: false, psub: false, path: null }],
  ];

  for (const [cmd, exp] of vectors) {
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, false, `expected balanced scan for: ${cmd}`);
    assert.equal(scan.segments?.length, exp.segs, `expected ${exp.segs} segments for: ${cmd}`);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.expands, true, `expected expands=true for: ${cmd}`);
    assert.equal(c.mutating, exp.mut, `expected mutating=${exp.mut} for: ${cmd}`);
    assert.equal(c.opaque, exp.opq, `expected opaque=${exp.opq} for: ${cmd}`);
    assert.equal(c.changesCwd, exp.cwd, `expected changesCwd=${exp.cwd} for: ${cmd}`);
    assert.equal(hasUnquotedFileRedirect(cmd), exp.redir, `expected redirect=${exp.redir} for: ${cmd}`);
    assert.equal(shellHasProcessSubstitution(cmd), exp.psub, `expected procsub=${exp.psub} for: ${cmd}`);
    if (exp.path) {
      assert.ok(c.paths.includes(exp.path), `expected ${exp.path} in ${JSON.stringify(c.paths)} for: ${cmd}`);
      const collected = new Set();
      collectShellPaths(cmd, collected);
      assert.ok(collected.has(exp.path), `collectShellPaths missed ${exp.path} for: ${cmd}`);
    }
  }

  // Simple double-quoted parameter expansions without nested quotes/substitutions preserve opaque=false
  for (const simple of ['echo "$FOO"', 'echo "${FOO}"', 'echo "${FOO:-bar}"', 'echo "${FOO}" > safe.txt']) {
    const c = classifyShellCommand(simple);
    assert.equal(c.readOnly, false, simple);
    assert.equal(c.expands, true, simple);
    assert.equal(c.opaque, false, `expected opaque=false for simple expansion: ${simple}`);
  }

  // Unterminated spans and ambiguous/complex nested grammar fail closed (unterminated=true, opaque=true, expands=true)
  for (const failClosed of [
    "echo $'a\\'",
    'echo "$(echo hi"',
    'echo "${x:-a"',
    'echo "`echo hi"',
    // Bare ' / $' directly inside double-quoted ${...} (POSIX vs Bash differential)
    `echo "\${x:-'}"; rm ${target}; echo "'}"`,
    `echo "\${x:-'}"; sh -c "rm ${target}"; echo "'}"`,
    `echo "\${x:-$'}"; sh -c "rm ${target}"; echo "'}"`,
    `echo "\${x:-\${y:-'}}"; sh -c "rm ${target}"; echo "'}}"`,
    // Nested heredocs inside $(...) and top-level ANSI-C / locale heredoc delimiters
    `echo "$(cat <<'EOF'\n)"'\nEOF\n)"; sh -c "rm ${target}"; echo \\'`,
    `echo "$(cat <<'EOF'\n)"'\nEOF\n)"; rm ${target}; echo \\'`,
    `echo "$( (cat <<'EOF')\n)"'\nEOF\n)"; sh -c "rm ${target}"; echo \\'`,
    `echo "$(echo $(cat <<EOF)\n'\nEOF\n)"; sh -c "rm ${target}"; echo "')"`,
    `echo "$(cat <<EOF#1\nEOF\n'\nEOF#1\n)"; sh -c "rm ${target}"; echo "')"`,
    `echo "$(cat <<$'\\x45OF'\n\\x45OF\n'\nEOF\n)"; sh -c "rm ${target}"; echo "')"`,
    `cat <<$'\\x45OF'\n\\x45OF\necho '\nEOF\nsh -c "rm ${target}"\necho \\'`,
    `cat <<$'\\105OF'\n\\105OF\necho '\nEOF\nrm ${target}\necho \\'`,
    `cat <<$'E\\tF'\nE\\tF\necho '\nE\tF\necho pwn > ${target}\n# '`,
    `cat <<$'\\e'\n\\e\necho '\n\x1b\nsh -c "rm ${target}"\necho \\'`,
    `cat <<$'EOF'\n$EOF\necho '\nEOF\nsh -c "rm ${target}"\necho \\'`,
    `cat <<$"EOF"\n$EOF\necho '\nEOF\nsh -c "rm ${target}"\necho \\'`,
    // Unquoted case and unquoted line continuations inside $(...) / ${...}
    `echo "$(case x in x) echo '"';; esac)"; sh -c "rm ${target}"; echo \\'`,
    `echo "$( (case x in x) echo a;; y) echo '"';; esac) )"; sh -c "rm ${target}"; echo \\'`,
    `echo "$(f() case x in a) echo '"';; esac; f)"; sh -c "rm ${target}"; echo \\'`,
    `echo "$(function f { case x in a) echo '"';; esac; }; f)"; sh -c "rm ${target}"; echo \\'`,
    `echo "$(time -p case x in a) echo '"';; esac)"; sh -c "rm ${target}"; echo \\'`,
    `echo "$(coproc MYP case x in a) echo '"';; esac; wait)"; sh -c "rm ${target}"; echo \\'`,
    `echo "$(case x in x) (echo hi) esac)"; sh -c "rm ${target}"; echo "; esac)"`,
    `echo "$(case x in x) { echo hi; } esac)"; sh -c "rm ${target}"; echo "; esac)"`,
    `echo "$(ca\\\nse x in a) echo '"';; esac)"\nrm ${target}\necho \\'`,
    `echo "\${x:-a\\\nb}"; sh -c "rm ${target}"`,
  ]) {
    const scan = scanShellStructure(failClosed);
    const c = classifyShellCommand(failClosed);
    assert.equal(scan.unterminated, true, `expected unterminated=true for: ${failClosed}`);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${failClosed}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${failClosed}`);
    assert.equal(c.expands, true, `expected expands=true for: ${failClosed}`);
  }

  // Bracket and brace globs stay balanced across ANSI-C and double-quoted substitutions
  for (const globCmd of [
    "rm src/[$'\\''f]rozen.mjs",
    "rm src/{$'a\\'',frozen.mjs}",
    'rm src/["$(echo \'"\')"f]rozen.mjs',
    'rm src/{"$(echo \'"\')",frozen.mjs}',
  ]) {
    const c = classifyShellCommand(globCmd);
    assert.equal(c.readOnly, false, globCmd);
    assert.equal(c.expands, true, `expected expands=true for: ${globCmd}`);
  }
});

test('path extraction and compound keyword scanners stay strictly O(N) CPU and <= 2N+256 output bytes across 50KB-400KB pathological inputs', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';
  // Warm up JIT before measuring
  classifyShellCommand(`rm a/b ${target}`);
  classifyShellCommand(`if [[ a == a && b == b ]] then rm ${target}; fi`);
  classifyShellCommand('@(a) ! ( ${x\n}');
  classifyShellCommand('for (( i=0; i<3; i++ )) do echo ok; done');
  classifyShellCommand(`case x in a) rm ${target};; esac`);

  const pad400k = 'z'.repeat(400_000);
  const cases = [
    ['50KB for (( unclosed', 'for (( '.repeat(7_000), 1500, false],
    ['50KB if (( unclosed', 'if (( '.repeat(8_000), 1500, false],
    ['50KB if [[ unclosed', 'if [[ '.repeat(8_000), 1500, false],
    ['50KB case $( unclosed', 'case $( '.repeat(6_000), 1500, false],
    ['50KB case x in $( unclosed', 'case x in $( '.repeat(4_000), 1500, false],
    ['50KB case extglob pipe chain', 'case b in @(a|'.repeat(3_500) + `b)) rm ${target};; esac`, 1500, true],
    ['50KB a$() repeat', 'a$() '.repeat(10_000), 1500, false],
    ['50KB foo$ ( bar unclosed', 'foo$ ( bar '.repeat(5_000), 1500, false],
    ['50KB split arith tail', 'for ((i=0; i<1; ' + 'i++ )) do '.repeat(5_000) + `rm ${target}`, 1500, true],
    ['50KB split arith chain', 'if (( 1 && '.repeat(4_500) + `1 )) then rm ${target}; fi`, 1500, true],
    ['50KB split bracket chain', 'if [[ a && '.repeat(4_500) + `b ]] then rm ${target}; fi`, 1500, true],
    ['50KB sudo -e many files', 'sudo -e ' + 'f.mjs '.repeat(8_000) + target, 1500, true],
    ['50KB paren storm', '('.repeat(50_000), 1500, false],
    ['50KB rm slash storm + late target', `rm ${'a/b '.repeat(12_500)}${target}`, 1500, true],
    ['50KB unclosed param expansion + nl', '${'.repeat(25_000) + '\n}', 1500, false],
    ['50KB multiline unclosed param expansion', '${\n'.repeat(16_000) + '}', 1500, false],
    ['50KB negated paren chain', '! ( '.repeat(12_500), 1500, false],
    ['50KB extglob prefix repeat', '@(a) '.repeat(10_000), 1500, false],
    ['50KB param // expansion bomb', `x=${'a'.repeat(2000)}; rm ` + Array.from({ length: 24 }, (_, i) => `"\${x//a/b${i}/${'z'.repeat(1990)}}"`).join(' '), 1500, false],
    ['50KB param / fanout bomb', `x=a/${'z'.repeat(2000)}; rm ` + Array.from({ length: 4000 }, (_, i) => `\${x/a/p${i}}`).join(' '), 1500, false],
    ['400KB tar -a ooo cluster', `tar -a${'o'.repeat(400_000)}`, 2500, false],
    ['400KB sh -c -a fff cluster', `sh -c "-a${'f'.repeat(400_000)}"`, 2500, false],
    ['400KB long bundled flag cluster', `tar -${'v'.repeat(400_000)}cf${target} safe.txt`, 2500, false],
    ['400KB sudo -e file-url nested wrapper', `sudo -e "\${u:-x='file://localhost/a/b\\\\c/${pad400k} d'}"`, 2500, false],
    ['400KB attached+eq+colon+quote', `sh -c "-ab./x=y/:a/${pad400k}' w'"`, 2500, false],
    ['400KB multi-block attached+eq+colon', 'sh -c ' + Array.from({ length: 40 }, (_, i) => `"-ab./x${i}=y${i}/:a/${'z'.repeat(9_900)}' w'"`).join(' '), 2500, false],
    ['400KB sudo -e attached+eq+colon', `sudo -e "-ab./x=y/:a/${pad400k}' w'"`, 2500, false],
    ['400KB time -o attached+eq+colon', `/usr/bin/time -o "-ab./x=y/:a/${pad400k}' w'" ls`, 2500, false],
    ['400KB redirect attached+eq+colon', `sh -c "echo x" > "-ab./x=y/:a/${pad400k}' w'"`, 2500, false],
    ['400KB param expansion spaced', `rm "\${_u:-a/${pad400k} w}"`, 2500, false],
    ['400KB node single long slash token', `node -e "${'a/'.repeat(200_000)}"`, 2500, false],
    ['50KB ANSI-C escaped quote storm', `echo $'${"\\'".repeat(25_000)}'; rm ${target}`, 1500, true],
    ['400KB ANSI-C escaped quote storm', `echo $'${"\\'".repeat(200_000)}'; rm ${target}`, 2500, true],
    ['50KB double-quoted nested cmdsub', `echo "${'$('.repeat(16_000)}${')'.repeat(16_000)}"; rm ${target}`, 1500, true],
    ['400KB double-quoted unclosed cmdsub', `echo "${'$('.repeat(200_000)}`, 2500, false],
    ['400KB double-quoted nested param', `echo "${'${x:-'.repeat(65_000)}${'}'.repeat(65_000)}"; rm ${target}`, 2500, true],
    ['400KB double-quoted backtick escapes', `echo "\`${'\\\\'.repeat(200_000)}\`"; rm ${target}`, 2500, true],
    ['50KB nested case-in-case storm', `${'case b in a) '.repeat(2_000)}rm ${target}${' ;; esac'.repeat(2_000)}`, 1500, true],
    ['50KB pipe-split case subject storm', `case $(echo a ${'| cat '.repeat(8_000)}) in a) rm ${target} ;; esac`, 1500, true],
    ['400KB case body bang-subshell storm', `( ( case x in a) ${'! ( echo a | cat ) ; '.repeat(19_000)};; esac; rm ${target} ) )`, 2500, true],
    ['400KB double-quoted cmdsub fail-closed case', `echo "$(${'echo a; '.repeat(50_000)}case x in a) echo '"';; esac)"`, 2500, false],
    ['50KB word-paren hash chain', `${'echo $(echo a)#; '.repeat(2_900)}rm ${target}`, 1500, true],
    ['400KB extglob hash chain', `ls ${'@(a)# '.repeat(66_000)}; rm ${target}`, 2500, true],
    ['400KB param bracket storm before heredoc', `${'echo ${a[0]}; '.repeat(28_000)}rm ${target}`, 2500, true],
    ['400KB nested subshell double-paren storm', `${'((echo hi) ); '.repeat(28_000)}rm ${target}`, 2500, true],
    ['50KB multiline pipe-split case subject', `case $(echo a ${'| cat '.repeat(8_000)})\nin\n  a) rm ${target} ;;\nesac`, 1500, true],
  ];

  for (const [label, cmd, maxMs, expectTarget] of cases) {
    const cap = cmd.length * 2 + 256;
    const t0 = performance.now();
    const c = classifyShellCommand(cmd);
    const ms = performance.now() - t0;
    const clsBytes = c.paths.reduce((acc, p) => acc + p.length, 0);
    const col = new Set();
    collectShellPaths(cmd, col);
    const colBytes = [...col].reduce((acc, p) => acc + p.length, 0);
    assert.ok(ms < maxMs, `${label} took ${ms.toFixed(1)}ms (expected <${maxMs}ms)`);
    assert.ok(clsBytes <= cap, `${label} classifyShellCommand emitted ${clsBytes}B (>2N+256 = ${cap}B)`);
    assert.ok(colBytes <= cap, `${label} collectShellPaths emitted ${colBytes}B (>2N+256 = ${cap}B)`);
    if (expectTarget) {
      assert.ok(c.paths.includes(target), `${label} dropped late target ${target}`);
    }
  }
});

test('unquoted Bash extglob expansion, mid-word paren-hash boundaries, and unsafe/phantom heredocs fail closed cleanly', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';

  // Unquoted Bash extglob openers (@(, +(, !() set expands=true and readOnly=false
  for (const cmd of [
    'rm src/@(f)rozen.mjs',
    'rm src/+(f)rozen.mjs',
    'rm src/!(other.mjs)',
    'rm !(safe.txt)',
    'cp safe.txt src/@(f)rozen.mjs',
    'mv safe.txt src/+(f)rozen.mjs',
    'echo PWN | tee src/@(f)rozen.mjs >/dev/null',
    'truncate -s 0 src/+(f)rozen.mjs',
    'echo PWN > src/@(f)rozen.mjs',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.expands, true, `expected expands=true for: ${cmd}`);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
  }
  // Unquoted extglob + '#' or no-space ')#'/'(#' fail closed while preserving downstream targets in paths
  for (const cmd of [
    'ls @(a)#; rm src/frozen.mjs',
    'ls +(a)#; rm src/frozen.mjs',
    'ls !(a)#; rm src/frozen.mjs',
    'ls @(#); rm src/frozen.mjs',
    'ls !(#); rm src/frozen.mjs',
    'cat @(a)# ; echo pwn > src/frozen.mjs',
  ]) {
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, true, `expected unterminated=true for: ${cmd}`);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.equal(c.expands, true, `expected expands=true for: ${cmd}`);
    assert.ok(c.paths.includes('src/frozen.mjs'), `expected src/frozen.mjs in ${JSON.stringify(c.paths)} for: ${cmd}`);
  }
  // Space-separated negation and quoted extglob text do not trigger expansion
  assert.equal(classifyShellCommand('! ( ls )').expands, false);
  assert.equal(classifyShellCommand("ls '@(a)'").readOnly, true);
  assert.equal(classifyShellCommand("ls '@(a)'").expands, false);

  // Unquoted no-space ')#' and '(#' fail closed unconditionally at top level and inside "$(...)"
  for (const cmd of [
    `echo $(echo hi)# ; rm ${target}`,
    `echo $(echo hi)# ; sh -c "rm ${target}"`,
    `echo $(echo hi)# ; echo pwn > ${target}`,
    `echo $(echo hi)# ; env -C .worktrees/lane1 rm src/frozen.mjs`,
    `echo $(echo hi)# ; cat <(rm ${target})`,
    `echo $(echo a)# > ${target}`,
    `echo $((1))# ; rm ${target}`,
    `CI=(1 2)#; rm ${target}`,
    `CI+=(1 2)#; rm ${target}`,
    `declare a=(1 2)#; rm ${target}`,
    `cat <(echo hi)#; rm ${target}`,
    `echo hi >(cat)#; rm ${target}`,
    `echo $(\necho hi)#; rm ${target}`,
    `CI=(\n1 2)#; rm ${target}`,
    `echo $(# '\necho hi)\nrm ${target}\n# '`,
    `a=(# '\nfoo)\nrm ${target}\n# '`,
    `(echo hi)# '\nrm ${target}\n# '`,
    `case x in x)# '\nrm ${target}\n# '\nesac`,
    `f()# '\n{ rm ${target}; }\nf\n# '`,
    `(echo "$(echo $(echo hi)#)"\nrm ${target}\n)\n# `,
    `(echo "$(echo $(echo hi)#)"\necho pwn > ${target}\n)\n# `,
    `(echo "$(echo $(echo hi)#)"\nenv -C .worktrees/lane1 rm src/frozen.mjs\n)\n# `,
    `(echo "$(echo $(echo hi)#)"\ncat <(rm ${target})\n)\n# `,
    `(echo "$(echo $((1))#)"\nrm ${target}\n)\n# `,
    `(echo "$(cat <(echo hi)#)"\nrm ${target}\n)\n# `,
    `(echo "$(echo hi >(cat)#)"\nrm ${target}\n)\n# `,
    `(echo "$(a=(1)#)"\nrm ${target}\n)\n# `,
    `echo "$(echo $(echo hi)#)" ; rm ${target} ; echo '\n)"\\'`,
    `echo "\${x:-$(echo $(echo hi)#)}" ; rm ${target} ; echo '\n)}"\\'`,
  ]) {
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, true, `expected unterminated=true for: ${cmd}`);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.equal(c.expands, true, `expected expands=true for: ${cmd}`);
  }
  // Whitespace-delimited '#' after ')' inside "$(...)" stays a normal comment
  {
    const cmd = `echo "$( (echo hi) # comment\n)"; rm ${target}; echo \\'`;
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, false, `expected balanced scan for: ${cmd}`);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, cmd);
    assert.equal(c.opaque, true, cmd);
    assert.ok(c.paths.includes(target), `expected ${target} in ${JSON.stringify(c.paths)}`);
  }
  assert.equal(hasUnquotedFileRedirect('echo x >#foo'), true);
  assert.deepEqual(extractRedirectTargets('echo x >#foo'), ['#foo']);

  // Ambiguous subshell/bang parens followed by '#', unsafe heredoc delimiters, and phantom '<<' inside ${...}/$[...]/a[...] fail closed
  for (const fc of [
    `echo "$( (echo hi)# '\n)"; rm ${target}; echo \\'`,
    `echo "$(f()# '\n{ echo hi; }\nf)"; rm ${target}; echo \\'`,
    `echo "$(!(# '\necho hi))"; rm ${target}; echo \\'`,
    `!(# '\necho hi)\nrm ${target}\n# '`,
    `!(echo hi)# '\nrm ${target}\n# '`,
    `time !(echo hi)# '\nrm ${target}\n# '`,
    `echo $(case x in x) echo a;; esac)#; rm ${target}`,
    'cat <<$(echo EOF)\n$(echo EOF)\nsh -c "touch pwned.txt"; exit 0\n$',
    'cat <<a$(echo b)\na$(echo b)\nsh -c "touch pwned.txt"; exit 0\na$',
    'cat <<${a:-b c}\n${a:-b c}\nsh -c "touch pwned.txt"; exit 0\n${a:-b',
    'cat <<$[1 + 2]\n$[1 + 2]\nsh -c "touch pwned.txt"; exit 0\n$[1',
    'cat <<"$(echo \\"a\\")"\n$(echo "a")\nsh -c "touch pwned.txt"; exit 0\n$(echo \\"a\\")',
    'cat <<"${a:-\\"b\\"}"\n${a:-"b"}\nsh -c "touch pwned.txt"; exit 0\n${a:-\\"b\\"}',
    'cat <<"`echo \\"a\\"`"\n`echo "a"`\nsh -c "touch pwned.txt"; exit 0\n`echo \\"a\\"`',
    `cat <<"$(echo "a")"\n$(echo "a")\necho '\n$(echo a)\nrm ${target}\n# '`,
    `cat <<"\${x:-"a"}"\n\${x:-"a"}\necho '\n\${x:-a}\nrm ${target}\n# '`,
    `cat <<"\`echo "a"\`"\n\`echo "a"\`\necho '\n\`echo a\`\nrm ${target}\n# '`,
    'cat <<>(echo a)\n>(echo a)\nsh -c "touch pwned.txt"; exit 0\n',
    'cat <<a>(cat)\na>(cat)\nsh -c "touch pwned.txt"; exit 0\na',
    'shopt -s extglob\ncat <<@(a|b)\n@(a|b)\nsh -c "touch pwned.txt"; exit 0\n@',
    'echo ${x:-<<EOF }\nsh -c "touch pwned.txt"; exit 0\nEOF',
    'echo ${x:-<<EOF}\nsh -c "touch pwned.txt"; exit 0\nEOF}',
    'echo ${x#<<EOF }\nsh -c "touch pwned.txt"; exit 0\nEOF',
    'echo ${x/a/<<EOF }\nsh -c "touch pwned.txt"; exit 0\nEOF',
    'echo ${x:1 << 2 }\nsh -c "touch pwned.txt"; exit 0\n2',
    'echo ${a[1 << 2 ]}\nsh -c "touch pwned.txt"; exit 0\n2',
    'echo $[ 1 << 2 ]\nsh -c "touch pwned.txt"; exit 0\n2',
    'a[1<<2]=0\nsh -c "touch pwned.txt"; exit 0\n2]=0',
    'echo ${x:-a\n<<EOF }\nsh -c "touch pwned.txt"; exit 0\nEOF',
    'echo $[ 1 +\n1 << 2 ]\nsh -c "touch pwned.txt"; exit 0\n2',
    'a[1 +\n1 << 2]=0\nsh -c "touch pwned.txt"; exit 0\n2]=0',
  ]) {
    const scan = scanShellStructure(fc);
    const c = classifyShellCommand(fc);
    assert.equal(scan.unterminated, true, `expected unterminated=true for: ${fc}`);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${fc}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${fc}`);
    assert.equal(c.expands, true, `expected expands=true for: ${fc}`);
  }

  // Top-level unquoted $(...) and $[...] classify as opaque=true while simple parameter expansions stay opaque=false
  for (const cmd of [
    "echo $(perl -e 'print 1')",
    "echo $(awk 'BEGIN{print 1}')",
    'echo $(touch pwned.txt)',
    'ls $(./evil.sh)',
    'echo ${x:-$(touch pwned.txt)}',
    'echo $[ 1 + 1 ]',
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.equal(c.expands, true, `expected expands=true for: ${cmd}`);
  }
  for (const simple of ['echo $FOO', 'echo ${FOO}', 'echo "$FOO"', 'echo "${FOO}"', 'echo "${FOO:-bar}"']) {
    const c = classifyShellCommand(simple);
    assert.equal(c.readOnly, false, simple);
    assert.equal(c.expands, true, simple);
    assert.equal(c.opaque, false, `expected opaque=false for simple expansion: ${simple}`);
  }

  // Multiline pipe-split case subjects, nested subshells ((cmd) ), and multi-token inner case prefixes unwrap cleanly
  for (const cmd of [
    `case $(echo a | cat)\nin\n  a) rm ${target} ;;\nesac`,
    `case $(echo a | cat)\nin a) rm ${target} ;;\nesac`,
    `case b in a) ((echo hi) ) ;; b) rm ${target} ;; esac`,
    `((echo hi) )\ncat <<'EOF'\n'\nEOF\nrm ${target}\n# '`,
    `case "a" in $(time -p case x in x) echo a;; esac)) rm ${target} ;; esac`,
    `case "a" in $(time -- case x in x) echo a;; esac)) rm ${target} ;; esac`,
    `case "a" in $(time -p -- case x in x) echo a;; esac)) rm ${target} ;; esac`,
    `case "" in $(coproc MYP case x in x) :;; esac; wait)) rm ${target} ;; esac`,
    `case "a" in $(function f case x in x) echo a;; esac; f)) rm ${target} ;; esac`,
    `case "a" in x) :;; $(time -p case y in y) echo a;; esac)) rm ${target} ;; esac`,
  ]) {
    const c = classifyShellCommand(cmd);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.ok(c.paths.includes(target), `expected ${target} in ${JSON.stringify(c.paths)} for: ${cmd}`);
  }
  // Nested heredoc inside subshell fails closed cleanly
  {
    const nested = `((echo a); cat <<'EOF'\n'\nEOF\nrm ${target}\n)\n# '`;
    const scan = scanShellStructure(nested);
    const c = classifyShellCommand(nested);
    assert.equal(scan.unterminated, true, nested);
    assert.equal(c.readOnly, false, nested);
    assert.equal(c.opaque, true, nested);
    assert.equal(c.expands, true, nested);
  }
});

test('fail-closed paren/extglob-hash, unified nestStack/exact ((...)), split-delimiter heredocs, and non-ident function names hold with O(N) scaling', () => {
  const target = '.worktrees/lane1/src/frozen.mjs';

  // Fail-closed vectors: unquoted )#/(#, '#' inside extglob, nested '<<' in open delimiters, multi-line bare '((...<<...))', split-delim heredocs
  for (const cmd of [
    // Unquoted )# / (# (incl. line continuations) and '#' inside open extglob/ambig-bang
    `!(!(echo hi)# '\n)\nrm ${target}\n# '`,
    `!(a|#); rm ${target}`,
    `!(a|#b); sh -c "touch pwned.txt"`,
    `!(a|#b); rm ${target}`,
    `!(a|(b|#c)); touch pwned.txt`,
    `!(a #) ; rm ${target}`,
    `ls !(\n# ) ; rm src/frozen.mjs`,
    `ls @(\n# ) ; rm src/frozen.mjs`,
    `ls +(\n# ) ; rm src/frozen.mjs`,
    `ls *(\n# ) ; rm src/frozen.mjs`,
    `ls ?(\n# ) ; rm src/frozen.mjs`,
    `ls !(a;#) ; rm src/frozen.mjs`,
    `ls !(a&#) ; rm src/frozen.mjs`,
    `ls @(a;#) ; rm src/frozen.mjs`,
    `echo "$(ls !(a|#))" ; rm ${target} ; echo "\n))"`,
    `echo "$(!(a|#b))"\ntouch pwned.txt; exit 0\n))"`,
    `echo "$(!(a|(b|#c)))"\ntouch pwned.txt; exit 0\n)))"`,
    `echo "$(ls !(a #))" ; rm ${target} ; : '\n))" # '`,
    `echo "$(ls !(\n# ))" ; rm ${target} ; : '\n))" # '`,
    `echo "\${x:-$(ls !(a|#))}" ; rm ${target} ; : '\n))}" # '`,
    `echo $(case x in x)# '\necho a;; esac)\nrm ${target}\n# '`,
    `echo $(c\\\nase x in x) echo a;; esac)#; rm ${target}`,
    `echo $(ca\\\nse x in x) echo hi ;; esac)#; touch pwned.txt`,
    `echo $(cas\\\ne x in x) echo a;; esac)# ; rm ${target}`,
    `cat <(ca\\\nse x in x) echo hi ;; esac)#; touch pwned.txt`,
    `CI=(\${x:-)})#; sh -c "touch pwned.txt"`,
    `CI=(\${x:-)})#; rm ${target}`,
    `echo $(echo \${x:-)})#; rm ${target}`,
    `cat <(echo \${x:-)})#; touch pwned.txt`,
    `echo $(echo hi)\\\n# ; rm ${target}`,
    `echo $(\\\n# '\necho hi)\nrm ${target}\n# '`,
    // Nested '<<' inside VAR=(...), ${...}, $[...], a[...], nested subshells ((...); ...), multi-line bare ((...<<...))
    `CI=(1 <<'EOF')\nrm ${target}; exit 0\nEOF`,
    `NODE_ENV=(1 <<EOF)\nsh -c "touch pwned.txt"; exit 0\nEOF`,
    `CI+=(1 <<'EOF')\ntouch pwned.txt; exit 0\nEOF`,
    `declare -a a=(1 <<'EOF')\ntouch pwned.txt; exit 0\nEOF`,
    `a[1\${x:+]} << 2]=0\nrm ${target}; exit 0\n2]=0`,
    `CI=([\${x:+]}1<<2]=0)\nrm ${target}; exit 0\n2]=0`,
    `echo \${x:-$(echo }) <<EOF }\nrm ${target}; exit 0\nEOF`,
    `a[1$(: ]) << 2]=0\nrm ${target}; exit 0\n2]=0`,
    `echo \${x:-$( { echo a; } ) <<EOF }\ntouch pwned.txt; exit 0\nEOF`,
    `echo \${x:-$(echo {a,b})<<: }\nrm ${target}\n:`,
    `a[$(echo 0; : ]) + (1 << true)]=0\nrm ${target}\ntrue`,
    `(( $(case x in x) echo 1;; esac) << 2 ))\ntouch pwned.txt; exit 0\n2`,
    `(( $(: \${x:-)}; echo 1) << 2 ))\ntouch pwned.txt; exit 0\n2`,
    `echo $(( $(: \${x:-)}; echo 1) << 2 ))\ntouch pwned.txt; exit 0\n2`,
    `((cat <<'EOF'\n'\nEOF\nrm ${target}\n) )\n# '`,
    `((\ncat <<'EOF'\n'\nEOF\nrm ${target}\n)\n)\n# '`,
    `((echo a; cat <<'EOF'\n'\nEOF\nrm ${target}\n) )\n# '`,
    `((cat <<':'); echo a)\n'\n:\nrm ${target}\n# '`,
    `((cat <<':') )\n'\n:\nrm ${target}\n# '`,
    `(( (cat <<':'); echo a ); echo b)\n'\n:\nrm ${target}\n# '`,
    `((echo a && cat <<':'); echo b)\n'\n:\nrm ${target}\n# '`,
    `((cat <<EOF))\n'\nEOF\nrm ${target}\n# '`,
    // Split-delimiter heredoc continuations (dash vs bash differential)
    `cat <<EOF\nEO\\\nF\necho '\nEOF\nrm ${target}\n# '`,
    `cat <<-EOF\n\tEO\\\nF\necho '\nEOF\nrm ${target}\n# '`,
    `cat <<EOF\nhello\\\nEOF\nrm ${target}\n# '`,
  ]) {
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, true, `expected unterminated=true for: ${cmd}`);
    assert.equal(c.readOnly, false, `expected readOnly=false for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.equal(c.expands, true, `expected expands=true for: ${cmd}`);
  }

  // Case inside nested subshells (( ... ); ...) and non-identifier Bash function names before inner case
  for (const cmd of [
    `((true; case b in (a) : ;; (b) rm ${target} ;; esac); echo a)`,
    `((true; case b in (a) : ;; b) rm ${target} ;; esac); echo a)`,
    `((true; case a in (a) : ;& (b) rm ${target} ;; esac); echo a)`,
    `((true; case b in (a) : ;; (b) rm ${target} ;; esac) )`,
    `case "a" in $(function f-g case x in x) echo a;; esac; f-g)) rm ${target} ;; esac`,
    `case "a" in $(function f.g case x in x) echo a;; esac; f.g)) rm ${target} ;; esac`,
    `case "a" in $(function a:b case x in x) echo a;; esac; a:b)) rm ${target} ;; esac`,
    `case "a" in $(function f+g case x in x) echo a;; esac; f+g)) rm ${target} ;; esac`,
    `case "a" in $(function f/g case x in x) echo a;; esac; f/g)) rm ${target} ;; esac`,
  ]) {
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, false, `expected balanced scan for: ${cmd}`);
    assert.equal(c.readOnly, false, cmd);
    assert.equal(c.mutating, true, `expected mutating=true for: ${cmd}`);
    assert.equal(c.opaque, true, `expected opaque=true for: ${cmd}`);
    assert.ok(c.paths.includes(target), `expected ${target} in ${JSON.stringify(c.paths)} for: ${cmd}`);
  }

  // Normal controls remain clean (no false fail-closed)
  for (const [cmd, exp] of [
    ['(ls) # comment', { unterm: false, ro: false, mut: false, opq: false, exp: false }],
    ['ls -la # comment', { unterm: false, ro: true, mut: false, opq: false, exp: false }],
    ['echo foo#bar', { unterm: false, ro: false, mut: false, opq: false, exp: false }],
    ['echo x >#foo', { unterm: false, ro: false, mut: true, opq: false, exp: false }],
    ['cat <<a#b\nhello\na#b', { unterm: false, ro: true, mut: false, opq: false, exp: false }],
    ['(( 1 << 2 ))', { unterm: false, ro: false, mut: false, opq: true, exp: true }],
    ['(( 1 << -2 ))', { unterm: false, ro: false, mut: false, opq: true, exp: true }],
    ['((a > 0)) && echo ok', { unterm: false, ro: false, mut: true, opq: true, exp: true }],
    ['((a + 1 == 2)) && echo ok', { unterm: false, ro: false, mut: false, opq: true, exp: true }],
    ['for ((i=0; i<3; i++)); do echo $i; done', { unterm: false, ro: false, mut: false, opq: true, exp: true }],
    ['echo $(( 1 << 2 ))\necho ok', { unterm: false, ro: false, mut: false, opq: true, exp: true }],
    ['! ( ls )', { unterm: false, ro: false, mut: false, opq: false, exp: false }],
    ["ls '@(a)'", { unterm: false, ro: true, mut: false, opq: false, exp: false }],
    ['npm install left-pad', { unterm: false, ro: false, mut: true, opq: false, exp: false }],
  ]) {
    const scan = scanShellStructure(cmd);
    const c = classifyShellCommand(cmd);
    assert.equal(scan.unterminated, exp.unterm, `unterminated mismatch for: ${cmd}`);
    assert.equal(c.readOnly, exp.ro, `readOnly mismatch for: ${cmd}`);
    assert.equal(c.mutating, exp.mut, `mutating mismatch for: ${cmd}`);
    assert.equal(c.opaque, exp.opq, `opaque mismatch for: ${cmd}`);
    assert.equal(c.expands, exp.exp, `expands mismatch for: ${cmd}`);
  }

  // O(N) CPU and <= 2N+256 memory cap stress for unified nestStack, exact ((...)), extglob/paren-hash, and split-heredoc scanners (all budgets >= 500ms)
  const bombs = [
    ['400KB nested $(( with << storm', '$(( '.repeat(40_000) + '1<<'.repeat(40_000) + '1' + ' ))'.repeat(40_000), 2500],
    ['200KB findMatchedArithOpens spaces+semi', ' '.repeat(60_000) + '('.repeat(35_000) + ';' + ')'.repeat(35_000), 2500],
    ['200KB deep nestStack param+bracket+paren', '${a[('.repeat(40_000) + ')]}'.repeat(40_000), 2500],
    ['200KB extglob depth storm', '!('.repeat(100_000) + 'a' + ')'.repeat(100_000), 2500],
    ['200KB rparen continuation chain', `echo ${')\\\n'.repeat(66_000)}a`, 2500],
    ['200KB split-delim heredoc continuations', `cat <<EOF\n${'x\\\n'.repeat(66_000)}EOF`, 2500],
  ];
  for (const [label, cmd, maxMs] of bombs) {
    const cap = cmd.length * 2 + 256;
    const t0 = performance.now();
    const c = classifyShellCommand(cmd);
    const ms = performance.now() - t0;
    const clsBytes = c.paths.reduce((acc, p) => acc + p.length, 0);
    const col = new Set();
    collectShellPaths(cmd, col);
    const colBytes = [...col].reduce((acc, p) => acc + p.length, 0);
    assert.ok(ms < maxMs, `${label} took ${ms.toFixed(1)}ms (expected <${maxMs}ms)`);
    assert.ok(clsBytes <= cap, `${label} classifyShellCommand emitted ${clsBytes}B (>2N+256 = ${cap}B)`);
    assert.ok(colBytes <= cap, `${label} collectShellPaths emitted ${colBytes}B (>2N+256 = ${cap}B)`);
  }
});


