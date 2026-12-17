import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseSkillMetadata } from '../lib/defense-meta.mjs';
import { oneLine } from '../lib/emit.mjs';
import { parseFrontmatter } from '../lib/skill-rot/frontmatter.mjs';

describe('@adlc/lesson-foundry mutation kills', () => {
  it('unquotes double-quoted YAML scalar values cleanly', () => {
    const meta = parseSkillMetadata('---\ncluster-id: "CL-42"\ncluster: "slug-x"\n---\nbody\n');
    assert.equal(meta.id, 'CL-42');
    assert.equal(meta.slug, 'slug-x');
  });

  it('re-exports oneLine from emit', () => {
    assert.equal(oneLine('hello\n  world'), 'hello   world');
  });

  it('parseFrontmatter skips blank lines without leaking them into keys', () => {
    const parsed = parseFrontmatter('---\nname: test-skill\n\n  nested: ignored\n---\n# Body\n');
    assert.deepEqual(parsed.frontmatter, { name: 'test-skill' });
  });
});
