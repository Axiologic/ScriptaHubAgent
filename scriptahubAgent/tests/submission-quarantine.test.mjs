import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createSiteServer } from '../server.mjs';
import { processQuarantine, quarantineOverview, decideQuarantine, previewQuarantine } from '../submission-quarantine.mjs';
import { contributionAgreementVersion } from '../site/assets/submission-policy.js';
import { defaultPoints } from '../points-policy.mjs';
import { resolveSubmissionActor } from '../identity.mjs';
import { inspectSubmission, removeScanInput } from '../inputGuard-scan.mjs';

const documentMetrics = [{ index: 0, pages: 4, words: 800, repeated: 0, transitions: 3, linked: 3,
  replacements: 0, form: 0, illustrated: 0, empty: 0 }];
process.env.SCRIPTA_RECORD_KEY = 'test-record-key-0123456789abcdef0123456789';

test('duplicate submissions keep only a receipt that follows the original contribution', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-duplicate-'));
  const user = { id: 'user:reader', email: 'reader@example.test' };
  const server = createSiteServer(dataDir, { dataDir, manageApprovals: true, quarantineSubmissions: true, verifyUser: async () => user });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}/api/submissions`;
  const post = (submissionId, title = 'Identical manuscript') => {
    const body = new FormData();
    body.set('metadata', JSON.stringify({ submissionId, kind: 'manuscript', language: 'en',
      agreementVersion: contributionAgreementVersion, agreementAccepted: true, values: { titles: title } }));
    body.append('documents', new File(['%PDF-1.7\nLocal test'], 'manuscript.pdf'));
    return fetch(base, { method: 'POST', body });
  };
  const originalId = '00000000-0000-4000-8000-000000000001';
  const racingId = '00000000-0000-4000-8000-000000000002';
  assert.equal((await (await post(originalId)).json()).state, 'waiting_for_input_guard');
  assert.equal((await (await post(racingId)).json()).state, 'waiting_for_input_guard');
  const store = server.getDashboardStore();
  const scanIds = [];
  await processQuarantine({ dataDir, store, policy: defaultPoints, queue: 'add-books', inspect: true,
    lock: process.platform === 'linux' ? undefined : async (_file, callback) => callback(),
    scan: async (_directory, record) => { scanIds.push(record.id); return { state: 'passed', documentMetrics, findings: [] }; },
    resolveActor: async () => user });
  assert.deepEqual(scanIds, [originalId]);
  const immediateId = randomUUID();
  const immediate = await (await post(immediateId)).json();
  assert.equal(immediate.state, 'accepted');
  assert.equal(immediate.duplicateOf, originalId);
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM changes').get().total, 1);
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM tasks').get().total, 1);
  assert.deepEqual(await fs.readdir(path.join(dataDir, 'inbox')), [originalId]);
  store.db.prepare("UPDATE tasks SET state='running'").run();
  for (const id of [racingId, immediateId]) {
    const receipt = await (await fetch(base + '/' + id)).json();
    assert.equal(receipt.duplicateOf, originalId);
    assert.equal(receipt.task.state, 'running');
    assert.equal((await (await post(id)).json()).task.state, 'running');
    assert.equal((await post(id, 'A different request')).status, 409);
    const retained = await fs.readdir(path.join(dataDir, 'submission-quarantine', id));
    assert.deepEqual(retained.filter(file => file !== '.scanning').sort(), ['inputGuard.json', 'receipt.json']);
  }
  const overview = await (await fetch(new URL('/api/dashboard', base))).json();
  assert.deepEqual(overview.intake.map(item => item.duplicateNoticeId), [racingId]);
  Object.assign(user, { id: 'user:other', email: 'other@example.test' });
  assert.equal((await fetch(base + '/' + immediateId)).status, 403);
});

test('submission scanning hands off an ID and digest and reads the original attachment through a hard link', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-direct-scan-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const id = randomUUID();
  const directory = path.join(dataDir, 'submission-quarantine', id);
  const shared = path.join(dataDir, 'input-guard-input', id);
  await fs.mkdir(directory, { recursive: true });
  const name = randomUUID() + '.pdf';
  const bytes = Buffer.from('%PDF-1.7\nLocal test');
  await fs.writeFile(path.join(directory, name), bytes);
  const record = { id, metadata: { kind: 'manuscript', values: { titles: 'Local test' } },
    files: [{ name, sha256: createHash('sha256').update(bytes).digest('hex') }] };
  const result = await inspectSubmission(directory, record, async request => {
    const manifest = await fs.readFile(path.join(shared, 'input.json'));
    const digest = createHash('sha256').update(manifest).digest('hex');
    assert.deepEqual(request, { action: 'scan', id, digest });
    const [original, mounted] = await Promise.all([fs.stat(path.join(directory, name)), fs.stat(path.join(shared, '0'))]);
    assert.equal(mounted.ino, original.ino);
    return { state: 'pending', digest };
  });
  assert.equal(result.state, 'pending');
  await removeScanInput(dataDir, id);
  await assert.rejects(fs.stat(shared), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(path.join(directory, name)), bytes);
});

test('inputGuard keeps uploads and text out of tasks, database and downloads until admitted', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-quarantine-'));
  const user = { id: 'user:reader', email: 'reader@example.test' };
  const server = createSiteServer(dataDir, { dataDir, quarantineSubmissions: true, verifyUser: async () => user });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(dataDir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const store = server.getDashboardStore();
  const legacyDocument = new FormData();
  legacyDocument.set('metadata', JSON.stringify({ submissionId: randomUUID(), kind: 'manuscript',
    agreementVersion: contributionAgreementVersion, agreementAccepted: true, values: { titles: 'Old Word format' }, language: 'en' }));
  legacyDocument.append('documents', new File([Buffer.from('d0cf11e0a1b11ae1', 'hex')], 'manuscript.doc'));
  const legacyResponse = await fetch(base + '/api/submissions', { method: 'POST', body: legacyDocument });
  assert.equal(legacyResponse.status, 400);
  assert.match((await legacyResponse.json()).error, /PDF and DOCX/);
  const post = async (title, { submissionId = randomUUID(), state = 'waiting_for_input_guard', ...metadata } = {}) => {
    const body = new FormData();
    body.set('metadata', JSON.stringify({ submissionId, kind: 'manuscript', agreementVersion: contributionAgreementVersion,
      agreementAccepted: true, values: { titles: title }, language: 'en', ...metadata }));
    body.append('documents', new File(['%PDF-1.7\npage'], 'manuscript.pdf'));
    if (title === 'Reject this manuscript') body.append('documents', new File(['%PDF-1.7\nsecond'], 'second.pdf'));
    const response = await fetch(base + '/api/submissions', { method: 'POST', body });
    assert.equal(response.status, 202);
    assert.equal((await response.json()).state, state);
    return submissionId;
  };
  const acceptedId = await post('Admit this manuscript');
  const rejectedId = await post('Reject this manuscript');
  const excerpt = 'Review <em>gratuitous gore</em> in context';
  const reviewId = await post(excerpt);
  const manualRejectId = await post('Decline this manuscript');
  const unreadableId = await post('Could not inspect this manuscript');
  const fragment = 'a <script> fragment'.padEnd(800, 'z');
  const visualId = await post('A manuscript with uncertain illustrations');
  const slowId = await post('A manuscript still being scanned', { submissionId: '00000000-0000-4000-8000-000000000001' });
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM changes').get().total, 0);
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM tasks').get().total, 0);
  assert.equal((await fetch(base + '/api/dashboard/files/' + acceptedId + '/0')).status, 404);
  const lock = process.platform === 'linux' ? undefined
    : async (filename, callback) => { await fs.stat(path.dirname(filename)); return callback(); };
  const scan = async (_directory, record) => ({
    [rejectedId]: { state: 'rejected', findings: [{ state: 'rejected', index: 0, reason: 'macros' }, { state: 'rejected', index: 1, reason: 'password-protected' }] },
    [reviewId]: { state: 'review', documentMetrics, findings: [{ state: 'review', field: 'titles', reason: 'graphic_violence', range: { start: 11, end: 26 } }] },
    [manualRejectId]: { state: 'review', documentMetrics, findings: [{ state: 'review', field: 'titles', reason: 'graphic_violence', range: { start: 0, end: 7 } }] },
    [unreadableId]: { state: 'review', findings: [{ state: 'review', index: 0, reason: 'inspection-incomplete' }] },
    [visualId]: { state: 'review', documentMetrics, findings: [{ state: 'review', index: 0, page: 2, reason: 'visual-review-required', detail: 'uncertain-image-score', category: 'graphic_violence' },
      {state:'review',index:0, page:3, reason:'classification-uncertain', detail:'uncertain-text-score', category:'sexually_explicit',
        score:0.295177, range:{start:5400,end:6200}, excerpt:fragment}] },
    [slowId]: { state: 'pending' },
  })[record.id] ?? { state: 'passed', documentMetrics, findings: [] };
  const args = { dataDir, store, policy: defaultPoints, queue: 'add-books', inspect: true, lock, scan, resolveActor: async id => ({ id }) };
  let after = null;
  const reported = [];
  do {
    const page = await processQuarantine({ ...args, after });
    reported.push(...page.reviewItems);
    after = page.cursor;
  } while (after);
  const visual = reported.find(item => item.submissionId === visualId);
  assert.equal(visual.state, 'review');
  assert.equal(visual.findings[0].page, 2);
  assert.match(visual.findings[1].message, /Classification score 0.295/);
  assert.ok(!JSON.stringify(reported).includes(fragment));
  assert.match(visual.findings[0].message, /inconclusive.*Possible graphic violence/);
  const blocked = reported.find(item => item.submissionId === rejectedId);
  assert.equal(blocked.state, 'rejected');
  assert.deepEqual(blocked.findings.map(item => item.index), [0, 1]);
  assert.doesNotMatch(JSON.stringify(reported), /manuscript[.]pdf|second[.]pdf/);
  assert.ok(!JSON.stringify(reported).includes(excerpt));
  assert.match(blocked.findings[0].message, /macro/);
  assert.match(blocked.findings[1].message, /password/);
  await processQuarantine({ ...args, after: null });
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM changes').get().total, 1);
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM tasks').get().total, 1);
  assert.equal((await fetch(base + '/api/dashboard/files/' + acceptedId + '/0')).status, 200);
  assert.equal((await fetch(base + '/api/dashboard/files/' + rejectedId + '/0')).status, 404);
  const waiting = await quarantineOverview(dataDir, user, store);
  assert.deepEqual(waiting.map(item => item.state).sort(), ['rejected', 'rejected', 'review', 'review', 'review', 'waiting_for_input_guard']);
  const intakeStatus = await processQuarantine(args);
  assert.equal(intakeStatus.deferred, 1);
  assert.equal(intakeStatus.awaitingReview, 3);
  const alerts = id => store.db.prepare("SELECT * FROM activity_outbox WHERE key LIKE ?").all('intake:' + id + ':%');
  assert.deepEqual(alerts(reviewId).map(row => row.user), ['role:admin']);
  assert.equal(alerts(rejectedId).length, 2);
  assert.equal(alerts(slowId).length, 0);
  assert.equal(alerts(acceptedId).length, 0);
  assert.match(alerts(rejectedId).find(row => row.user === user.id).message, /macro.*password/);
  assert.ok(!JSON.stringify(alerts(reviewId)).includes(excerpt));
  assert.equal((await fetch(base + '/api/dashboard/files/' + slowId + '/0')).status, 404);
  const details = async id => (await fetch(base + '/api/submissions/' + id)).json();
  await assert.rejects(() => decideQuarantine({ ...args, user, submissionId: rejectedId, decision: 'approve' }), { status: 403 });
  const admin = { ...user, roles: ['admin'] };
  const finding = { field: 'titles', reason: 'graphic_violence' };
  assert.deepEqual((await details(reviewId)).findings, [finding]);
  assert.deepEqual(waiting.find(item => item.submissionId === reviewId).findings, [finding]);
  assert.equal(waiting.find(item => item.submissionId === slowId).title, 'A manuscript still being scanned');
  assert.equal(waiting.find(item => item.submissionId === rejectedId).title, undefined);
  const adminInbox = await quarantineOverview(dataDir, {id:'user:reviewer', roles:['admin']}, store);
  const binding = id => adminInbox.find(item => item.submissionId === id).reviewId;
  assert.match(binding(reviewId), /^[a-f0-9]{64}$/);
  assert.equal((await details(reviewId)).reviewId, undefined);
  assert.equal(adminInbox.find(item => item.submissionId === rejectedId).findings[1].fileName, 'second.pdf');
  assert.equal(intakeStatus.reviewItems.some(item => item.state === 'rejected'), false);
  assert.deepEqual(adminInbox.filter(item => item.state === 'waiting_for_input_guard'), [{
    submissionId: slowId, createdAt: waiting.find(item => item.submissionId === slowId).createdAt,
    kind: 'manuscript', own: false, state: 'waiting_for_input_guard', task: null, findings: [],
    title: 'A manuscript still being scanned', documentCount: 1,
  }]);
  assert.equal(adminInbox.find(item => item.submissionId === reviewId).title, excerpt);
  const proof = adminInbox.find(item => item.submissionId === visualId).findings[1];
  assert.equal(proof.excerpt, fragment);
  assert.deepEqual(proof.range, { start: 5400, end: 6200 });
  assert.equal(proof.score, 0.295177);
  assert.equal((await details(visualId)).findings[1].excerpt, undefined);
  assert.ok(!JSON.stringify(alerts(visualId)).includes(fragment));

  assert.deepEqual(await quarantineOverview(dataDir, { id: 'user:unrelated' }, store), []);
  const owner = { ...user };
  Object.assign(user, { id: 'user:reviewer', email: 'reviewer@example.test', roles: ['admin'] });
  const dashboard = await fetch(base + '/api/dashboard');
  assert.equal(dashboard.status, 200);
  const review = (await dashboard.json()).intake.find(item => item.submissionId === reviewId);
  assert.deepEqual(review.findings, [{ ...finding, excerpt }]);
  Object.assign(user, owner, { roles: owner.roles });
  const previewArgs = { dataDir, submissionId: visualId, field: null, index: 0, unit: 0, lock,
    prepare: async ({ consumeUnits }) => ({ review: consumeUnits([{ text: 'Sanitized preview', image: Buffer.from('preview fixture') }]) }) };
  assert.equal((await fetch(base + '/api/dashboard/intake-preview?submissionId=' + visualId + '&index=0')).status, 403);
  await assert.rejects(() => previewQuarantine({ ...previewArgs, user }), { status: 403 });
  assert.equal((await previewQuarantine({ ...previewArgs, user: admin })).text, 'Sanitized preview');
  assert.equal((await details(visualId)).state, 'review');
  assert.equal((await fetch(base + '/api/dashboard/files/' + visualId + '/0')).status, 404);
  assert.equal((await decideQuarantine({ ...args, user: admin, submissionId: visualId, reviewId: binding(visualId), decision: 'approve' })).state, 'accepted');
  assert.equal(await previewQuarantine({ ...previewArgs, user: admin }), null);
  const decision = await fs.readFile(path.join(dataDir, 'submission-quarantine', reviewId, 'inputGuard.json'), 'utf8');
  assert.ok(!decision.includes(excerpt));
  for (const submissionId of [rejectedId, unreadableId]) {
    await assert.rejects(() => decideQuarantine({ ...args, user: admin, submissionId, decision: 'approve' }), { status: 409 });
  }
  assert.equal((await decideQuarantine({ ...args, user: admin, submissionId: reviewId, reviewId: binding(reviewId), decision: 'approve' })).state, 'accepted');
  await assert.rejects(() => decideQuarantine({ ...args, user: admin, submissionId: reviewId, reviewId: binding(reviewId), decision: 'approve' }), { status: 409 });
  const manualReviewDir = path.join(dataDir, 'submission-quarantine', manualRejectId);
  const previousDecision = path.join(manualReviewDir, 'watchdog.json');
  await fs.rename(path.join(manualReviewDir, 'inputGuard.json'), previousDecision);
  assert.equal((await details(manualRejectId)).state, 'review');
  assert.equal((await decideQuarantine({ ...args, user: admin, submissionId: manualRejectId, reviewId: binding(manualRejectId), decision: 'reject' })).state, 'rejected');
  assert.ok(alerts(manualRejectId).some(row => row.user === user.id && row.message.includes('administrator declined')));
  for (const [id, decision] of [[visualId, 'approve'], [reviewId, 'approve'], [manualRejectId, 'reject']]) {
    const audit = store.intakeDecision(binding(id));
    assert.equal(audit.reviewer, admin.id);
    assert.equal(audit.decision, decision);
    assert.ok(Number.isFinite(Date.parse(audit.decidedAt)));
  }
  await assert.rejects(fs.stat(previousDecision), { code: 'ENOENT' });
  assert.deepEqual((await details(manualRejectId)).findings, [finding, { reason: 'declined-by-reviewer' }]);
  const rejected = await fs.readFile(path.join(dataDir, 'submission-quarantine', manualRejectId, 'inputGuard.json'), 'utf8');
  assert.ok(!Object.hasOwn(JSON.parse(rejected).findings[0], 'range'));
  for (const id of [rejectedId, manualRejectId, unreadableId]) {
    const directory = path.join(dataDir, 'submission-quarantine', id);
    const remaining = process.platform === 'linux' ? ['.scanning', 'inputGuard.json', 'receipt.json'] : ['inputGuard.json', 'receipt.json'];
    assert.deepEqual((await fs.readdir(directory)).sort(), remaining);
    assert.equal((await details(id)).state, 'rejected');
  }
  await post('Reject this manuscript', { submissionId: rejectedId, state: 'rejected' });
  const rejectedDir = path.join(dataDir, 'submission-quarantine', rejectedId);
  await fs.writeFile(path.join(rejectedDir, 'record.json'), 'Interrupted cleanup');
  await fs.writeFile(path.join(rejectedDir, 'remaining.pdf'), 'Interrupted cleanup');
  await processQuarantine(args);
  await assert.rejects(fs.stat(path.join(rejectedDir, 'record.json')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(rejectedDir, 'remaining.pdf')), { code: 'ENOENT' });
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM tasks').get().total, 3);

  const bookId = store.db.prepare('SELECT book_id FROM changes WHERE id=?').get(acceptedId).book_id;
  const editor = { id: 'user:editor', email: 'editor@example.test', roles: ['admin'] };
  Object.assign(user, editor);
  const edit = { kind: 'edit', bookId, values: { prompt: 'Revise the introduction.' } };
  const adminEditId = await post('Edit another user’s unpublished book', edit);
  const authorize = async (agent, tool, input) => {
    assert.equal(agent, 'userPersistoAgent');
    assert.equal(tool, 'userpersisto_authorize_capability');
    assert.equal(input.userId, 'editor');
    return { allowed: true, roles: ['admin'] };
  };
  const editArgs = { ...args, queue: 'edit-book' };
  await processQuarantine({ ...editArgs, resolveActor: id => resolveSubmissionActor(id, authorize) });
  assert.equal((await details(adminEditId)).state, 'accepted');
  const revokedEditId = await post('Submit before role removal', { ...edit, values: { prompt: 'Revise the conclusion.' } });
  await processQuarantine({ ...editArgs, resolveActor: id => resolveSubmissionActor(id, async () =>
    ({ allowed: false, reason: 'capability_not_granted' })) });
  assert.equal((await details(revokedEditId)).state, 'rejected');
  assert.deepEqual((await details(revokedEditId)).findings, [{ reason: 'book-unavailable' }]);
  assert.deepEqual(alerts(revokedEditId).map(row => row.user).sort(), ['role:admin', editor.id]);

  const lockedId = await post('Another run is checking this manuscript');
  const unavailableId = await post('Scanner cannot inspect this manuscript right now');
  const readyId = await post('This manuscript can proceed');
  let deferred = 0;
  after = null;
  do {
    const result = await processQuarantine({ ...args, after,
      lock: async (file, callback) => path.basename(path.dirname(file)) === lockedId ? null : callback(),
      scan: async (directory, record) => {
        if (record.id === unavailableId) throw Object.assign(Error('Scanner unavailable'), { code: 'ENOENT' });
        return scan(directory, record);
      },
    });
    deferred += result.deferred;
    after = result.cursor;
  } while (after);
  assert.equal(deferred, 3);
  assert.equal((await details(readyId)).state, 'accepted');
  for (const id of [lockedId, unavailableId]) assert.equal((await details(id)).state, 'waiting_for_input_guard');
  assert.equal((await processQuarantine({ ...args, scan: async (directory, record) => record.id === slowId
    ? { state: 'passed', documentMetrics, findings: [] } : scan(directory, record) })).deferred, 0);
  for (const id of [lockedId, unavailableId]) assert.equal((await details(id)).state, 'accepted');
  assert.equal(store.db.prepare('SELECT state FROM changes WHERE id=?').get(slowId).state, 'accepted');
});

test('animation input is inspected by edit-book only, before charging',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'scripta-animation-intake-'));
  const user={id:'user:owner',email:'owner@example.test',roles:['admin'],installationAdministratorId:'user:owner'};
  const server=createSiteServer(dataDir,{dataDir,manageApprovals:true,quarantineSubmissions:true,verifyUser:async()=>user});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await fs.rm(dataDir,{recursive:true,force:true});});
  const store=server.getDashboardStore(), bookId='bk-abc', submissionId=randomUUID();
  store.remember(user,[{id:bookId,title:'A book'}]);
  const body=new FormData();
  body.set('metadata',JSON.stringify({submissionId,bookId,kind:'animation',language:'en',agreementAccepted:true,
    agreementVersion:contributionAgreementVersion,confirmedCost:defaultPoints.animationCost,values:{feedback:'Animate a journey'}}));
  const result=await fetch('http://127.0.0.1:'+server.address().port+'/api/submissions',{method:'POST',body});
  assert.equal(result.status,202,await result.text());
  const scans=[];
  const check=queue=>processQuarantine({dataDir,queue,store,policy:defaultPoints,inspect:true,resolveActor:async()=>user,
    lock:process.platform==='linux'?undefined:async(_file,callback)=>callback(),
    scan:async(_directory,record)=>{scans.push(record.id);return {state:'passed',findings:[]};}});
  await check('add-books');
  assert.deepEqual(scans,[]);
  assert.equal(store.cycles.read(submissionId),undefined);
  await check('edit-book');
  assert.deepEqual(scans,[submissionId]);
  assert.equal(store.cycles.read(submissionId).phase,'funding');
});

test('pending book cards share only display metadata with a different administrator', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-pending-title-'));
  let user = { id: 'user:writer', email: 'writer@example.test' };
  const server = createSiteServer(dataDir, { dataDir, quarantineSubmissions: true, verifyUser: async () => user });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(dataDir, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const submit = async (values, filename) => {
    const body = new FormData();
    const submissionId = randomUUID();
    body.set('metadata', JSON.stringify({ submissionId, kind: filename ? 'manuscript' : 'book-proposal',
      agreementVersion: contributionAgreementVersion, agreementAccepted: true, language: 'en', values,
      confirmedCost: filename ? 0 : defaultPoints.promptBookCost }));
    if (filename) body.append('documents', new File(['%PDF-1.7'], filename));
    const response = await fetch(base + '/api/submissions', { method: 'POST', body });
    assert.equal(response.status, 202);
    return submissionId;
  };
  const manuscript = await submit({}, 'Notes_on_clouds.pdf');
  const proposal = await submit({description: 'Cartea despre nori', bookLanguage: 'ro', prompt: 'Private instructions'});
  const named = await submit({titles:'A <small> title'}, 'private.pdf');
  user = { id: 'user:admin', email: 'admin@example.test', roles: ['admin'] };
  const overview = await (await fetch(base + '/api/dashboard')).json();
  const entry = id => overview.intake.find(item => item.submissionId === id);
  assert.equal(entry(manuscript).title, 'Notes on clouds');
  assert.equal(entry(manuscript).documentCount, 1);
  assert.equal(entry(proposal).title, 'Cartea despre nori');
  assert.equal(entry(proposal).bookLanguage, 'ro');
  assert.equal(entry(named).title, 'A <small> title');
  assert.doesNotMatch(JSON.stringify(overview.intake), /private.pdf|Private instructions|sha256|writer@example/);
  assert.equal(overview.tasks.length, 0);
  const { DashboardStore } = await import('../dashboard-store.mjs');
  const store = new DashboardStore(dataDir);
  try { assert.deepEqual(await quarantineOverview(dataDir, {id:'user:other'}, store), []); }
  finally { store.close(); }
});

test('admission reconciles interrupted inbox links and policy changes', async t => {
  const { DashboardStore } = await import('../dashboard-store.mjs');
  const { sealRecord } = await import('../record-integrity.mjs');
  const { writeQuarantineControl } = await import('../submission-quarantine.mjs');
  const { describeScanPolicy, sealScanResult } = await import('../scan-contract.mjs');
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-admission-recovery-'));
  const store = new DashboardStore(dataDir);
  const previousPin = process.env.INPUT_GUARD_ANALYSIS_ID;
  process.env.INPUT_GUARD_ANALYSIS_ID = 'a'.repeat(64);
  t.after(async () => { store.close(); if (previousPin === undefined) delete process.env.INPUT_GUARD_ANALYSIS_ID; else process.env.INPUT_GUARD_ANALYSIS_ID = previousPin; await fs.rm(dataDir, { recursive: true, force: true }); });
  const owner = { id: 'user:author', email: 'author@example.test' };
  store.remember(owner);
  const fixture = async () => {
    const id = randomUUID(), bytes = Buffer.from('test-only');
    const record = sealRecord({ id, owner: owner.id, createdAt: new Date().toISOString(), state: 'received', task: null,
      metadata: { kind: 'manuscript', values: { description: 'A garden book ' + id } },
      files: [{ name: 'fixture.pdf', originalName: 'fixture.pdf', sha256: createHash('sha256').update(bytes).digest('hex') }] });
    const folder = path.join(dataDir, 'submission-quarantine', id), inbox = path.join(dataDir, 'inbox', id);
    await fs.mkdir(folder, { recursive: true });
    await writeQuarantineControl(folder, record);
    await fs.writeFile(path.join(folder, 'record.json'), JSON.stringify(record));
    await fs.writeFile(path.join(folder, 'fixture.pdf'), bytes);
    return { id, record, folder, inbox };
  };
  const describe = () => describeScanPolicy({ revision: 'technical-editorial-v1', analysisId: process.env.INPUT_GUARD_ANALYSIS_ID });
  let reject = false;
  const scan = (directory, record) => inspectSubmission(directory, record, async input => input.action === 'describe' ? describe() :
    sealScanResult(input.identity, { documentMetrics, state: reject ? 'rejected' : 'passed', findings: reject ? [{ index: 0, state: 'rejected', reason: 'format-mismatch' }] : [], pendingChecks: [] }));
  const args = { dataDir, store, queue: 'add-books', policy: {}, inspect: true, lock: async (_file, callback) => callback(), resolveActor: async () => owner, scan };
  const a = await fixture();
  assert.equal((await processQuarantine({ ...args, describe: async () => ({ ...describe(), analysisId: 'b'.repeat(64) }) })).deferred, 1);
  await assert.rejects(fs.stat(a.inbox), { code: 'ENOENT' });
  // Simulate an interrupted older attempt that left matching links before commit.
  await fs.mkdir(a.inbox, { recursive: true });
  for (const name of ['record.json', 'fixture.pdf']) await fs.link(path.join(a.folder, name), path.join(a.inbox, name));
  process.env.INPUT_GUARD_ANALYSIS_ID = 'c'.repeat(64);
  reject = true;
  await processQuarantine({ ...args, describe });
  assert.equal(JSON.parse(await fs.readFile(path.join(a.folder, 'inputGuard.json'))).state, 'rejected');
  await assert.rejects(fs.stat(a.inbox), { code: 'ENOENT' });
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM changes').get().n, 0);

  // Older versions could purge quarantine entirely, leaving only the signed control
  // and a rejected decision alongside the matching, uncommitted inbox payload.
  await fs.mkdir(a.inbox);
  await fs.writeFile(path.join(a.inbox, 'record.json'), JSON.stringify(a.record));
  await fs.writeFile(path.join(a.inbox, 'fixture.pdf'), 'test-only');
  await processQuarantine({ ...args, describe });
  await assert.rejects(fs.stat(a.inbox), { code: 'ENOENT' });
  await fs.stat(path.join(a.folder, 'receipt.json'));

  const b = await fixture();
  reject = false;
  const exec = store.db.exec.bind(store.db);
  let interrupted = false;
  store.db.exec = sql => {
    if (!interrupted && sql === 'COMMIT' && existsSync(path.join(b.inbox, 'fixture.pdf'))) {
      interrupted = true;
      throw Error('Simulated commit failure');
    }
    return exec(sql);
  };
  try { assert.equal((await processQuarantine({ ...args, describe })).deferred, 1); }
  finally { store.db.exec = exec; }
  assert.ok(interrupted);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM tasks').get().n, 0);
  await assert.rejects(fs.stat(b.inbox), { code: 'ENOENT' });
  await fs.stat(path.join(b.folder, 'fixture.pdf'));

  // Simulate recovery after COMMIT but before quarantine cleanup and a new policy.
  const backup = path.join(dataDir, 'backup');
  await fs.cp(b.folder, backup, { recursive: true });
  assert.equal((await processQuarantine({ ...args, describe })).deferred, 0);
  await fs.rename(backup, b.folder);
  process.env.INPUT_GUARD_ANALYSIS_ID = 'd'.repeat(64);
  reject = true;
  let rescans = 0;
  assert.equal((await processQuarantine({ ...args, describe, scan: async (...input) => {
    rescans++; return scan(...input);
  } })).deferred, 0);
  assert.equal(rescans, 0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM tasks').get().n, 1);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM changes').get().n, 1);
  assert.equal(await fs.readFile(path.join(b.inbox, 'fixture.pdf'), 'utf8'), 'test-only');
  await assert.rejects(fs.stat(b.folder), { code: 'ENOENT' });

  const conflict = await fixture();
  const foreign = sealRecord({ ...conflict.record, owner: 'user:other' });
  await fs.mkdir(conflict.inbox);
  await fs.writeFile(path.join(conflict.inbox, 'record.json'), JSON.stringify(foreign));
  assert.equal((await processQuarantine({ ...args, describe })).deferred, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(conflict.inbox, 'record.json'))), foreign);
  await fs.stat(path.join(conflict.folder, 'fixture.pdf'));
});
