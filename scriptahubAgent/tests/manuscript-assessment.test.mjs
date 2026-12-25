import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSubmission } from '../inputGuard-verdict.mjs';
import { findingMessage } from '../site/assets/intake-review-reason.js';

const record = { metadata: { kind: 'manuscript', values: {} },
  files: [{ name: 'en.pdf' }, { name: 'ro.docx' }, { name: 'cover.jpg', role: 'cover' }] };
const pdf = { index: 0, pages: 2, words: 600, repeated: 0, transitions: 2, linked: 2,
  replacements: 0, form: 0, illustrated: 0, empty: 0 };
const word = { ...pdf, index: 1, pages: 0 };
const passed = { state: 'passed', findings: [], documentMetrics: [pdf, word] };
const assess = changes => assessSubmission({ ...passed, documentMetrics: [pdf, { ...word, ...changes }] }, record);

test('checks every manuscript independently and skips the cover and other submission types', () => {
  assert.deepEqual(assess({}), { state: 'passed', findings: [] });
  for (const kind of ['edit', 'book-proposal', 'animation', 'fork']) {
    assert.equal(assessSubmission({ state: 'passed', findings: [] }, { ...record, metadata: { kind, values: {} } }).state, 'passed');
  }
  for (const [changes, reason] of [[{ repeated: 520 }, 'repetition'], [{ linked: 0 }, 'disconnected'],
    [{ form: 1 }, 'invoice'], [{ replacements: 250 }, 'unreadable'], [{ words: 0, empty: 1, illustrated: 1 }, 'no-text']]) {
    const { state, findings } = assess(changes);
    assert.equal(state, 'review');
    assert.equal(findings[0].index, 1);
    assert.equal(findings[0].reason, 'manuscript-' + reason);
    assert.match(findingMessage(findings[0], 'ro'), /Cuvinte/);
  }
  assert.equal(assess({ words: 0, empty: 1 }).state, 'rejected');
  assert.equal(assessSubmission({ ...passed, documentMetrics: [pdf] }, record).findings[0].reason, 'manuscript-unassessed');
  assert.equal(assessSubmission({ ...passed, documentMetrics: [pdf, pdf] }, record).state, 'operational_hold');
});

test('technical refusal wins and a clean manuscript never clears a safety finding', () => {
  const rejected = { state: 'rejected', reason: 'macros', index: 1 };
  const review = { state: 'review', reason: 'graphic_violence', index: 0 };
  for (const item of [rejected, review]) {
    const result = assessSubmission({ ...passed, state: item.state, findings: [item] }, record);
    assert.equal(result.state, item.state);
    assert.equal(result.findings[0].reason, item.reason);
  }
});


test('semantic evidence requests editorial review without rejecting a valid submission', async () => {
  const { default: reference } = await import('../manuscript-reference.json', { with: { type: 'json' } });
  const result = assess({ semantic: { windows: 5, continuity: 0.75, centroid: reference.other } });
  assert.equal(result.state, 'review');
  assert.ok(result.findings.some(f => f.reason === 'manuscript-semantic-type'));
  assert.ok(result.findings.some(f => f.reason === 'manuscript-semantic-continuity'));
  assert.equal(assess({ semantic: { windows: 5, continuity: 0.9, centroid: reference.book } }).state, 'passed');
  assert.equal(assess({ semantic: { windows: 5, continuity: 0.9, centroid: [1] } }).state, 'operational_hold');
});
