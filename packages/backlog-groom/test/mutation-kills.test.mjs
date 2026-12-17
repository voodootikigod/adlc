import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPromptOnlyOutput, renderPromptOnlyText } from '../lib/prompt-only.mjs';

describe('@adlc/backlog-groom mutation kills', () => {
  it('renders single-element autonomyFloor entries rather than falling back to none', () => {
    const out = buildPromptOnlyOutput({ profile: { autonomyFloor: ['packages/core/**'] } });
    const text = renderPromptOnlyText(out);
    assert.match(text, /packages\/core\/\*\*/);
    assert.doesNotMatch(text, /\(none — proposal-only\)/);
  });
});
