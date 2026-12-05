import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyShellCommand,
  collectShellPaths,
  shellChangesCwd,
  shellHasExpansion,
  shellHasMutation,
  shellHasOpaqueMutation,
  shellHasProcessSubstitution,
  shellHasWriteOption,
  shellIsPositivelyReadOnly,
  shellTokens,
} from '../lib/shell.mjs';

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
