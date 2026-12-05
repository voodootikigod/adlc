// Custom node:test async generator reporter emitting a single structured JSON document.
// Designed for Node 18/20/22+ with --test-reporter=... --test-reporter-destination=<tmpFile>.

import { relative } from 'node:path';

function formatError(err) {
  if (!err) return 'unknown error';
  if (typeof err === 'string') return err;
  const cause = err.cause;
  if (cause && typeof cause === 'object') {
    const code = cause.code ? `[${cause.code}] ` : '';
    const msg = cause.message || String(cause);
    return `${code}${msg}`;
  }
  const code = err.code ? `[${err.code}] ` : '';
  return `${code}${err.message || String(err)}`;
}

function isTopLevelFileCrash(data) {
  if (!data || data.nesting !== 0) return false;
  if (data.details?.type === 'suite') return false;
  const name = String(data.name ?? '');
  const file = String(data.file ?? '');
  if (!file) return false;
  // When a test file crashes at top-level load (SyntaxError / unhandled top-level throw),
  // node:test emits a nesting=0 test:fail whose name matches the file path/basename.
  return name === file || file.endsWith(name) || name.endsWith('.test.mjs');
}

export default async function* jsonReporter(source) {
  const startedAt = Date.now();
  const baseDir = process.env.ADLC_E2E_SUITE_ROOT || process.cwd();
  const tests = [];
  const failures = [];
  const operationalErrors = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let cancelled = 0;
  let aggregateDurationMs = null;

  for await (const event of source) {
    if (event.type === 'test:pass') {
      const data = event.data ?? {};
      if (data.details?.type === 'suite') continue;
      const relFile = data.file ? relative(baseDir, data.file).replaceAll('\\', '/') : '';
      const isSkipped = data.skip !== undefined || data.todo !== undefined;
      if (isSkipped) {
        skipped += 1;
      } else {
        passed += 1;
      }
      tests.push({
        file: relFile,
        name: data.name ?? '',
        status: isSkipped ? 'skipped' : 'passed',
        durationMs: Number(data.details?.duration_ms ?? 0),
      });
    } else if (event.type === 'test:fail') {
      const data = event.data ?? {};
      if (data.details?.type === 'suite') continue;
      const relFile = data.file ? relative(baseDir, data.file).replaceAll('\\', '/') : '';
      const errMsg = formatError(data.details?.error);
      const failureType = data.details?.error?.failureType ?? null;
      if (failureType === 'cancelledByParent' || failureType === 'testTimeoutFailure') {
        cancelled += 1;
      }
      if (isTopLevelFileCrash(data)) {
        operationalErrors.push({
          file: relFile,
          name: data.name ?? '',
          error: errMsg,
        });
      }
      failed += 1;
      failures.push({
        file: relFile,
        name: data.name ?? '',
        error: errMsg,
      });
      tests.push({
        file: relFile,
        name: data.name ?? '',
        status: 'failed',
        durationMs: Number(data.details?.duration_ms ?? 0),
        error: errMsg,
      });
    } else if (event.type === 'test:summary') {
      const data = event.data ?? {};
      if (data.file === undefined && typeof data.duration_ms === 'number') {
        aggregateDurationMs = data.duration_ms;
      }
    }
  }

  const total = passed + failed + skipped;
  const payload = {
    total,
    passed,
    failed,
    skipped,
    cancelled,
    durationMs: Math.round(aggregateDurationMs ?? (Date.now() - startedAt)),
    operationalErrors,
    failures,
    tests,
  };

  yield `${JSON.stringify(payload, null, 2)}\n`;
}
