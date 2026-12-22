import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { sealRecord } from '../record-integrity.mjs';
import { DashboardStore } from '../dashboard-store.mjs';
import { inspectSubmission } from '../inputGuard-scan.mjs';
import { createScanIdentity, describeScanPolicy, sealScanResult } from '../scan-contract.mjs';
import { createSiteServer } from '../server.mjs';
import { decideHold, decideQuarantine, processQuarantine, quarantineOverview,
  quarantinedReceipt, writeQuarantineControl } from '../submission-quarantine.mjs';
import { renderInputGuard } from '../site/assets/inputGuard-review.js';
import { dashboardText } from '../site/assets/dashboard-copy.js';

process.env.SCRIPTA_RECORD_KEY = 'test-key-for-quarantine-contract-00000';
const admin = { id: 'user:reviewer', roles: ['admin'] };
const other = { id: 'user:second-reviewer', roles: ['admin'] };
const owner = { id: 'user:author' };
const file = 'manuscript.pdf';
const source = Buffer.from('%PDF-1.7\nOffline synthetic fixture');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const lock = process.platform === 'linux' ? undefined : async (_file, callback) => callback();

// A scanner that keeps an exhausted job until a retry resets it, like the service.
function scanner({ v2 = false } = {}) {
  const guard = { online: true, result: 'unavailable', job: null, retries: [], calls: 0,
    policy: () => describeScanPolicy({ revision: 'technical-editorial-v1', analysisId: process.env.INPUT_GUARD_ANALYSIS_ID }) };
  guard.call = async input => {
    guard.calls++;
    if (!guard.online) throw Error('Input Guard is unreachable');
    if (input.action === 'describe') return guard.policy();
    if (input.action === 'retry') {
      guard.retries.push(input);
      if (guard.answer) return guard.answer;
      if (guard.job && guard.job !== 'unavailable') return { ok: false };
      guard.job = 'pending';
      return { ok: true };
    }
    guard.job ??= guard.result;
    const core = { state: guard.job, findings: [], pendingChecks: [] };
    return v2 ? sealScanResult(input.identity, core) : { ...core, digest: input.digest };
  };
  guard.scan = (directory, record) => inspectSubmission(directory, record, guard.call);
  return guard;
}

async function fixture(t, options) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-hold-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const submitted = [];
  const store = new DashboardStore(dataDir);
  t.after(() => store.close());
  store.validateSubmission = () => {};
  store.submit = record => { submitted.push(record.id); return { submissionId: record.id }; };
  const guard = scanner(options);
  const args = { dataDir, store, policy: {}, queue: 'add-books', inspect: true, lock, scan: guard.scan, resolveActor: async () => owner };
  const id = randomUUID();
  const directory = path.join(dataDir, 'submission-quarantine', id);
  const record = sealRecord({ id, owner: owner.id, createdAt: new Date().toISOString(),
    metadata: { kind: 'manuscript', values: { titles: 'Test manuscript' } },
    files: [{ name: file, originalName: file, sha256: hash(source) }] });
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, file), source);
  await fs.writeFile(path.join(directory, 'record.json'), JSON.stringify(record));
  await writeQuarantineControl(directory, record);
  const run = () => processQuarantine(args);
  await run();
  const input = path.join(dataDir, 'input-guard-input', id);
  const decision = async () => JSON.parse(await fs.readFile(path.join(directory, 'inputGuard.json'), 'utf8'));
  const shown = async (user = admin) => (await quarantineOverview(dataDir, user, store)).find(item => item.submissionId === id);
  const decide = (choice, holdId, overrides) => decideHold({ dataDir, store, user: admin, submissionId: id,
    decision: choice, holdId, call: guard.call, lock, ...overrides }).catch(error => {
    // Every refusal an administrator can see has a Romanian text.
    if ([409, 503].includes(error.status)) assert.notEqual(dashboardText('ro', error.message), error.message, error.message);
    throw error;
  });
  const audit = () => store.db.prepare('SELECT * FROM intake_hold_decisions ORDER BY id').all();
  return { args, dataDir, store, submitted, guard, id, directory, record, run, input, decision, shown, decide, audit };
}

test('a retry resets the exhausted scan, keeps the hold and lets the next run admit the request', async t => {
  const f = await fixture(t);
  const before = await f.decision();
  assert.equal(before.holdReason, 'unavailable');
  const { holdId } = await f.shown();
  assert.match(holdId, /^[a-f0-9]{64}$/);
  await f.run();
  assert.equal((await f.shown()).holdId, holdId);

  assert.equal((await f.decide('retry', holdId)).holdReason, 'unavailable');
  const manifest = await fs.readFile(path.join(f.input, 'input.json'));
  assert.deepEqual(f.guard.retries, [{ action: 'retry', id: f.id, digest: hash(manifest) }]);
  assert.deepEqual(await f.decision(), before);
  assert.equal((await f.shown()).retryRequested, true);
  assert.deepEqual(await fs.readFile(path.join(f.directory, file)), source);

  // The same click again changes nothing and does not reach the scanner.
  const calls = f.guard.calls;
  assert.equal((await f.decide('retry', holdId, { user: other })).holdReason, 'unavailable');
  assert.equal(f.guard.calls, calls);
  const rows = f.audit();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].submission_id, rows[0].hold_id, rows[0].reviewer, rows[0].decision], [f.id, holdId, admin.id, 'retry']);
  assert.ok(Number.isFinite(Date.parse(rows[0].decided_at)) && Number.isFinite(Date.parse(rows[0].accepted_at)));

  await f.run();
  assert.deepEqual(await f.decision(), before);
  assert.deepEqual(f.submitted, []);
  f.guard.job = 'passed';
  await f.run();
  assert.deepEqual(f.submitted, [f.id]);
});

test('a hold that fails again after a retry needs a fresh page and can be decided again', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  await f.decide('retry', holdId);
  f.guard.job = 'unavailable';
  await f.run();
  const next = await f.shown();
  assert.notEqual(next.holdId, holdId);
  assert.equal(next.retryRequested, undefined);
  for (const choice of ['retry', 'reject']) for (const stale of [holdId, undefined, null, 'x']) {
    await assert.rejects(f.decide(choice, stale), { status: 409 });
  }
  assert.equal(f.audit().length, 1);
  await f.decide('retry', next.holdId);
  assert.equal(f.guard.retries.length, 2);
  // Rejection stays possible while a requested check is still running.
  assert.equal((await f.decide('reject', next.holdId)).state, 'rejected');
  await assert.rejects(f.decide('retry', next.holdId), { status: 409 });
});

test('a retry fails without losing the hold when the scanner refuses, is busy or is unreachable', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  const before = await f.decision();
  for (const [answer, status] of [[{ ok: false }, 409], [{ state: 'unavailable' }, 503], [null, 503], [{ ok: 'true' }, 503],
    [{ ok: true, state: 'passed' }, 503]]) {
    f.guard.answer = answer ?? 'Access denied';
    await assert.rejects(f.decide('retry', holdId), { status });
  }
  delete f.guard.answer;
  f.guard.online = false;
  await assert.rejects(f.decide('retry', holdId), { status: 503 });
  assert.deepEqual(await f.decision(), before);
  assert.equal((await f.shown()).holdId, holdId);
  assert.equal((await f.shown()).retryRequested, undefined);
  assert.equal(f.store.holdDecision(f.id, holdId), undefined);
  assert.ok(f.audit().every(row => row.reviewer === admin.id && row.accepted_at === null));
  f.guard.online = true;
  await f.decide('retry', holdId);
  assert.equal((await f.shown()).retryRequested, true);
});

test('losing the process after the scanner accepted a retry leaves the hold decidable', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  const { acceptHoldRetry } = f.store;
  f.store.acceptHoldRetry = () => { throw Error('Process lost'); };
  await assert.rejects(f.decide('retry', holdId), /Process lost/);
  f.store.acceptHoldRetry = acceptHoldRetry;
  assert.equal(f.guard.job, 'pending');
  await assert.rejects(f.decide('retry', holdId), { status: 409 });
  f.guard.job = 'unavailable';
  await f.run();
  await f.decide('retry', (await f.shown()).holdId);
  f.guard.job = 'passed';
  await f.run();
  assert.deepEqual(f.submitted, [f.id]);
});

test('a rejection needs no scanner, notifies the author and removes the payload and scan input', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  await fs.stat(f.input);
  f.guard.online = false;
  const calls = f.guard.calls;
  const receipt = await f.decide('reject', holdId);
  assert.equal(receipt.state, 'rejected');
  assert.deepEqual(receipt.findings, [{ reason: 'declined-by-reviewer' }]);
  assert.equal(f.guard.calls, calls);
  await assert.rejects(fs.stat(f.input), { code: 'ENOENT' });
  for (const name of [file, 'record.json']) await assert.rejects(fs.stat(path.join(f.directory, name)), { code: 'ENOENT' });
  const alerts = () => f.store.db.prepare('SELECT * FROM activity_outbox').all();
  assert.deepEqual(alerts().map(row => row.user).sort(), ['role:admin', owner.id]);
  assert.match(alerts().find(row => row.user === owner.id).message, /administrator declined/);
  // Repeating the decision keeps the first record; any other decision is refused.
  assert.equal((await f.decide('reject', holdId, { user: other })).state, 'rejected');
  assert.equal(alerts().length, 2);
  assert.deepEqual(f.audit().map(row => [row.reviewer, row.decision]), [[admin.id, 'reject']]);
  await assert.rejects(f.decide('retry', holdId), { status: 409 });
  await assert.rejects(f.decide('reject', 'f'.repeat(64)), { status: 409 });
  f.guard.online = true;
  f.guard.job = 'passed';
  await f.run();
  assert.deepEqual(f.submitted, []);
});

test('a recorded rejection is finished before any later scan can admit the request', async t => {
  for (const [name, resume] of [['run', f => f.run()], ['disabled', f => processQuarantine({ ...f.args, inspect: false })],
    ['click', async f => f.decide('reject', f.store.db.prepare('SELECT hold_id FROM intake_hold_decisions').get().hold_id, { user: other })]]) {
    await t.test(name, async t => {
      const f = await fixture(t);
      const { holdId } = await f.shown();
      f.store.recordHoldDecision(f.id, holdId, admin.id, 'reject');
      assert.equal((await f.shown()).holdId, undefined);
      await assert.rejects(f.decide('retry', holdId), { status: 409 });
      f.guard.job = 'passed';
      const calls = f.guard.calls;
      await resume(f);
      assert.equal(f.guard.calls, calls);
      assert.equal((await f.decision()).state, 'rejected');
      await assert.rejects(fs.stat(f.input), { code: 'ENOENT' });
      await f.run();
      assert.deepEqual(f.submitted, []);
      assert.deepEqual(f.audit().map(row => row.reviewer), [admin.id]);
    });
  }
});

test('a rejection interrupted before cleanup is completed and notified once by the next run', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  const { transaction } = f.store;
  f.store.transaction = () => { throw Error('Process lost'); };
  await assert.rejects(f.decide('reject', holdId), /Process lost/);
  f.store.transaction = transaction;
  assert.equal((await f.decision()).notificationPending, true);
  assert.deepEqual(f.audit().map(row => [row.hold_id, row.reviewer, row.decision]), [[holdId, admin.id, 'reject']]);
  await fs.stat(path.join(f.directory, file));
  f.guard.job = 'passed';
  await f.run();
  await f.run();
  assert.equal((await f.decision()).notificationPending, undefined);
  for (const left of [f.input, path.join(f.directory, file), path.join(f.directory, 'record.json')]) await assert.rejects(fs.stat(left), { code: 'ENOENT' });
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM activity_outbox').get().n, 2);
  assert.deepEqual(f.submitted, []);
});

test('the rejection is recorded before the decision file changes', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  const before = await f.decision();
  f.store.recordHoldDecision = () => { throw Error('Process lost'); };
  await assert.rejects(f.decide('reject', holdId), /Process lost/);
  assert.deepEqual(await f.decision(), before);
  await fs.stat(path.join(f.directory, file));
  await fs.stat(f.input);
});

test('an altered or missing attachment blocks a retry but not a rejection', async t => {
  for (const [name, alter] of [['altered', target => fs.writeFile(target, 'changed')], ['missing', target => fs.rm(target)]]) {
    await t.test(name, async t => {
      const f = await fixture(t);
      const { holdId } = await f.shown();
      await alter(path.join(f.directory, file));
      const calls = f.guard.calls;
      await assert.rejects(f.decide('retry', holdId), { status: 409 });
      assert.equal(f.guard.calls, calls);
      assert.equal((await f.decide('reject', holdId)).state, 'rejected');
      await assert.rejects(fs.stat(f.input), { code: 'ENOENT' });
      assert.deepEqual(f.submitted, []);
    });
  }
});

test('a request already committed to the inbox cannot be decided', async t => {
  for (const choice of ['retry', 'reject']) await t.test(choice, async t => {
    const f = await fixture(t);
    const { holdId } = await f.shown();
    const { metadata, files, source: origin } = f.record;
    const inbox = path.join(f.dataDir, 'inbox', f.id);
    await fs.mkdir(inbox, { recursive: true });
    for (const name of ['record.json', file]) await fs.copyFile(path.join(f.directory, name), path.join(inbox, name));
    f.store.db.prepare('INSERT INTO changes(id,author,kind,state,base_revision,payload,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(f.id, owner.id, metadata.kind, 'accepted', 0, JSON.stringify({ metadata, files, source: origin }), f.record.createdAt);
    const calls = f.guard.calls;
    await assert.rejects(f.decide(choice, holdId), { status: 409, message: 'This request has already been admitted.' });
    assert.equal(f.guard.calls, calls);
    assert.deepEqual(f.audit(), []);
    assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM activity_outbox').get().n, 0);
    assert.deepEqual(await fs.readFile(path.join(inbox, file)), source);
  });
});

test('a receipt signed for another owner offers and accepts no decision', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  await fs.rm(path.join(f.directory, 'receipt.json'));
  await writeQuarantineControl(f.directory, { ...f.record, owner: 'user:someone-else' });
  assert.equal((await f.shown()).holdId, undefined);
  for (const choice of ['retry', 'reject']) await assert.rejects(f.decide(choice, holdId), { status: 409 });
  assert.deepEqual(f.audit(), []);
  await fs.stat(path.join(f.directory, file));
});

test('hold decisions require an administrator, a current hold and unchanged content', async t => {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  await assert.rejects(f.decide('reject', holdId, { user: owner }), { status: 403 });
  await assert.rejects(f.decide('approve', holdId), /Invalid hold decision/);
  for (const decision of ['approve', 'reject']) {
    await assert.rejects(decideQuarantine({ ...f.args, user: admin, submissionId: f.id, decision, reviewId: holdId }), { status: 409 });
  }
  await assert.rejects(f.decide('retry', holdId, { lock: async () => null }), { status: 409 });
  const calls = f.guard.calls;
  await fs.writeFile(path.join(f.directory, file), 'changed');
  await assert.rejects(f.decide('retry', holdId), { status: 409 });
  await fs.writeFile(path.join(f.directory, file), source);
  const manifest = path.join(f.input, 'input.json'), stored = await fs.readFile(manifest);
  await fs.writeFile(manifest, '{"fields":{},"files":[]}');
  await assert.rejects(f.decide('retry', holdId), { status: 409 });
  await fs.rm(manifest);
  await assert.rejects(f.decide('retry', holdId), { status: 409 });
  await fs.writeFile(manifest, stored);
  assert.equal(f.guard.calls, calls);
  assert.deepEqual(f.audit(), []);

  const decisionPath = path.join(f.directory, 'inputGuard.json'), hold = await f.decision();
  for (const change of [{ holdReason: 'invalid-result' }, { recordProof: 'b'.repeat(64) }]) {
    await fs.writeFile(decisionPath, JSON.stringify({ ...hold, ...change }));
    assert.equal((await f.shown()).holdId, undefined);
    for (const choice of ['retry', 'reject']) await assert.rejects(f.decide(choice, holdId), { status: 409 });
  }
  // Holds written before this feature have no generation and stay decidable.
  const { generation, ...legacy } = hold;
  await fs.writeFile(decisionPath, JSON.stringify(legacy));
  const old = (await f.shown()).holdId;
  assert.match(old, /^[a-f0-9]{64}$/);
  f.store.db.prepare('INSERT INTO intake_holds VALUES(?)').run(f.id);
  assert.equal(await f.shown(), undefined);
  for (const choice of ['retry', 'reject']) await assert.rejects(f.decide(choice, old), { status: 409 });
  assert.deepEqual(await f.decision(), legacy);
  f.store.db.prepare('DELETE FROM intake_holds').run();
  assert.equal((await f.decide('reject', old)).state, 'rejected');
});

test('authors never receive the decision token', async t => {
  const f = await fixture(t);
  await f.decide('retry', (await f.shown()).holdId);
  for (const value of [await f.shown(owner), await quarantinedReceipt(f.directory, f.record, { store: f.store })]) {
    assert.equal(value.holdReason, 'unavailable');
    assert.ok(!('holdId' in value) && !('retryRequested' in value));
  }
});

async function route(t) {
  const f = await fixture(t);
  const { holdId } = await f.shown();
  const server = createSiteServer(f.dataDir, { dataDir: f.dataDir, quarantineSubmissions: true, verifyUser: async () => f.user });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  f.user = { ...admin, email: 'reviewer@example.test' };
  const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/dashboard/intake-hold`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ submissionId: f.id, ...body }) });
  return { f, holdId, post };
}

test('the dashboard route accepts hold decisions from administrators only', async t => {
  const { f, holdId, post } = await route(t);
  assert.equal((await post({ decision: 'approve', holdId })).status, 400);
  f.user = { ...owner, email: 'author@example.test' };
  assert.equal((await post({ decision: 'reject', holdId })).status, 403);
  assert.equal((await f.shown()).holdId, holdId);
});

test('the dashboard route refuses a stale hold and applies the current one under the submission lock', {
  skip: process.platform !== 'linux' && 'The service lock needs flock from the Linux image',
}, async t => {
  const { f, holdId, post } = await route(t);
  const stale = await post({ decision: 'reject', holdId: 'f'.repeat(64) });
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /This hold changed/);
  assert.equal((await f.shown()).holdId, holdId);
  const response = await post({ decision: 'reject', holdId });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).state, 'rejected');
});

test('a version 2 retry sends the identity of the original scan and never downgrades', async t => {
  process.env.INPUT_GUARD_ANALYSIS_ID = 'a'.repeat(64);
  t.after(() => delete process.env.INPUT_GUARD_ANALYSIS_ID);
  const f = await fixture(t, { v2: true });
  const { holdId } = await f.shown();
  let scanned;
  await inspectSubmission(f.directory, f.record, input => { if (input.action === 'scan') scanned = input; return f.guard.call(input); });
  delete process.env.INPUT_GUARD_ANALYSIS_ID;
  const calls = f.guard.calls;
  await assert.rejects(f.decide('retry', holdId), { status: 503 });
  assert.equal(f.guard.calls, calls);
  // Repeated runs without the pin keep the hold an administrator already sees.
  await f.run();
  assert.equal((await f.shown()).holdId, holdId);
  process.env.INPUT_GUARD_ANALYSIS_ID = 'a'.repeat(64);
  const { policy } = f.guard;
  f.guard.policy = () => describeScanPolicy({ revision: 'technical-editorial-v1', analysisId: 'b'.repeat(64) });
  await assert.rejects(f.decide('retry', holdId), { status: 503 });
  f.guard.policy = policy;
  assert.equal(f.guard.retries.length, 0);
  await f.decide('retry', holdId);
  assert.deepEqual(f.guard.retries, [{ action: 'retry', contractVersion: 2, id: f.id, identity: scanned.identity }]);
  const { fields, files } = JSON.parse(await fs.readFile(path.join(f.input, 'input.json'), 'utf8'));
  assert.deepEqual(scanned.identity, createScanIdentity({ id: f.id, fields, files, policy: policy(), ...scanned.context }));
});

test('administrators see Retry and Reject only on a decidable hold, in both languages', async t => {
  const previous = globalThis.document;
  t.after(() => { if (previous) globalThis.document = previous; else delete globalThis.document; });
  const element = (_tag, text) => ({ text, children: [], append(...items) { this.children.push(...items); } });
  const words = node => [node.text, ...node.children.flatMap(words)].filter(Boolean).join(' ');
  const hold = { submissionId: randomUUID(), state: 'waiting_for_input_guard', holdReason: 'unavailable', findings: [] };
  const holdId = 'a'.repeat(64);
  for (const [lang, retry, reject, explanation, requested] of [
    ['en', 'Retry check', 'Reject request', /could not check.*cannot be approved/, /new check was requested/],
    ['ro', 'Reia verificarea', 'Respinge cererea', /nu a putut verifica.*nu poate fi aprobată/, /cerut o nouă verificare/],
  ]) {
    globalThis.document = { documentElement: { lang } };
    const render = async (item, administrator = true) => {
      const labels = [], calls = [], pending = [];
      const node = renderInputGuard([item], { element, card: element, requestTypes: {}, date: () => '', t: x => x,
        ...(administrator && { confirmDecision: async () => true }),
        mutate: (endpoint, body) => calls.push({ endpoint, body }),
        button: (label, callback) => { labels.push(label); pending.push(callback); return element('button', label); } });
      for (const click of pending) await click();
      return { labels, calls, text: words(node) };
    };
    const shown = await render({ ...hold, holdId });
    assert.deepEqual(shown.labels, [retry, reject]);
    assert.deepEqual(shown.calls, ['retry', 'reject'].map(decision => ({ endpoint: '/intake-hold', body: { submissionId: hold.submissionId, holdId, decision } })));
    assert.match(shown.text, explanation);
    const waiting = await render({ ...hold, holdId, retryRequested: true });
    assert.deepEqual(waiting.labels, [reject]);
    assert.match(waiting.text, requested);
    assert.deepEqual((await render({ ...hold, holdReason: 'invalid-result' })).labels, []);
    const author = await render(hold, false);
    assert.deepEqual(author.labels, []);
    assert.doesNotMatch(author.text, explanation);
  }
});
