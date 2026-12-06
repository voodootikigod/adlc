// hollow-test/lib/mutation-loop.mjs
// Green baseline verification and mutation trial execution loop.

import { mutate, syntaxLanguage, createTypeScriptSyntaxWorker } from '@adlc/core';
import { readFileSafe } from './targets.mjs';
import { runMutantWithWorker, runTest, formatDiagnosticOutput } from './runner.mjs';
import { writeThenExit } from './exit.mjs';
import { writeFileAtomic } from './inflight.mjs';
import { polyglotLanguage, generatePolyglotMutants, executePolyglotMutant } from './polyglot.mjs';

// Invalid candidates must not spend the evidence budget: no test ran against them.
export const INVALID_TRIES_PER_SLOT = 8;

export async function assertGreenBaseline({ skipBaseline, testCmd, timeoutMs, cwd }) {
  if (skipBaseline) return;
  const baseline = runTest(testCmd, timeoutMs, cwd);
  if (baseline.status !== 0) {
    const reason = baseline.timedOut
      ? 'timed out'
      : baseline.spawnFailed
        ? `could not run the test command: ${baseline.reason}`
        : `exit ${baseline.status}`;
    const diagnostics = [baseline.stdout, baseline.stderr]
      .filter(Boolean)
      .map((output) => formatDiagnosticOutput(output))
      .join('');
    await writeThenExit(
      process.stderr,
      diagnostics +
        `error: baseline suite is not green (${reason}) — cannot measure mutation kill; ` +
        'fix the suite / --test-cmd first\n',
      1
    );
  }
}

export async function runMutationTrials({
  fileTargets, polyglot, includeStructural, fileTestMap, testCmd, timeoutMs, cwd, useJson, session,
}) {
  const results = [];
  const unreadableTargets = new Set();
  const hasTypeScriptTargets = fileTargets.some((t) => syntaxLanguage(t.absolutePath) === 'typescript');
  const tsWorker = hasTypeScriptTargets ? createTypeScriptSyntaxWorker() : null;

  try {
    for (const target of fileTargets) {
      const content = readFileSafe(target.absolutePath);
      if (content === null) {
        unreadableTargets.add(target.file);
        if (!useJson) {
          console.warn(`warning: could not read ${target.file} — skipping`);
        }
        continue;
      }

      if (target.quota === 0) continue;

      const polyLang = polyglot ? polyglotLanguage(target.file) : null;
      const tryLimit = target.quota * INVALID_TRIES_PER_SLOT;
      const mutants = polyLang !== null
        ? generatePolyglotMutants(content, polyLang, {
            targetLines: target.targetLines,
            maxMutants: tryLimit,
          })
        : mutate.generateMutants(content, {
            targetLines: target.targetLines,
            maxMutants: tryLimit,
            includeStructural,
          });
      const targetTestCmd = fileTestMap && typeof fileTestMap[target.file] === 'string'
        ? fileTestMap[target.file]
        : testCmd;
      let validResults = 0;

      for (const mutant of mutants) {
        let mutatedContent;
        try {
          mutatedContent = mutate.applyMutant(content, mutant);
        } catch (err) {
          if (!useJson) {
            console.warn(`warning: could not apply mutant at ${target.file}:${mutant.line} — ${err.message}`);
          }
          continue;
        }

        const beforeWrite = () => session.beforeWrite({
          absolutePath: target.absolutePath,
          file: target.file,
          original: content,
          mutated: mutatedContent,
        });
        const afterRestore = () => session.afterRestore();

        let trial;
        if (polyLang !== null) {
          trial = executePolyglotMutant({
            target,
            mutant,
            content,
            mutatedContent,
            polyLang,
            targetTestCmd,
            timeoutMs,
            cwd,
            runTestFn: runTest,
            writeFileFn: writeFileAtomic,
            beforeWrite,
            afterRestore,
          });
        } else {
          beforeWrite();
          trial = await runMutantWithWorker(
            target.absolutePath,
            content,
            mutatedContent,
            targetTestCmd,
            timeoutMs,
            cwd,
            { tsWorker }
          );
          afterRestore();
        }

        results.push({
          file: target.file,
          line: mutant.line,
          operator: mutant.operator,
          killed: trial.killed,
          invalid: trial.invalid === true,
          undetermined: trial.undetermined === true,
          reason: trial.reason ?? null,
          timedOut: trial.timedOut,
          original: mutant.original,
          mutated: mutant.mutated,
        });
        if (!trial.invalid && !trial.undetermined) validResults++;
        if (validResults >= target.quota) break;
      }
    }
  } finally {
    tsWorker?.close();
  }

  return { results, unreadableTargets };
}
