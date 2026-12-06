// hollow-test/lib/verdict-checks.mjs
// Post-trial fail-closed checks, reporting, and exit-code verdict evaluation.

import { pass, gateFail, opError, printJson, reasonList } from '@adlc/core';
import { printTable, buildJsonReport } from './report.mjs';
import { INVALID_TRIES_PER_SLOT } from './mutation-loop.mjs';

export function evaluateMutationVerdict({
  results,
  fileTargets,
  diffEligibleFiles,
  mutableExplicitFiles,
  unreadableTargets,
  skippedReport,
  recoveredInflight,
  useJson,
  invalidTriesPerSlot = INVALID_TRIES_PER_SLOT,
}) {
  const filesWithResults = new Set(results.map((r) => r.file));

  if (mutableExplicitFiles.length > 0) {
    const starvedExplicitFiles = mutableExplicitFiles.filter((f) => !filesWithResults.has(f));
    if (starvedExplicitFiles.length > 0) {
      opError(
        'explicit --target/--rails file(s) produced zero mutants — ' +
        `${starvedExplicitFiles.join(', ')}: no mutable line was found (comment-only, ` +
        'blank, or a shape none of the mutation operators recognize). The requested ' +
        'target was never actually verified; refusing to report a pass.'
      );
    }
  }

  if (diffEligibleFiles.length > 0 && results.length === 0) {
    const noMutantFiles = diffEligibleFiles.filter((f) => !unreadableTargets.has(f));
    const unreadableFiles = diffEligibleFiles.filter((f) => unreadableTargets.has(f));
    const parts = [];
    if (noMutantFiles.length > 0) {
      parts.push(
        `${noMutantFiles.join(', ')}: no mutable line was found (comment-only, blank, ` +
        'or a shape none of the mutation operators recognize)'
      );
    }
    if (unreadableFiles.length > 0) {
      parts.push(`${unreadableFiles.join(', ')}: could not be read`);
    }
    opError(
      reasonList('diff-derived file(s) produced zero mutants —', parts) +
      (parts.length > 1 ? '\n' : '. ') +
      'The changed code was never actually verified; refusing to report a pass.'
    );
  }

  const undetermined = results.filter((r) => r.undetermined);
  if (undetermined.length > 0) {
    const where = undetermined.map((r) => `${r.file}:${r.line}${r.reason ? ` (${r.reason})` : ''}`).join(', ');
    opError(
      `could not syntax-check ${undetermined.length} mutant(s) (${where}) — the checker did ` +
      'not run to completion, so whether they were valid is unknown. Refusing to score them: ' +
      'treating an unknown as valid is how an unparseable mutant gets credited as a kill (#293).'
    );
  }

  const survivors = results.filter((r) => !r.killed && !r.invalid);
  const invalidMutants = results.filter((r) => r.invalid);

  if (useJson) {
    printJson({
      ...buildJsonReport(results),
      ...skippedReport(),
      ...(recoveredInflight !== null ? { recovered: recoveredInflight } : {}),
    });
  } else {
    printTable(results);
  }

  if (results.length === 0 && (diffEligibleFiles.length > 0 || mutableExplicitFiles.length > 0)) {
    opError('no mutants were generated and no target was selected — refusing to report a pass.');
  }

  const validByFile = new Map(fileTargets.map((t) => [t.file, 0]));
  for (const r of results) {
    const prev = validByFile.get(r.file) ?? 0;
    validByFile.set(r.file, prev + (r.invalid || r.undetermined ? 0 : 1));
  }

  const attempted = new Set(results.map((r) => r.file));
  const quotaByFile = new Map(fileTargets.map((t) => [t.file, t.quota]));
  const starved = [...validByFile.keys()].filter((f) => !attempted.has(f) && (quotaByFile.get(f) ?? 0) === 0);
  const noMutableLines = [...validByFile.keys()].filter((f) => !attempted.has(f) && (quotaByFile.get(f) ?? 0) > 0);

  if (starved.length > 0) {
    const otherEvidence = results.length > 0
      ? ` (${results.length} mutant(s) elsewhere in this diff already ran and were killed)`
      : '';
    opError(
      `${starved.length} selected file(s) received no mutation budget and were ` +
      `NOT prosecuted: ${starved.join(', ')} — raise --max to cover them.${otherEvidence}`
    );
  }

  // Fail closed when a changed source file with mutation budget produced zero
  // mutants (comment-only and --generated version-only files were already
  // excluded into notCovered before fileTargets was constructed).
  if (noMutableLines.length > 0) {
    const unreadable = noMutableLines.filter((f) => unreadableTargets.has(f));
    const unmutable = noMutableLines.filter((f) => !unreadableTargets.has(f));
    const parts = [];
    if (unmutable.length > 0) {
      parts.push(
        `${unmutable.join(', ')}: had budget but no mutable lines ` +
        '(imports, non-mutable constructs, or a shape none of the mutation operators recognize)'
      );
    }
    if (unreadable.length > 0) {
      parts.push(`${unreadable.join(', ')}: could not be read`);
    }
    opError(
      reasonList(`${noMutableLines.length} selected file(s) produced zero mutants and were NOT prosecuted —`, parts) +
      (parts.length > 1 ? '\n' : '. ') +
      'Refusing to report a pass when changed files were never verified.'
    );
  }

  const unchecked = [...validByFile.entries()]
    .filter(([f, valid]) => valid === 0 && attempted.has(f))
    .map(([f]) => f);
  if (unchecked.length > 0) {
    const named = unchecked.filter((f) => mutableExplicitFiles.includes(f));
    opError(
      `every mutant tried for ${unchecked.join(', ')} was syntactically invalid — no test ` +
      `ran against ${unchecked.length === 1 ? 'it' : 'them'}, so this run says nothing about ` +
      `${named.length > 0 ? 'the file(s) you asked to prosecute' : 'those changed file(s)'}. ` +
      `Up to each file's quota × ${invalidTriesPerSlot} candidates were tried; raise --max ` +
      'to try more candidates (see #293).'
    );
  }

  if (invalidMutants.length === results.length) {
    const msg =
      `every one of the ${results.length} tried mutant(s) was syntactically invalid, so ` +
      'no assertion was ever exercised — this run proves nothing. Line-based operators can ' +
      `produce unparseable code on multiline constructs (see issue #293); up to quota × ` +
      `${invalidTriesPerSlot} candidates were tried per file. Raise --max to try more, or ` +
      'narrow --target to a file with mutable single-line logic.';
    if (useJson) {
      console.error(`error: ${msg}`);
      process.exit(1);
    }
    opError(msg);
  }

  if (survivors.length > 0) {
    const failMsg = `hollow coverage — ${survivors.length} mutation(s) pass your tests`;
    if (useJson) {
      process.exit(2);
    }
    gateFail(failMsg);
  }

  pass(useJson ? undefined : 'All mutants killed — coverage gate passes');
}
