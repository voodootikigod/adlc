// Custom node:test async generator reporter emitting a single structured JSON document.
// Designed for Node 18/20/22+ with --test-reporter=... --test-reporter-destination=<tmpFile>.

import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

function normalizeFilePath(raw) {
  if (!raw) return '';
  const str = String(raw);
  if (str.startsWith('file://')) {
    try { return fileURLToPath(str); } catch { return str; }
  }
  return str;
}

function formatError(err) {
  if (!err) return 'unknown error';
  if (typeof err === 'string') return err;
  const cause = err.cause;
  if (cause && typeof cause === 'object') {
    const code = cause.code ? `[${cause.code}] ` : '';
    const msg = cause.message || String(cause);
    return err.failureType === 'hookFailed' && err.message
      ? `${err.message}: ${code}${msg}`
      : `${code}${msg}`;
  }
  if (typeof cause === 'string' && cause.length > 0 && cause !== err.message) {
    return err.message ? `${err.message}: ${cause}` : cause;
  }
  const code = err.code ? `[${err.code}] ` : '';
  return `${code}${err.message || String(err)}`;
}

function isTopLevelFileEvent(data) {
  if (!data || data.nesting !== 0) return false;
  if (data.details?.type === 'suite') return false;
  const name = String(data.name ?? '');
  const file = normalizeFilePath(data.file);
  if (!file || !name) return false;
  // Match exact file path or path-separator-bounded relative/basename only,
  // never matching an arbitrary top-level it("...foo.test.mjs") title.
  return name === file || file.endsWith(`/${name}`) || file.endsWith(`\\${name}`);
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
      if (isTopLevelFileEvent(data)) continue; // Ignore empty-file pass sentinel
      const normFile = normalizeFilePath(data.file);
      const relFile = normFile ? relative(baseDir, normFile).replaceAll('\\', '/') : '';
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
      const failureType = data.details?.error?.failureType ?? null;
      const isSuite = data.details?.type === 'suite';
      // Only suppress redundant parent-suite wrapper when a child subtest already failed.
      // Suite hook crashes (hookFailed), synchronous describe() throws (testCodeFailure),
      // or timeouts MUST be recorded as operational errors so they never exit 0.
      if (isSuite && failureType === 'subtestsFailed') continue;

      const normFile = normalizeFilePath(data.file);
      const relFile = normFile ? relative(baseDir, normFile).replaceAll('\\', '/') : '';
      const errMsg = formatError(data.details?.error);
      if (failureType === 'cancelledByParent' || failureType === 'testTimeoutFailure') {
        cancelled += 1;
      }
      if (isTopLevelFileEvent(data) || isSuite) {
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
