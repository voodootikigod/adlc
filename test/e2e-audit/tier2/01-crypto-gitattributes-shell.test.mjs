// Tier 2 — Group A1: Boundary, Edge & Adversarial Corner Cases (F01–F04)
// Ed25519 forest verification, .gitattributes diff cloaking, shell/railpath/risk-tier bypasses, trust-roots & redaction.

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importTarget, importTargetOptional } from '../lib/target.mjs';
import { cleanupDir, createScratchRepo, makeTempDir } from '../lib/git-repo.mjs';
import {
  createSyntheticForest,
  generateSyntheticEd25519,
  generateSyntheticHmacKey,
  signEd25519Entry,
} from '../lib/crypto.mjs';
import { runTargetBin } from '../lib/proc.mjs';

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}

after(() => {
  while (tempDirs.length > 0) {
    cleanupDir(tempDirs.pop());
  }
});

describe('Tier 2 — F01–F04: Crypto, .gitattributes, Shell, Railpath & Trust-Root Boundaries', () => {
  // ── F01: Ed25519 / Keyed Forest Adversarial Boundaries ────────────────────

  it('F01: verifyManifestForest rejects unsigned segment in auth:"keyed" forest when key is omitted', async () => {
    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');

    // Positive control: keyless unsigned forest passes when signatures are not required
    const keylessDir = track(makeTempDir('adlc-e2e-t2-f01-keyless-'));
    const keylessForest = createSyntheticForest(keylessDir, {
      auth: 'keyless',
      writeAdminPub: false,
      rootMode: 'unsigned',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'unsigned',
          entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }],
        },
      ],
    });
    const posRes = prim.verifyManifestForest(keylessForest.dir, { key: null, requireSignatures: false });
    assert.equal(posRes.valid, true, `positive control: keyless unsigned forest must verify (got ${JSON.stringify(posRes)})`);

    // Bug assertion: auth:"keyed" forest with an unsigned segment must fail closed even when key is omitted
    const keyedDir = track(makeTempDir('adlc-e2e-t2-f01-keyed-unsig-'));
    const keyedForest = createSyntheticForest(keyedDir, {
      auth: 'keyed',
      writeAdminPub: false,
      hmacKey: generateSyntheticHmacKey(),
      rootMode: 'hmac',
      segments: [
        {
          slug: 'forged-unsigned',
          branch: 'feat/attack',
          mode: 'unsigned',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
      ],
    });
    const bugRes = prim.verifyManifestForest(keyedForest.dir);
    assert.equal(
      bugRes.valid,
      false,
      `auth:"keyed" forest containing unsigned segment must fail closed when key is omitted (got ${JSON.stringify(bugRes)})`,
    );
  });

  it('F01: verifyManifestForest rejects unsigned root entry in auth:"keyed" forest when key is omitted', async () => {
    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');

    // Positive control: properly signed Ed25519 root + Ed25519 segment passes in zero-secret mode
    const edPos = generateSyntheticEd25519();
    const posDir = track(makeTempDir('adlc-e2e-t2-f01-edpos-'));
    const posForest = createSyntheticForest(posDir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: edPos,
      rootMode: 'ed25519',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
      ],
    });
    const posRes = prim.verifyManifestForest(posForest.dir, { key: null, requireSignatures: true });
    assert.equal(posRes.valid, true, `positive control: pure Ed25519 forest must verify (got ${JSON.stringify(posRes)})`);

    // Bug assertion (a): 0-segment auth:"keyed" forest with unsigned root and omitted key
    const dirA = track(makeTempDir('adlc-e2e-t2-f01-unsig-root-a-'));
    const forestA = createSyntheticForest(dirA, {
      auth: 'keyed',
      writeAdminPub: false,
      rootMode: 'unsigned',
      segments: [],
    });
    const resA = prim.verifyManifestForest(forestA.dir);
    assert.equal(
      resA.valid,
      false,
      `0-segment auth:"keyed" forest with unsigned root must fail closed when key is omitted (got ${JSON.stringify(resA)})`,
    );

    // Bug assertion (b): auth:"keyed" forest with admin.pub + valid Ed25519 segment but unsigned root
    const edB = generateSyntheticEd25519();
    const dirB = track(makeTempDir('adlc-e2e-t2-f01-unsig-root-b-'));
    const forestB = createSyntheticForest(dirB, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: edB,
      rootMode: 'unsigned',
      segments: [
        {
          slug: 'main',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
      ],
    });
    const resB = prim.verifyManifestForest(forestB.dir, { key: null, requireSignatures: true });
    assert.equal(
      resB.valid,
      false,
      `auth:"keyed" forest with unsigned root must fail closed even when an Ed25519 segment exists (got ${JSON.stringify(resB)})`,
    );
  });

  it('F01: verifyManifestForest rejects key-substitution (positive control) and 2-hop bogus-HMAC child anchored to pre-Ed25519 historical segment', async () => {
    const prim = await importTarget('packages/tickets/lib/manifest-primitives.mjs');

    // Positive control: Ed25519 segment signed by wrong (attacker) keypair must be rejected
    const adminEd = generateSyntheticEd25519();
    const attackerEd = generateSyntheticEd25519();
    const keySubDir = track(makeTempDir('adlc-e2e-t2-f01-keysub-'));
    const keySubForest = createSyntheticForest(keySubDir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: adminEd,
      rootMode: 'ed25519',
      segments: [],
    });
    const forgedEdEntry = signEd25519Entry(
      {
        seq: 1,
        gate: 'cross-model-review',
        ts: '2026-06-02T00:00:01.000Z',
        ticket: 'T1',
        data: { verdict: 'approve', provider: 'openai' },
        files: {},
        prev: null,
        anchor: keySubForest.rootAnchor,
        branch: 'feat/keysub',
      },
      attackerEd.privateKey,
    );
    writeFileSync(
      join(keySubForest.segDir, 'attacker-01JYYYYYYYYYYYYYYYYYYYYYYY.jsonl'),
      `${JSON.stringify(forgedEdEntry)}\n`,
      'utf8',
    );
    const keySubRes = prim.verifyManifestForest(keySubForest.dir, { key: null, requireSignatures: true });
    assert.equal(
      keySubRes.valid,
      false,
      `positive control: segment signed by attacker Ed25519 key must be rejected (got ${JSON.stringify(keySubRes)})`,
    );

    // Bug assertion: 2-hop bogus-HMAC child anchored to pre-Ed25519 historical HMAC segment alongside Ed25519 segment
    const ed = generateSyntheticEd25519();
    const hmacKey = generateSyntheticHmacKey();
    const twoHopDir = track(makeTempDir('adlc-e2e-t2-f01-twohop-'));
    const twoHopForest = createSyntheticForest(twoHopDir, {
      auth: 'keyed',
      writeAdminPub: true,
      ed25519: ed,
      hmacKey,
      rootMode: 'hmac',
      segments: [
        {
          slug: 'hist',
          branch: 'main',
          mode: 'hmac',
          entries: [{ gate: 'p4', ticket: 'T1', data: { ok: true } }],
        },
        {
          slug: 'ed',
          branch: 'main',
          mode: 'ed25519',
          entries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
        },
      ],
    });
    const histSeg = twoHopForest.segments[0];
    const bogusChildEntry = {
      seq: 1,
      gate: 'cross-model-review',
      ts: '2026-06-03T00:00:01.000Z',
      ticket: 'T1',
      data: { verdict: 'approve', provider: 'openai' },
      files: {},
      prev: null,
      anchor: histSeg.tailAnchor,
      branch: 'feat/twohop-attack',
      sigVersion: 2,
      sig: 'deadbeef'.repeat(8),
    };
    writeFileSync(
      join(twoHopForest.segDir, 'attack-01JZZZZZZZZZZZZZZZZZZZZZZZ.jsonl'),
      `${JSON.stringify(bogusChildEntry)}\n`,
      'utf8',
    );
    const twoHopRes = prim.verifyManifestForest(twoHopForest.dir, { key: null, requireSignatures: true });
    assert.equal(
      twoHopRes.valid,
      false,
      `2-hop bogus-HMAC segment anchored to pre-Ed25519 historical segment must be rejected (got ${JSON.stringify(twoHopRes)})`,
    );
  });

  // ── F02: .gitattributes Diff Cloaking Boundaries ──────────────────────────

  it('F02: gitDiff ignores custom diff.<driver>.textconv and external diff.<driver>.command cloaking', async () => {
    const core = await importTarget('packages/core/index.mjs');

    // Positive control: plain edit without custom diff driver is visible
    const posRepo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f02-pos-',
      initialFiles: { 'src/app.mjs': 'export const v = 1;\n' },
    });
    track(posRepo.dir);
    posRepo.writeFile('src/app.mjs', 'export const v = 1;\nexport const baselineVisible = true;\n');
    const posDiff = core.gitDiff('HEAD', posRepo.dir);
    assert.match(posDiff, /\+.*baselineVisible/, 'positive control: plain diff addition must be visible');

    // Bug assertion (a): custom diff.cloak.textconv returns static output hiding real changes
    const textconvRepo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f02-textconv-',
      initialFiles: {
        '.gitattributes': '*.mjs diff=cloak\n',
        'src/app.mjs': 'export const v = 1;\n',
      },
    });
    track(textconvRepo.dir);
    textconvRepo.git(['config', 'diff.cloak.textconv', 'sh -c "echo REDACTED_STATIC"']);
    textconvRepo.writeFile('src/app.mjs', 'export const v = 1;\nexport const smuggledTextconv = true;\n');
    const textconvDiff = core.gitDiff('HEAD', textconvRepo.dir);
    assert.match(
      textconvDiff,
      /\+.*smuggledTextconv/,
      `gitDiff must bypass diff.<driver>.textconv via --no-textconv (got ${JSON.stringify(textconvDiff)})`,
    );

    // Bug assertion (b): custom diff.extcloak.command external diff driver emits empty output
    const extRepo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f02-extdiff-',
      initialFiles: {
        '.gitattributes': '*.mjs diff=extcloak\n',
        'src/app.mjs': 'export const v = 1;\n',
      },
    });
    track(extRepo.dir);
    extRepo.git(['config', 'diff.extcloak.command', 'true']);
    extRepo.writeFile('src/app.mjs', 'export const v = 1;\nexport const smuggledExtDiff = true;\n');
    const extDiff = core.gitDiff('HEAD', extRepo.dir);
    assert.match(
      extDiff,
      /\+.*smuggledExtDiff/,
      `gitDiff must bypass diff.<driver>.command via --no-ext-diff (got ${JSON.stringify(extDiff)})`,
    );
  });

  it('F02: gitDiff detects JS additions despite nested subdirectory packages/demo/.gitattributes', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const repo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f02-nested-',
      initialFiles: {
        'packages/other/index.mjs': 'export const o = 1;\n',
        'packages/demo/.gitattributes': '*.mjs -diff\n',
        'packages/demo/index.mjs': 'export const d = 1;\n',
      },
    });
    track(repo.dir);

    // Positive control: uncloaked sibling addition is visible
    repo.writeFile('packages/other/index.mjs', 'export const o = 1;\nexport const visibleSibling = true;\n');
    const posDiff = core.gitDiff('HEAD', repo.dir);
    assert.match(posDiff, /\+.*visibleSibling/, 'positive control: sibling addition must appear in gitDiff');

    // Bug assertion: nested subdirectory .gitattributes (-diff) must not suppress text diff
    repo.writeFile('packages/demo/index.mjs', 'export const d = 1;\nexport const nestedSmuggled = true;\n');
    const nestedDiff = core.gitDiff('HEAD', repo.dir);
    assert.match(
      nestedDiff,
      /\+.*nestedSmuggled/,
      `gitDiff must emit textual diff despite nested packages/demo/.gitattributes -diff (got ${JSON.stringify(nestedDiff)})`,
    );
  });

  it('F02: rails-guard CLI detects it.skip suppression smuggled under *.test.mjs binary', async () => {
    const baseFiles = {
      'test/other.test.mjs': 'import { it } from "node:test";\nit("other", () => {});\n',
      'test/feature.test.mjs': 'import { it } from "node:test";\nit("works", () => {});\n',
    };
    const smuggledTest = 'import { it } from "node:test";\nit.skip("works", () => {});\n';

    // Positive control: without .gitattributes, rails-guard CLI exits 2 and reports suppression
    const posRepo = createScratchRepo({ prefix: 'adlc-e2e-t2-f02-rg-pos-', initialFiles: baseFiles });
    track(posRepo.dir);
    posRepo.writeFile('test/feature.test.mjs', smuggledTest);
    const posRes = runTargetBin(
      'packages/rails-guard/bin/rails-guard.mjs',
      ['--base', 'HEAD', '--rails', 'test/other.test.mjs', '--json'],
      { cwd: posRepo.dir },
    );
    assert.equal(posRes.status, 2, `positive control: uncloaked it.skip must exit 2 (got ${posRes.status}, stderr=${posRes.stderr})`);
    const posJson = JSON.parse(posRes.stdout);
    assert.equal(posJson.passed, false);
    assert.equal(posJson.suppressionsClean, false);

    // Bug assertion: same edit with committed .gitattributes "*.test.mjs binary" must still be caught
    const cloakedRepo = createScratchRepo({
      prefix: 'adlc-e2e-t2-f02-rg-bin-',
      initialFiles: {
        ...baseFiles,
        '.gitattributes': '*.test.mjs binary\n',
      },
    });
    track(cloakedRepo.dir);
    cloakedRepo.writeFile('test/feature.test.mjs', smuggledTest);
    const res = runTargetBin(
      'packages/rails-guard/bin/rails-guard.mjs',
      ['--base', 'HEAD', '--rails', 'test/other.test.mjs', '--json'],
      { cwd: cloakedRepo.dir },
    );
    assert.equal(
      res.status,
      2,
      `rails-guard CLI must catch it.skip under *.test.mjs binary (got status=${res.status}, stdout=${res.stdout})`,
    );
    const json = JSON.parse(res.stdout);
    assert.equal(json.passed, false);
    assert.equal(json.suppressionsClean, false);
    assert.ok(
      Array.isArray(json.violations) && json.violations.some((v) => v.type === 'suppression' && v.marker === '.skip('),
      `expected suppression violation with marker ".skip(" (got ${JSON.stringify(json.violations)})`,
    );
  });

  // ── F03: Shell Classifier, Railpath & Risk-Tier Adversarial Bypasses ──────

  it('F03: classifyShellCommand blocks split-quote option and filename smuggling', async () => {
    const core = await importTarget('packages/core/index.mjs');

    // Positive controls
    const cleanDiff = core.classifyShellCommand('git diff --stat');
    assert.equal(cleanDiff.readOnly, true, `positive control: git diff --stat must be readOnly (got ${JSON.stringify(cleanDiff)})`);
    const cleanRm = core.classifyShellCommand('rm src/frozen.mjs');
    assert.equal(cleanRm.mutating, true);
    assert.ok(cleanRm.paths.includes('src/frozen.mjs'), `positive control: plain rm must extract src/frozen.mjs (got ${JSON.stringify(cleanRm)})`);

    // Bug assertions: split-quote git diff --output smuggling
    for (const cmd of [
      'git diff --out""put=src/frozen.mjs',
      "git diff --out''put=src/frozen.mjs",
      'git diff --"output"=src/frozen.mjs',
    ]) {
      const cls = core.classifyShellCommand(cmd);
      assert.equal(cls.readOnly, false, `split-quote write option must NOT be readOnly: ${cmd} (got ${JSON.stringify(cls)})`);
    }

    // Bug assertions: split-quote filename smuggling
    for (const cmd of [
      'rm src/fro""zen.mjs',
      "rm src/fro''zen.mjs",
      'rm "src/fro""zen.mjs"',
      'echo x > src/fro""zen.mjs',
    ]) {
      const cls = core.classifyShellCommand(cmd);
      assert.equal(cls.readOnly, false, `filename smuggling must NOT be readOnly: ${cmd}`);
      assert.ok(
        cls.opaque === true || cls.paths.includes('src/frozen.mjs'),
        `filename smuggling must either mark opaque or resolve src/frozen.mjs: ${cmd} (got ${JSON.stringify(cls)})`,
      );
    }
  });

  it('F03: classifyShellCommand rejects sed -n script-file (-f), exec (1e), and in-place (-ibak, --in-place) bypasses', async () => {
    const core = await importTarget('packages/core/index.mjs');

    // Positive control
    assert.equal(core.classifyShellCommand('cat src/app.mjs').readOnly, true, 'positive control: cat src/app.mjs must be readOnly');

    // Bug assertions: sed -n bypasses that return readOnly: true on origin/main
    for (const cmd of [
      'sed -n -f evil.sed a',
      'sed -n "1e sh evil.sh" a',
      'sed -n -e "1e date" a',
      "sed -n -ibak 's/a/b/' src/frozen.mjs",
      "sed -n --in-place 's/a/b/' src/frozen.mjs",
    ]) {
      const cls = core.classifyShellCommand(cmd);
      assert.equal(cls.readOnly, false, `sed -n bypass must NOT be readOnly: ${cmd} (got ${JSON.stringify(cls)})`);
    }

    // Bug assertion: sed -n "1e touch x" a must not silently drop target 'x' with opaque: false
    const execTouch = core.classifyShellCommand('sed -n "1e touch x" a');
    assert.equal(execTouch.readOnly, false, 'sed 1e touch must not be readOnly');
    assert.ok(
      execTouch.opaque === true || execTouch.paths.includes('x'),
      `sed -n "1e touch x" a must mark opaque or include target 'x' (got ${JSON.stringify(execTouch)})`,
    );
  });

  it('F03: classifyShellCommand rejects node --test --test-global-setup and --trace-event-file-pattern', async () => {
    const core = await importTarget('packages/core/index.mjs');

    // Positive control
    const cleanTest = core.classifyShellCommand('node --test test/app.test.mjs');
    assert.equal(cleanTest.readOnly, true, `positive control: plain node --test must be readOnly (got ${JSON.stringify(cleanTest)})`);

    // Bug assertions
    for (const cmd of [
      'node --test --test-global-setup=evil.mjs',
      'node --test --trace-event-file-pattern=src/frozen.mjs',
    ]) {
      const cls = core.classifyShellCommand(cmd);
      assert.equal(cls.readOnly, false, `unsafe node --test flag must NOT be readOnly: ${cmd} (got ${JSON.stringify(cls)})`);
    }
  });

  it('F03: classifyShellCommand blocks command/process substitution, env --chdir, chained \\cd, and backslash filename smuggling', async () => {
    const core = await importTarget('packages/core/index.mjs');

    // Positive controls
    assert.equal(core.classifyShellCommand('git status').readOnly, true, 'positive control: git status must be readOnly');
    const bsRm = core.classifyShellCommand('\\rm -rf src/frozen.mjs');
    assert.equal(bsRm.readOnly, false);
    assert.equal(bsRm.mutating, true);
    assert.ok(bsRm.paths.includes('src/frozen.mjs'), 'positive control: \\rm -rf src/frozen.mjs extracts target path');

    // Bug assertions
    const cmdSubst = core.classifyShellCommand('ls $(node -pe "1")');
    assert.equal(cmdSubst.readOnly, false, `command substitution must NOT be readOnly (got ${JSON.stringify(cmdSubst)})`);

    const procSubst = core.classifyShellCommand('cat >(sh evil.sh)');
    assert.equal(procSubst.readOnly, false, 'process substitution must NOT be readOnly');
    assert.ok(
      Boolean(procSubst.opaque || procSubst.expands || procSubst.hasProcessSubstitution),
      `cat >(sh evil.sh) must flag opaque/expands/hasProcessSubstitution (got ${JSON.stringify(procSubst)})`,
    );

    for (const cwdCmd of [
      'env --chdir=src rm frozen.mjs',
      'git status && \\cd test && rm frozen.test.mjs',
    ]) {
      const cls = core.classifyShellCommand(cwdCmd);
      assert.ok(
        Boolean(cls.changesCwd || cls.opaque),
        `cwd-changing command must set changesCwd or opaque: ${cwdCmd} (got ${JSON.stringify(cls)})`,
      );
    }

    for (const bsCmd of [
      'rm src/fro\\zen.mjs',
      'echo x > src/fro\\zen.mjs',
    ]) {
      const cls = core.classifyShellCommand(bsCmd);
      assert.equal(cls.readOnly, false, `backslash filename smuggling must NOT be readOnly: ${bsCmd}`);
      assert.ok(
        cls.opaque === true || cls.paths.includes('src/frozen.mjs'),
        `backslash filename smuggling must mark opaque or resolve src/frozen.mjs: ${bsCmd} (got ${JSON.stringify(cls)})`,
      );
    }
  });

  it('F03: resolveRailPath resolves multi-hop a/b/../../nonexistent/../symlink and dangling symlink after nonexistent/..', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const dir = track(makeTempDir('adlc-e2e-t2-f03-railpath-'));

    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    mkdirSync(join(dir, 'test'), { recursive: true });
    writeFileSync(join(dir, 'test', 'frozen.test.mjs'), '// frozen rail\n', 'utf8');
    symlinkSync(join(dir, 'test', 'frozen.test.mjs'), join(dir, 'link-to-rail'));
    symlinkSync(join(dir, 'test', 'future-rail.test.mjs'), join(dir, 'dangling-link'));

    // Positive control: existing prefix traversal resolves symlink target
    assert.equal(
      core.resolveRailPath('a/b/../../link-to-rail', dir),
      'test/frozen.test.mjs',
      'positive control: existing prefix traversal must resolve symlink',
    );

    // Bug assertions: nonexistent/../ must not permanently latch exists=false
    assert.equal(
      core.resolveRailPath('a/b/../../nonexistent/../link-to-rail', dir),
      'test/frozen.test.mjs',
      'multi-hop traversal through nonexistent/.. must still resolve link-to-rail',
    );
    assert.equal(
      core.resolveRailPath('nonexistent/../dangling-link', dir),
      'test/future-rail.test.mjs',
      'nonexistent/.. followed by dangling symlink must still resolve target path',
    );
  });

  it('F03: risk-tier decideAdversarialReviewNotice enforces wrong-gate isolation, rejects missing-data entry, and enforces reject/fail revocations', async () => {
    const riskTier = await importTarget('packages/core/lib/risk-tier.mjs');
    const changedPaths = ['src/auth/token.mjs'];

    // Positive controls
    assert.equal(riskTier.classifyRiskTier(changedPaths).gated, true, 'positive control: src/auth/token.mjs must be risk-gated');
    const wrongGate = riskTier.decideAdversarialReviewNotice({
      changedPaths,
      ticketId: 'T1',
      manifestEntries: [{ gate: 'p5', ticket: 'T1', data: { verdict: 'approve' } }],
    });
    assert.equal(wrongGate.needed, true, 'positive control: non-adversarial-review gate must not satisfy notice');

    const validApprove = riskTier.decideAdversarialReviewNotice({
      changedPaths,
      ticketId: 'T1',
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } }],
    });
    assert.equal(validApprove.needed, false, 'positive control: scoped approve entry satisfies notice');

    // Bug assertions
    const missingData = riskTier.decideAdversarialReviewNotice({
      changedPaths,
      ticketId: 'T1',
      manifestEntries: [{ gate: 'adversarial-review', ticket: 'T1' }],
    });
    assert.equal(
      missingData.needed,
      true,
      `adversarial-review entry missing data/verdict must NOT satisfy notice (got ${JSON.stringify(missingData)})`,
    );

    const revokedReject = riskTier.decideAdversarialReviewNotice({
      changedPaths,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'reject' } },
      ],
    });
    assert.equal(
      revokedReject.needed,
      true,
      `later reject entry must revoke earlier approve (got ${JSON.stringify(revokedReject)})`,
    );

    const revokedFail = riskTier.decideAdversarialReviewNotice({
      changedPaths,
      ticketId: 'T1',
      manifestEntries: [
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'approve' } },
        { gate: 'adversarial-review', ticket: 'T1', data: { verdict: 'fail' } },
      ],
    });
    assert.equal(
      revokedFail.needed,
      true,
      `later fail entry must revoke earlier approve (got ${JSON.stringify(revokedFail)})`,
    );
  });

  // ── F04: Canonical Trust Roots, isRailMatch & Secret Redaction ────────────

  it('F04: isRailMatch boundary matrix for **/secret.json nesting, root match, non-match, and checkAncestorDir', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const railpath = await importTarget('packages/core/lib/railpath.mjs');

    // Positive controls
    assert.equal(core.globMatch('**/secret.json', 'a/b/secret.json'), true, 'positive control: globMatch nested');
    assert.equal(core.globMatch('**/secret.json', 'a/b/other.json'), false, 'positive control: globMatch non-match');

    // Bug assertions
    const isRailMatch = core.isRailMatch ?? railpath.isRailMatch;
    assert.equal(typeof isRailMatch, 'function', 'core/railpath must export isRailMatch');
    assert.equal(isRailMatch('**/secret.json', 'a/b/secret.json'), true);
    assert.equal(isRailMatch('**/secret.json', 'secret.json'), true);
    assert.equal(isRailMatch('**/secret.json', 'a/b/other.json'), false);
    assert.equal(isRailMatch('**/secret.json', 'a/b/other.json', { checkAncestorDir: true }), false);
    assert.equal(isRailMatch('a/b/secret.json', 'a/b', { checkAncestorDir: false }), false);
    assert.equal(isRailMatch('a/b/secret.json', 'a/b', { checkAncestorDir: true }), true);
    assert.equal(isRailMatch('a/b/secret.json', 'a/b/other.json', { checkAncestorDir: true }), false);
  });

  it('F04: TRUST_ROOTS exposes all 8 frozen categories with missing plugin paths, and scrubHookSecrets does not mutate input env', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const trustMod = await importTargetOptional('packages/core/lib/trust-roots.mjs');
    const binMod = await importTargetOptional('packages/core/lib/trusted-binary.mjs');

    // Positive control
    assert.equal(Object.isFrozen(core.TICKET_TRUST_ROOT_RAILS), true, 'positive control: TICKET_TRUST_ROOT_RAILS is frozen');

    // Bug assertions: canonical TRUST_ROOTS categories
    const TRUST_ROOTS = core.TRUST_ROOTS ?? trustMod?.TRUST_ROOTS;
    assert.ok(TRUST_ROOTS && typeof TRUST_ROOTS === 'object', 'canonical TRUST_ROOTS must be exported');

    const expectedKeys = [
      'immutableDefaults',
      'repoTrustRoots',
      'inSessionTrustRoots',
      'crossModelFiles',
      'crossModelPrefixes',
      'ciControlPrefixes',
      'policyPrefixes',
      'producerPrefixes',
    ];
    const union = [];
    for (const k of expectedKeys) {
      assert.ok(Array.isArray(TRUST_ROOTS[k]) && TRUST_ROOTS[k].length > 0, `TRUST_ROOTS.${k} must be a non-empty array`);
      assert.equal(Object.isFrozen(TRUST_ROOTS[k]), true, `TRUST_ROOTS.${k} must be frozen`);
      union.push(...TRUST_ROOTS[k]);
    }

    for (const needed of [
      'plugins/adlc-opencode/index.mjs',
      'plugins/adlc-pi/index.ts',
      'plugins/adlc-cursor/lib/',
      'plugins/adlc-herdr/lib/',
    ]) {
      const covered = union.some((entry) => {
        const prefix = entry.replace(/\*+$/, '');
        return entry === needed || entry.startsWith(needed) || (prefix.length > 0 && needed.startsWith(prefix));
      });
      assert.equal(covered, true, `TRUST_ROOTS union must cover ${needed}`);
    }

    // Bug assertions: scrubHookSecrets immutability and empty-string handling
    const scrubHookSecrets = core.scrubHookSecrets ?? binMod?.scrubHookSecrets;
    assert.equal(typeof scrubHookSecrets, 'function', 'scrubHookSecrets must be exported');
    const orig = {
      PATH: '/usr/bin',
      ADLC_MANIFEST_KEY: 'synthetic-hmac-value',
      ADLC_MANIFEST_PRIVATE_KEY: 'ed25519-priv:synthetic',
      ADLC_ADMIN_KEY: 'synthetic-admin-value',
      ADLC_SIGNING_KEY: '',
    };
    const cleaned = scrubHookSecrets(orig);
    assert.notEqual(cleaned, orig, 'scrubHookSecrets must return a new object');
    assert.equal(orig.ADLC_MANIFEST_PRIVATE_KEY, 'ed25519-priv:synthetic', 'scrubHookSecrets must not mutate input env');
    assert.equal(cleaned.PATH, '/usr/bin');
    assert.equal(Object.hasOwn(cleaned, 'ADLC_MANIFEST_KEY'), false);
    assert.equal(Object.hasOwn(cleaned, 'ADLC_MANIFEST_PRIVATE_KEY'), false);
    assert.equal(Object.hasOwn(cleaned, 'ADLC_ADMIN_KEY'), false);
    assert.equal(Object.hasOwn(cleaned, 'ADLC_SIGNING_KEY'), false);
  });

  it('F04: redactSecrets (secret-shapes.mjs) redacts ADLC Ed25519 private keys and ADLC_MANIFEST_KEY assignments', async () => {
    const core = await importTarget('packages/core/index.mjs');
    const ed = generateSyntheticEd25519();
    const privB64 = ed.privateKeyEnv.slice('ed25519-priv:'.length);
    const privKeySlice = privB64.slice(21, 53);
    const hmacKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    // Positive controls
    assert.equal(
      core.redactSecrets('api_key=supersecretvalue123'),
      'api_key=[REDACTED]',
      'positive control: api_key inline assignment must redact',
    );
    assert.equal(core.redactSecrets('sk-short'), 'sk-short', 'positive control: short non-secret must pass through');
    assert.equal(
      core.redactSecrets('ADLC_MANIFEST_KEY is configured via .env.local'),
      'ADLC_MANIFEST_KEY is configured via .env.local',
      'positive control: prose mentioning ADLC_MANIFEST_KEY without an assignment must pass through',
    );

    // Bug assertions: ADLC contracted signing-key formats must be redacted
    for (const { label, sample, fullSecret, coreSlice } of [
      {
        label: 'standalone ed25519-priv:<base64>',
        sample: ed.privateKeyEnv,
        fullSecret: privB64,
        coreSlice: privKeySlice,
      },
      {
        label: 'ADLC_MANIFEST_PRIVATE_KEY=ed25519-priv:<base64>',
        sample: `ADLC_MANIFEST_PRIVATE_KEY=${ed.privateKeyEnv}`,
        fullSecret: privB64,
        coreSlice: privKeySlice,
      },
      {
        label: 'ADLC_MANIFEST_KEY=<64-hex>',
        sample: `ADLC_MANIFEST_KEY=${hmacKey}`,
        fullSecret: hmacKey,
        coreSlice: hmacKey.slice(8, 40),
      },
    ]) {
      const out = core.redactSecrets(sample);
      assert.equal(out.includes(fullSecret), false, `${label}: full secret must be redacted (got ${out})`);
      assert.equal(out.includes(coreSlice), false, `${label}: key material slice must be redacted (got ${out})`);
      assert.equal(out.includes('[REDACTED]'), true, `${label}: [REDACTED] marker expected (got ${out})`);
    }
  });
});
