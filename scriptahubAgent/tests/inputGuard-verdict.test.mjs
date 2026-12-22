import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sealRecord } from '../record-integrity.mjs';
import { DashboardStore } from '../dashboard-store.mjs';
import { pendingStatus, renderInputGuard } from '../site/assets/inputGuard-review.js';
import { inspectSubmission } from '../inputGuard-scan.mjs';
import { assessSubmission, createReview } from '../inputGuard-verdict.mjs';
import { findingMessage } from '../site/assets/intake-review-reason.js';
import { decideQuarantine, previewQuarantine, processQuarantine, quarantineOverview,
  quarantinedReceipt, writeQuarantineControl } from '../submission-quarantine.mjs';

process.env.SCRIPTA_RECORD_KEY = 'test-key-for-quarantine-contract-00000';
const admin = { id: 'user:reviewer', roles: ['admin'] };
const owner = { id: 'user:author' };
const file = 'manuscript.pdf';
const source = Buffer.from('%PDF-1.7\nOffline synthetic fixture');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const pass = { state: 'passed', findings: [], pendingChecks: [] };
const refusal = { state: 'rejected', reason: 'malware', index: 0 };
const editorial = { state: 'review', field: 'titles', reason: 'graphic_violence', range: { start: 0, end: 4 } };
const unknown = { state: 'review', field: 'titles', reason: 'prompt_injection' };

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-verdict-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const submitted = [];
  const store = new DashboardStore(dataDir);
  t.after(() => store.close());
  store.validateSubmission = () => {};
  store.submit = record => { submitted.push(record.id); return { submissionId: record.id }; };
  const args = { dataDir, store, policy: {}, queue: 'add-books', inspect: true, resolveActor: async () => owner,
    lock: process.platform === 'linux' ? undefined : async (_file, callback) => callback() };
  const records = [];
  async function add() {
    const id = randomUUID();
    const directory = path.join(dataDir, 'submission-quarantine', id);
    const record = sealRecord({ id, owner: owner.id, createdAt: new Date().toISOString(),
      metadata: { kind: 'manuscript', values: { titles: 'Test manuscript' } },
      files: [{ name: file, originalName: file, sha256: hash(source) }] });
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(path.join(directory, file), source);
    await fs.writeFile(path.join(directory, 'record.json'), JSON.stringify(record));
    await writeQuarantineControl(directory, record);
    const entry = { id, directory, record, receipt: () => quarantinedReceipt(directory, record),
      decision: async () => JSON.parse(await fs.readFile(path.join(directory, 'inputGuard.json'), 'utf8')) };
    records.push(entry);
    return entry;
  }
  return { args, records, submitted, add };
}

test('historical decisions remain readable and malformed newer decisions stay held', async t => {
  const { args, add, submitted } = await fixture(t);
  const item = await add();
  const review = createReview(item.record, [editorial], 'a'.repeat(64));
  const old = path.join(item.directory, 'securityFirewall.json');
  await fs.writeFile(old, JSON.stringify(review));
  assert.equal((await quarantinedReceipt(item.directory, item.record, {store:args.store,reviewer:true})).reviewId, review.reviewId);
  await fs.rename(old, path.join(item.directory, 'watchdog.json'));
  assert.equal((await quarantinedReceipt(item.directory, item.record, {store:args.store,reviewer:true})).reviewId, review.reviewId);
  await fs.writeFile(path.join(item.directory, 'inputGuard.json'), 'null');
  const outcome = await processQuarantine({...args, scan: async () => pass});
  assert.equal(outcome.deferred, 1);
  assert.deepEqual(submitted, []);
  assert.deepEqual(await fs.readFile(path.join(item.directory, file)), source);
});

test('invalid results retain the signed record and payload while the cursor advances past held items', async t => {
  const { args, add, records, submitted } = await fixture(t);
  const responses = new Map();
  for (const result of [
    { state: 'review', findings: [unknown] },
    { state: 'rejected', findings: [refusal, unknown] },
    { ...pass, pendingChecks: ['unknown'] }, { ...pass, pendingChecks: null },
    { ...pass, contractVersion: 2 }, { ...pass, findings: [editorial] },
    { state: 'rejected', findings: [] }, { state: 'review', findings: [] },
    { state: 'review', findings: [refusal] }, { state: 'rejected', findings: [editorial] },
    { state: 'rejected', findings: [{ ...refusal, index: 42 }] },
    { state: 'rejected', findings: [{ ...refusal, reason: 'active-office' }] },
    { state: 'review', findings: [{ ...editorial, field: 'absent' }] },
    { state: 'review', findings: [{ ...editorial, index: 0 }] },
    { state: 'review', findings: [{ ...editorial, range: { start: 4, end: 100 } }] },
    { state: 'unavailable' }, null,
  ]) responses.set((await add()).id, result);
  const ready = await add();
  const scan = async (_dir, {id}) => id === ready.id ? { ...pass, observations: [unknown] } : responses.get(id);
  let after = null;
  let deferred = 0;
  do {
    const page = await processQuarantine({ ...args, after, scan });
    if (page.cursor) assert.ok(!after || page.cursor > after);
    deferred += page.deferred;
    after = page.cursor;
  } while (after);
  assert.deepEqual(submitted, [ready.id]);
  assert.equal(deferred, responses.size);
  for (const item of records.slice(0, -1)) {
    assert.equal((await item.decision()).state, 'operational_hold');
    assert.ok((await item.receipt()).holdReason);
    assert.deepEqual(await fs.readFile(path.join(item.directory, file)), source);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(item.directory, 'record.json'))), item.record);
    assert.deepEqual((await item.receipt()).findings, []);
  }
  const held = records[0];
  for (const decision of ['approve', 'reject']) {
    await assert.rejects(decideQuarantine({ ...args, user: admin, submissionId: held.id, decision }), { status: 409 });
  }
  assert.equal(await previewQuarantine({ ...args, user: admin, submissionId: held.id, field: 'titles' }), null);
  const inbox = await quarantineOverview(args.dataDir, admin, args.store);
  assert.ok(inbox.length === responses.size && inbox.every(i => i.holdReason && !i.title && !i.reviewId));
  assert.deepEqual(await quarantineOverview(args.dataDir, {id: 'user:other'}, args.store), []);
  await processQuarantine({ ...args, inspect: false, scan: () => assert.fail() });
  assert.deepEqual(submitted, [ready.id]);
  await processQuarantine({ ...args, scan: async () => pass });
  assert.equal(new Set(submitted).size, records.length);
  assert.equal(submitted.length, records.length);
});

test('unfamiliar review details and reasons stay readable and never release or remove a submission', async t => {
  const { args, add, submitted } = await fixture(t);
  const listing = { state: 'review', index: 0, reason: 'inspection-incomplete', detail: 'a-detail-this-version-does-not-know' };
  const item = await add();
  // A file that could not be read in full is refused with its reason; the unfamiliar detail is dropped.
  const assessed = assessSubmission({ state: 'review', findings: [listing] }, item.record);
  assert.deepEqual(assessed, { state: 'rejected', findings: [{ reason: 'inspection-incomplete', state: 'review', index: 0 }] });
  await processQuarantine({ ...args, scan: async () => ({ state: 'review', findings: [listing] }) });
  const [refused] = await quarantineOverview(args.dataDir, admin, args.store);
  assert.equal(findingMessage(refused.findings[0]), 'The attachment could not be fully inspected.');
  assert.equal(findingMessage(refused.findings[0], 'ro'), 'Atașamentul nu a putut fi inspectat complet.');
  const author = args.store.db.prepare('SELECT message FROM activity_outbox WHERE user=?').get(owner.id);
  assert.equal(author.message, 'The attachment could not be fully inspected.');

  // The scanner reports a PDF listing over its limit with this detail.
  const large = await add();
  await processQuarantine({ ...args, scan: async () => ({ state: 'review', findings: [{ ...listing, detail: 'pdf-structure-limit' }] }) });
  const [finding] = (await large.receipt()).findings;
  assert.equal(findingMessage(finding), 'The PDF structure is too large to be inspected in full.');
  assert.equal(findingMessage(finding, 'ro'), 'Structura PDF-ului este prea mare pentru a fi verificată integral.');

  const visual = { ...listing, reason: 'visual-review-required' }, reviewed = await add();
  await processQuarantine({ ...args, scan: async () => ({ state: 'review', findings: [visual] }) });
  assert.equal((await reviewed.receipt()).state, 'review');
  assert.equal(findingMessage((await reviewed.receipt()).findings[0]), 'The attachment needs visual review.');

  const held = await add();
  await processQuarantine({ ...args, scan: async () => ({ state: 'review', findings: [{ ...listing, reason: 'listing-limit' }] }) });
  assert.equal((await held.receipt()).holdReason, 'invalid-result');
  assert.deepEqual(await fs.readFile(path.join(held.directory, file)), source);
  for (const reason of ['listing-limit', 'constructor', '__proto__']) {
    assert.equal(findingMessage({ reason, detail: reason }), 'The exact reason was not recorded.');
    assert.equal(findingMessage({ reason, detail: reason }, 'ro'), 'Motivul exact nu a fost înregistrat.');
  }
  assert.deepEqual(submitted, []);
});

test('only a verified technical refusal permits cleanup, observations never affect a decision', async t => {
  const { args, add, submitted } = await fixture(t);
  const bad = await add(), ok = await add(), review = await add();
  const observations = [{ reason: 'unexpected', excerpt: 'private-marker' }];
  const scan = (directory, record) => inspectSubmission(directory, record, async ({ digest }) => {
    if (record.id === bad.id) return { state: 'rejected', findings: [refusal, editorial], digest, observations };
    if (record.id === review.id) return { state: 'review', findings: [editorial], digest, observations };
    return { ...pass, digest, observations };
  });
  await processQuarantine({ ...args, scan });
  assert.deepEqual(submitted, [ok.id]);
  assert.equal((await bad.receipt()).state, 'rejected');
  await assert.rejects(fs.stat(path.join(bad.directory, file)), {code: 'ENOENT'});
  assert.equal((await review.receipt()).state, 'review');
  for (const item of [review, bad]) assert.ok(!JSON.stringify(await item.decision()).includes('private-marker'));
});

test('bad wire identity and unavailability hold a submission without exposing scanner diagnostics', async t => {
  const { args, add, submitted } = await fixture(t);
  for (const reply of [{ ...pass, digest: 'bad' }, { ...pass, id: randomUUID() }, { state: 'unavailable' }]) {
    const item = await add();
    const scan = (directory, record) => inspectSubmission(directory, record, async ({ digest }) => ({ digest, ...reply }));
    await processQuarantine({ ...args, scan });
    assert.equal((await item.decision()).state, 'operational_hold');
    assert.deepEqual(submitted, []);
  }
});

test('a stale, changed or absent review binding cannot approve or reject an upload', async t => {
  const { args, add, submitted } = await fixture(t);
  const item = await add();
  const request = { ...args, user: admin, submissionId: item.id };
  const scan = async () => ({ state: 'review', findings: [editorial] });
  await processQuarantine({ ...args, scan });
  const initial = await item.decision();
  assert.equal((await item.receipt()).reviewId, undefined);
  const decisionFile = path.join(item.directory, 'inputGuard.json');
  // A legacy review must be reassessed before a form can act on it.
  await fs.writeFile(decisionFile, JSON.stringify({ ...initial, reviewId: undefined, generation: undefined }));
  await processQuarantine({ ...args, scan });
  const current = await item.decision();
  assert.notEqual(current.reviewId, initial.reviewId);
  for (const decision of ['approve', 'reject']) {
    for (const reviewId of [undefined, initial.reviewId]) {
      await assert.rejects(decideQuarantine({ ...request, decision, reviewId }), { status: 409 });
    }
    await fs.writeFile(path.join(item.directory, file), 'changed');
    await assert.rejects(decideQuarantine({ ...request, decision, reviewId: current.reviewId }), { status: 409 });
    await fs.writeFile(path.join(item.directory, file), source);
    assert.deepEqual(await item.decision(), current);
  }
  assert.deepEqual(submitted, []);
  assert.equal(args.store.db.prepare('SELECT count(*) AS n FROM intake_reviews').get().n, 0);
  await decideQuarantine({ ...request, reviewId: current.reviewId, decision: 'approve' });
  assert.deepEqual(submitted, [item.id]);
  await assert.rejects(decideQuarantine({ ...request, reviewId: current.reviewId, decision: 'reject' }), { status: 409 });
});

test('a recorded decision survives loss of the worker before cleanup and cannot be reversed', async t => {
  const { args, add, submitted } = await fixture(t);
  const approved = await add(), rejected = await add();
  await processQuarantine({ ...args, scan: async () => ({ state: 'review', findings: [editorial] }) });
  const approveId = (await approved.decision()).reviewId, rejectId = (await rejected.decision()).reviewId;
  args.store.recordIntakeDecision(approved.id, approveId, admin.id, 'approve');
  args.store.recordIntakeDecision(rejected.id, rejectId, admin.id, 'reject');
  await assert.rejects(decideQuarantine({ ...args, user: admin, submissionId: rejected.id,
    decision: 'approve', reviewId: rejectId }), { status: 409 });
  assert.equal(await previewQuarantine({ ...args, user: admin, submissionId: approved.id, field: 'titles' }), null);
  for (let retry = 0; retry < 2; retry++) await processQuarantine({ ...args, scan: () => assert.fail() });
  assert.deepEqual(submitted, [approved.id]);
  assert.equal((await rejected.receipt()).state, 'rejected');
  await assert.rejects(fs.stat(path.join(rejected.directory, file)), { code: 'ENOENT' });
  for (const [reviewId, action] of [[approveId, 'approve'], [rejectId, 'reject']]) {
    const entry = args.store.intakeDecision(reviewId);
    assert.equal(entry.reviewer, admin.id);
    assert.equal(entry.decision, action);
    assert.ok(Number.isFinite(Date.parse(entry.decidedAt)));
  }
  assert.equal(args.store.db.prepare('SELECT count(*) AS n FROM intake_reviews').get().n, 2);
});

test('retries recheck a stored approval and never treat an old decision as current', async t => {
  const { args, add, submitted } = await fixture(t);
  const item = await add();
  await processQuarantine({ ...args, scan: async () => pass, resolveActor: async () => { throw Error('Temporary outage'); } });
  const approval = await item.decision();
  assert.equal(approval.state, 'approved');
  assert.ok(approval.approvalId);
  await fs.writeFile(path.join(item.directory, 'inputGuard.json'), JSON.stringify({ ...approval, approvalId: 'stale' }));
  let scanned = 0;
  await processQuarantine({ ...args, scan: async () => { scanned++; return {state: 'review', findings: [editorial]}; } });
  assert.equal(scanned, 1);
  assert.equal((await item.receipt()).state, 'review');
  assert.deepEqual(submitted, []);
});

test('review UI distinguishes held items in both languages and sends the current binding for either decision', async t => {
  const previous = globalThis.document;
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  const element = (_tag, text) => ({ text, children: [], append(...items) { this.children.push(...items); } });
  const hold = { state: 'waiting_for_input_guard', holdReason: 'unavailable', findings: [] };
  const actions = [], calls = [];
  const view = { element, card: element, requestTypes: {}, date: () => '', t: x => x, confirmDecision: async () => true,
    mutate: (path, body) => calls.push({path, body}), button: (_label, callback) => actions.push(callback) };
  for (const [lang, message] of [['en', 'Security check on hold'], ['ro', 'Verificarea de securitate este suspendată']]) {
    globalThis.document = { documentElement: { lang } };
    assert.equal(pendingStatus(hold), message);
    renderInputGuard([hold], view);
    assert.equal(actions.length, 0);
  }
  const identity = { submissionId: randomUUID(), reviewId: 'test-review' };
  renderInputGuard([{ ...identity, state: 'review', findings: [] }], view);
  for (const action of actions) await action();
  assert.deepEqual(calls, ['reject', 'approve'].map(decision => ({path: '/intake-review', body: { ...identity, decision }})));
});
