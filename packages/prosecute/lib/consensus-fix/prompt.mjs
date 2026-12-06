/**
 * prompt.mjs — Build the LLM prompt for a fix candidate.
 * Pure: no I/O, no network.
 */

import { buildFileExcerpt } from './region.mjs';
import { tail, fence } from '@adlc/core';
import { formatCustomLensesSection } from '../lenses.mjs';

// Test output is whatever the code under test printed, and a ``` block is
// escaped by writing ``` (#1010). Same cap as the tail() above so the content
// is not capped twice.
const TEST_OUTPUT_MAX_CHARS = 4000;
const FILE_EXCERPT_MAX_CHARS = 8000;

// Re-exported for backward compatibility — packages/consensus-fix/test and
// lib/region.mjs both import `tail` from this file. The implementation now
// lives in @adlc/core (issue #280: hoisted so parallax and fleet can share
// the same length-capping helper instead of each growing their own copy).
export { tail };

/**
 * Build the user prompt for asking the LLM to produce a minimal fix.
 *
 * Source files are embedded as EXCERPTS (issue #279), not whole files: the
 * window around whatever lines the test output references each file at,
 * falling back to a length-capped tail when no reference is found. Every
 * excerpt is line-numbered and states the file's real total line count, so
 * the model knows exactly which lines a hunk's startLine/endLine addresses
 * even though it isn't seeing every line.
 *
 * @param {object} opts
 * @param {string} opts.testCmd
 * @param {string} opts.testOutput  — raw output from the failing test run
 * @param {{ [path]: string }} opts.snapshot — { path: content }
 * @returns {string}
 */
export function buildPrompt({ testCmd, testOutput, snapshot, customLenses = [] }) {
  const tailedOutput = tail(testOutput, TEST_OUTPUT_MAX_CHARS);

  const fileBlocks = Object.entries(snapshot)
    .map(([path, content]) => {
      const excerpt = buildFileExcerpt({ content, testOutput, filePath: path });
      const note = excerpt.windowed
        ? ` (excerpt — file has ${excerpt.totalLines} lines total; line numbers shown below are the REAL file's line numbers)`
        : ` (${excerpt.totalLines} lines, shown in full)`;
      return `### ${path}${note}\n${fence(`FILE:${path}`, excerpt.text, FILE_EXCERPT_MAX_CHARS)}`;
    })
    .join('\n\n');

  const lensesSection = formatCustomLensesSection(customLenses);

  return [
    `This test command fails:`,
    `\`\`\``,
    testCmd,
    `\`\`\``,
    ``,
    `Test output (last ${TEST_OUTPUT_MAX_CHARS} chars):`,
    fence('TEST_OUTPUT', tailedOutput, TEST_OUTPUT_MAX_CHARS),
    ``,
    `Source files:`,
    ``,
    fileBlocks,
    ...(lensesSection ? ['', lensesSection] : []),
    ``,
    `Produce a MINIMAL fix. Output JSON with this exact shape:`,
    `{"changes": [{"file": "<path>", "hunks": [{"startLine": <n>, "endLine": <n>, "replacement": "<new lines>"}]}]}`,
    ``,
    `Rules:`,
    `- Only include files that actually need changes.`,
    `- Use only the file paths listed above.`,
    `- startLine/endLine are 1-indexed, INCLUSIVE line numbers in the file's REAL numbering`,
    `  (shown in the excerpts above — a windowed excerpt still uses the file's true line`,
    `  numbers, not excerpt-relative ones).`,
    `- "replacement" is the new text for that exact line range — it may span more or fewer`,
    `  lines than the original range, or be an empty string to delete the range entirely.`,
    `- To INSERT lines without deleting any, set endLine = startLine - 1 (a zero-length range`,
    `  means "insert replacement immediately before startLine").`,
    `- A file may need more than one hunk; hunks in the same file must not overlap.`,
    `- Output ONLY valid JSON. No prose before or after.`,
  ].join('\n');
}
