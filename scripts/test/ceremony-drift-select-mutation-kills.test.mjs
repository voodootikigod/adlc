import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { selectTrackingIssue } from '../lib/ceremony-drift-select.mjs';

describe('ceremony-drift-select mutation kills', () => {
  it('treats app/<name> and <name>[bot] logins as valid bot aliases without is_bot', () => {
    const appIssue = selectTrackingIssue(
      [{ number: 1, author: { login: 'app/bot-a', is_bot: false } }],
      { authors: ['bot-a'], requireMarker: false },
    );
    assert.equal(appIssue?.number, 1);

    const botIssue = selectTrackingIssue(
      [{ number: 2, author: { login: 'bot-a[bot]', is_bot: false } }],
      { authors: ['bot-a'], requireMarker: false },
    );
    assert.equal(botIssue?.number, 2);
  });
});
