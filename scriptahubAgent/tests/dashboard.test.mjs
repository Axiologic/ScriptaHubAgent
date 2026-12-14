import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { DashboardStore } from '../dashboard-store.mjs';
import { createSiteServer } from '../server.mjs';
import { defaultPoints } from '../points-policy.mjs';
import { loadSourceConfig } from '../settings.mjs';
import { advanceCycles } from '../cycle-worker.mjs';

process.env.SCRIPTA_RECORD_KEY = 'test-dashboard-key-0123456789abcdef0123456789';
const user = name => ({ id: `user:${name}`, email: `${name}@example.test`, displayName: name,
  emailVerified: true, installationAdministratorId: 'user:system' });
const record = (owner, bookId, kind = 'edit') => ({ id: crypto.randomUUID(), owner: owner.id, createdAt: new Date().toISOString(),
  metadata: { kind, ...(bookId ? { bookId } : {}), values: { title: 'A real book', instructions: 'Improve the examples' } }, files: [] });

test('collaborator invitations are private, retry email, and activate only for the verified mailbox', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-invites-'));
  const mount = '/base-agent-additional-server/scriptahubAgent/3002';
  const routed = { 'x-forwarded-host': 'books.example.test', 'x-forwarded-proto': 'https', 'x-forwarded-prefix': mount };
  const publicSiteUrl = `https://books.example.test${mount}/`;
  const server = createSiteServer(directory, { dataDir: directory,
    verifyUser: async req => {
      const actor = req.headers['x-test-user'];
      if (!actor) return null;
      const account = user(actor);
      return { ...account, email: req.headers['x-test-email'] || account.email,
        emailVerified: req.headers['x-test-verified'] === 'true',
        roles: actor === 'admin' ? ['admin'] : [] };
    } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${server.address().port}`;
  const request = (actor, endpoint, { body, method = body ? 'POST' : 'GET', email, verified = true, forwarding = routed } = {}) => fetch(root + endpoint, {
    method, headers: { ...forwarding, 'x-test-user': actor, 'x-test-verified': String(verified), ...(email && { 'x-test-email': email }),
      ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }),
  });
  const overview = async actor => (await request(actor, '/api/dashboard')).json();
  const store = server.getDashboardStore();
  const owner = user('alice');
  const { bookId } = store.submit(record(owner, undefined, 'book-proposal'));
  const access = (actor, email, options = {}, forwarding) => request(actor, '/api/dashboard/access',
    { body: { bookId, email, ...options }, forwarding });
  for (const forwarding of [{}, { ...routed, 'x-forwarded-host': 'books.example.test@wrong.example.test' },
    { ...routed, 'x-forwarded-proto': 'http' }]) {
    assert.equal((await access('alice', 'invitee@example.test', { publicSiteUrl }, forwarding)).status, 503);
  }
  assert.deepEqual(store.overview(owner).collaboratorInvitations, []);
  for (const [forwarding, expected] of [
    [{ ...routed, 'x-forwarded-host': 'localhost:8080', 'x-forwarded-proto': 'http' }, `http://localhost:8080${mount}/`],
    [{ ...routed, 'x-forwarded-prefix': '' }, 'https://books.example.test/'],
  ]) {
    const email = 'invitation-test@example.test';
    const response = await access('alice', email, {}, forwarding);
    assert.deepEqual(await response.json(), { ok: true, state: 'invited' });
    assert.ok(store.db.prepare('SELECT message FROM cycle_notifications WHERE recipient=?').get(email).message.endsWith(expected));
    await access('alice', email, { remove: true, invitationOnly: true });
  }
  assert.equal((await access('stranger', 'invitee@example.test')).status, 403);
  assert.equal((await access('alice', 'one@example.test,two@example.test')).status, 400);
  const [first, repeated] = await Promise.all([access('alice', ' Invitee@Example.Test '), access('alice', 'invitee@example.test')]);
  for (const response of [first, repeated, await access('admin', 'invitee@example.test')]) {
    assert.deepEqual(await response.json(), { ok: true, state: 'invited' });
  }
  assert.deepEqual((await overview('alice')).collaboratorInvitations.map(item => item.email), ['invitee@example.test']);
  assert.equal((await overview('admin')).collaboratorInvitations.length, 1);
  assert.deepEqual((await overview('stranger')).collaboratorInvitations, []);
  const bookContext = '/api/dashboard/book-context?bookId=' + bookId;
  assert.equal((await request('different', bookContext, { email: 'invitee+other@example.test' })).status, 404);
  assert.equal((await request('unverified', bookContext, { email: 'invitee@example.test', verified: false })).status, 404);
  assert.deepEqual(await (await access('alice', 'invitee@example.test')).json(), { ok: true, state: 'invited' });

  const sent = [], failures = [];
  const send = async notice => {
    sent.push(notice);
    if (sent.length === 1) throw Error('mock delivery failure');
    return { providerMessageId: 'message-1' };
  };
  let time = Date.now();
  const worker = { send, report: message => failures.push(message), clock: () => time };
  await advanceCycles(store, worker);
  await advanceCycles(store, worker);
  assert.equal(sent.length, 1, 'a failed delivery waits until its scheduled retry');
  time += 60_000;
  await advanceCycles(store, worker);
  assert.equal(failures.length, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].id, sent[1].id);
  assert.equal(sent[0].recipient, 'invitee@example.test');
  assert.match(sent[0].subject, /A real book/);
  assert.match(sent[0].message, /alice te invită/);
  assert.ok(sent[0].message.includes(publicSiteUrl));

  assert.equal((await request('invitee', '/api/session', { method: 'HEAD', email: 'INVITEE@example.test' })).status, 204);
  assert.equal(store.canRead(store.book(bookId), user('invitee')), true);
  assert.equal((await overview('invitee')).books[0].id, bookId);
  assert.deepEqual((await overview('alice')).collaboratorInvitations, []);
  assert.equal((await overview('alice')).collaborators[0].id, 'user:invitee');
  assert.equal((await request('invitee', bookContext)).status, 200);
  await access('alice', 'invitee@example.test', { remove: true, invitationOnly: true });
  assert.equal((await request('invitee', bookContext)).status, 200, 'a stale invitation dialog cannot revoke active access');
  assert.equal(store.overview(owner).events.filter(event => event.action === 'access.granted').length, 1);
  await access('alice', 'invitee@example.test', { remove: true });
  assert.equal((await request('invitee', bookContext)).status, 404);

  assert.equal((await access('alice', 'revoked@example.test')).status, 200);
  await request('revoked', '/api/session', { verified: false });
  assert.equal((await access('alice', 'revoked@example.test', { remove: true, invitationOnly: true })).status, 200);
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM cycle_notifications WHERE sent_at IS NULL').get().count, 0);
  assert.equal((await request('revoked', bookContext)).status, 404);
  assert.deepEqual(await (await access('alice', 'revoked@example.test')).json(), { ok: true, state: 'active' },
    'a now verified registered user is added directly when invited again');

  const pendingVerification = { ...user('pending-verification'), emailVerified: undefined };
  store.remember(pendingVerification);
  assert.deepEqual(await (await access('alice', pendingVerification.email)).json(), { ok: true, state: 'invited' });
  assert.equal((await request('pending-verification', bookContext, { verified: false })).status, 404);
  assert.equal((await request('pending-verification', '/api/session', { method: 'HEAD' })).status, 204);
  assert.equal(store.canRead(store.book(bookId), pendingVerification), true);
  await access('alice', pendingVerification.email, { remove: true });
  assert.equal(store.canRead(store.book(bookId), pendingVerification), false);
  await advanceCycles(store, worker);
  assert.equal(sent.length, 2, 'activation removes the queued invitation email');
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM cycle_notifications WHERE sent_at IS NOT NULL').get().count, 1);
});

test('only dashboard administrators can read and save the persistent catalogue settings', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'scripta-dashboard-sources-'));
  const dataDir = path.join(root,'data'), configPath = path.join(root,'sources.json');
  const defaults = {schemaVersion:1,repositories:['https://example.test/collection.json']};
  await fs.writeFile(configPath,JSON.stringify(defaults));
  let syncs = 0;
  const server = createSiteServer(root,{dataDir,configPath,refreshCatalogue:async () => ({changed:++syncs === 1}),verifyUser:async req => {
    const name = req.headers['x-test-user'];
    return name && {...user(name),roles:[name === 'system' ? 'admin' : 'member']};
  }});
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/dashboard/settings/sources`;
  const request = (name, body, suffix = '') => fetch(url + suffix,{
    headers:{...(name && {'x-test-user':name}),'content-type':'application/json'},
    ...(body && {method:'POST',body:JSON.stringify(body)}),
  });
  const settings = {repositories:[]};
  assert.equal((await request()).status,401);
  assert.equal((await request('member')).status,403);
  assert.equal((await request('member',settings)).status,403);
  assert.deepEqual(await loadSourceConfig({dataDir,configPath}),defaults);
  const initial = await request('system');
  assert.match(initial.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await initial.json(),{settings:{repositories:defaults.repositories}});
  const saved = await request('system',settings);
  assert.equal(saved.status,200);
  assert.deepEqual((await saved.json()).settings,{schemaVersion:1,...settings});
  assert.equal((await request('system',{...settings,repositories:['https://example.test/books.git']})).status,400);
  assert.deepEqual((await (await request('system')).json()).settings,settings);
  assert.deepEqual(await loadSourceConfig({dataDir,configPath}),{schemaVersion:1,...settings});
  assert.equal((await request(undefined,{},'/sync')).status,401);
  assert.equal((await request('member',{},'/sync')).status,403);
  assert.equal((await request('system',undefined,'/sync')).status,405);
  assert.equal(syncs,1);
  syncs = 0;
  assert.deepEqual(await (await request('system',{},'/sync')).json(),{changed:true});
  assert.deepEqual(await (await request('system',{},'/sync')).json(),{changed:false});
});

test('change authors and history resolve current account names without displaying internal IDs', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-dashboard-names-'));
  const store = new DashboardStore(directory);
  t.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const alice = { ...user('alice'), displayName: 'Alice Writer' };
  const bob = { ...user('bob'), displayName: '' };
  store.remember(alice); store.remember(bob);
  const creation = store.submit(record(alice, undefined, 'book-proposal'));
  store.access(alice, creation.bookId, bob.email);
  const proposal = record(bob, creation.bookId); store.submit(proposal);
  let overview = store.overview(alice);
  assert.equal(overview.changes.find(change => change.id === creation.submissionId).author_name, 'Alice Writer');
  assert.equal(overview.changes.find(change => change.id === proposal.id).author_name, bob.email);
  assert.equal(overview.events.find(event => event.actor === alice.id).actor_name, 'Alice Writer');
  assert.equal(overview.events.find(event => event.actor === bob.id).actor_name, bob.email);
  store.remember({ ...bob, displayName: 'Bob Editor' });
  overview = store.overview(alice);
  assert.equal(overview.changes.find(change => change.id === proposal.id).author_name, 'Bob Editor');
  assert.equal(overview.events.find(event => event.actor === bob.id).actor_name, 'Bob Editor');
  assert.equal(overview.changes.find(change => change.id === proposal.id).author, bob.id, 'permissions still use the stable ID');
  store.remember({ ...bob, displayName: '   ' });
  assert.equal(store.overview(alice).events.find(event => event.actor === bob.id).actor_name, bob.email);
});

test('import ownership, transactional approval, conflicts, access, cancellation and restart', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-dashboard-'));
  let store = new DashboardStore(directory);
  t.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const alice = user('alice'), bob = user('bob'), system = user('system');
  store.remember(alice, [{ id: 'bk-imported', title: { en: 'Imported book' } }]);
  assert.equal(store.book('bk-imported').owner, system.id, 'first visitor does not acquire imports');
  assert.equal(store.overview(alice).books.length, 0);
  store.remember(system); store.remember(bob);
  assert.throws(() => store.remember({ ...alice, installationAdministratorId: null }, [{ id: 'bk-missing', title: 'Unassigned' }]), /administrator identity is unavailable/);
  const proposal = record(bob, 'bk-imported');
  assert.equal(store.submit(proposal).task, null);
  assert.equal(store.overview(system).changes[0].state, 'open');
  assert.throws(() => store.decide(bob, proposal.id, 'accept'), /Only the book owner/);
  const approved = store.decide(system, proposal.id, 'accept');
  assert.equal(approved.task, null);
  assert.equal(store.book('bk-imported').revision, 0);
  assert.deepEqual(store.decide(system, proposal.id, 'accept'), approved);
  store.db.exec("CREATE TEMP TRIGGER fail_task BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT, 'test interrupted write'); END");
  assert.throws(() => store.submitEdition(system,'bk-imported',crypto.randomUUID()), /test interrupted write/);
  assert.equal(store.overview(system).editions[0].pendingCount, 1);
  store.db.exec('DROP TRIGGER fail_task');
  const accepted = store.submitEdition(system,'bk-imported',crypto.randomUUID());
  assert.equal(accepted.state, 'queued');
  const queuedEvent = store.overview(system).events.find(event => event.action === 'edition.submitted');
  assert.equal(queuedEvent.actor, system.id);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM tasks').get().n, 1);
  assert.throws(() => store.cancel(bob, accepted.taskId), /Only the book owner/);
  store.cancel(system, accepted.taskId);
  assert.equal(store.overview({ ...system, roles: ['admin'] }).tasks[0].state, 'cancelled');
  const stale = record(bob, 'bk-imported'); store.submit(stale);
  store.db.prepare('UPDATE books SET revision=revision+1 WHERE id=?').run('bk-imported'); // a published edition changed the baseline
  assert.throws(() => store.decide(system, stale.id, 'accept'), /book has changed/);
  assert.equal(store.db.prepare('SELECT state FROM changes WHERE id=?').get(stale.id).state, 'open');
  store.decide(system, stale.id, 'reject', 'Needs updating');
  assert.equal(store.receipt(store.db.prepare('SELECT * FROM changes WHERE id=?').get(stale.id)).task, null);
  const creation = store.submit(record(alice, undefined, 'book-proposal'));
  assert.equal(store.book(creation.bookId).owner, alice.id);
  assert.throws(() => store.submit(record(bob, creation.bookId)), /Book access required/);
  assert.throws(() => store.submit(record(bob, creation.bookId, 'fork')), /Book access required/);
  assert.throws(() => store.submit(record(bob, 'bk-missing', 'fork')), /Book not found/);
  store.access(alice, creation.bookId, bob.email);
  const grant = store.overview(alice).events.find(event => event.action === 'access.granted');
  assert.equal(grant.actor, alice.id);
  assert.equal(grant.subject_user, bob.id);
  assert.equal(grant.subject_name, 'bob');
  store.access(alice, creation.bookId, bob.email);
  assert.equal(store.overview(alice).events.filter(event => event.action === 'access.granted').length, 1, 'repeated grants do not invent new changes');
  assert.equal(store.submit(record(bob, creation.bookId)).state, 'open');
  assert.ok(store.overview(bob).books.some(book => book.id === creation.bookId));
  assert.throws(() => store.access(bob, creation.bookId, system.email), /Only the book owner/);
  store.access(alice, creation.bookId, bob.email, true);
  assert.equal(store.overview(alice).events.find(event => event.action === 'access.removed').subject_user, bob.id);
  assert.throws(() => store.submit(record(bob, creation.bookId)), /Book access required/);
  const fork = store.submit(record(bob, 'bk-imported', 'fork'));
  assert.equal(store.book(fork.bookId).source_id, 'bk-imported');
  assert.equal(store.book(fork.bookId).owner, bob.id);
  store.close(); store = new DashboardStore(directory);
  assert.equal(store.book('bk-imported').owner, system.id);
  assert.equal(store.db.prepare('SELECT state FROM tasks WHERE id=?').get(accepted.taskId).state, 'cancelled');
  store.remember(alice, [{ id: 'bk-imported', title: 'Changed source title' }]);
  assert.equal(store.book('bk-imported').owner, system.id);
});

test('adding access recipients preserves existing activity without inventing historical identities', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-dashboard-schema-'));
  let store = new DashboardStore(directory);
  t.after(async () => { store.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const alice = user('alice'); store.remember(alice);
  const creation = store.submit(record(alice, undefined, 'book-proposal'));
  store.event(alice.id, 'access.granted', creation.bookId);
  store.db.exec('ALTER TABLE events DROP COLUMN subject_user');
  store.close(); store = new DashboardStore(directory);
  const event = store.overview(alice).events.find(item => item.action === 'access.granted');
  assert.equal(event.subject_user, null);
  assert.equal(event.subject_name, null);
  assert.equal(event.actor_name, 'alice');
  assert.equal(store.book(creation.bookId).revision, 0);
});

test('HTTP dashboard connects existing forms to owner and collaborator workflows without leaking private files', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-dashboard-http-'));
  const site = path.join(directory, 'site'); await fs.mkdir(site);
  await fs.writeFile(path.join(site, 'index.html'), 'catalogue');
  const server = createSiteServer(site, { dataDir: directory,
    verifyUser: async req => {
      const actor = req.headers['x-test-user'];
      return actor ? {...user(actor),roles:actor === 'editor' ? ['admin'] : []} : null;
    } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(actor, endpoint, body) {
    const response = await fetch(base + endpoint, { headers: { ...(actor ? { 'x-test-user': actor } : {}), 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json().catch(() => null) };
  }
  async function submit(actor, kind, targetBookId, submissionId = crypto.randomUUID()) {
    const form = new FormData(); form.set('metadata', JSON.stringify({ submissionId, kind, ...(targetBookId ? { targetBookId } : {}),
      agreementVersion: '2026-12-09', agreementAccepted: true, values: { titles: 'HTTP book', ...(kind === 'manuscript' ? {readerLayout:'reflow'} : {instructions:'Add a worked example'}) } }));
    form.append('documents', new Blob(['%PDF-1.7\nexample']), 'example.pdf');
    const response = await fetch(base + '/api/submissions', { method: 'POST', headers: { 'x-test-user': actor }, body: form });
    return { status: response.status, value: await response.json() };
  }
  assert.equal((await request(null, '/api/dashboard')).status, 401);
  const creation = await submit('alice', 'manuscript'); assert.equal(creation.status, 202);
  const bookId = creation.value.bookId;
  assert.equal((await request(null, '/api/dashboard/book-context?bookId='+bookId)).status,401);
  assert.equal((await request('charlie', '/api/dashboard/book-context?bookId='+bookId)).status,404);
  const context=await request('alice','/api/dashboard/book-context?bookId='+bookId);
  assert.equal(context.value.owner,true);assert.equal(context.value.revision,0);
  assert.equal(context.value.canManageBook,true);
  const editorContext = await request('editor','/api/dashboard/book-context?bookId='+bookId);
  assert.equal(editorContext.status,200);
  assert.equal(editorContext.value.owner,false);
  assert.equal(editorContext.value.canManageBook,true);
  await request('bob', '/api/session');
  assert.equal((await request('editor', '/api/dashboard/access', { bookId, email: user('bob').email })).status, 200);
  const collaboratorContext = await request('bob','/api/dashboard/book-context?bookId='+bookId);
  assert.equal(collaboratorContext.status,200);
  assert.equal(collaboratorContext.value.canManageBook,false);
  const proposal = await submit('bob', 'edit', bookId); assert.equal(proposal.value.task, null);
  const owner = await request('alice', '/api/dashboard'); assert.equal(owner.value.changes.length, 2);
  assert.equal((await request('charlie', '/api/dashboard')).value.books.length, 0);
  const editor = (await request('editor','/api/dashboard')).value;
  assert.equal(editor.books.find(book=>book.id===bookId).owner,user('alice').id);
  assert.ok(editor.editions.some(book=>book.bookId===bookId));
  assert.ok(editor.collaborators.some(item=>item.book_id===bookId && item.id===user('bob').id));
  assert.ok(editor.events.some(event=>event.book_id===bookId && event.actor===user('editor').id));
  const filePath = `/api/dashboard/files/${proposal.value.submissionId}/0`;
  assert.equal((await request('charlie', filePath)).status, 404);
  const document = await fetch(base + filePath, { headers: { 'x-test-user': 'alice' } });
  assert.equal(await document.text(), '%PDF-1.7\nexample');
  assert.equal((await request('editor',filePath)).status,200);
  assert.equal((await request('bob', '/api/dashboard/review', { changeId: proposal.value.submissionId, decision: 'accept' })).status, 403);
  const review = await request('editor', '/api/dashboard/review', { changeId: proposal.value.submissionId, decision: 'accept' });
  assert.equal(review.value.task, null);
  const repeated = await request('alice', '/api/dashboard/review', { changeId: proposal.value.submissionId, decision: 'accept' });
  assert.equal(repeated.value.task, null);
  assert.equal((await request('editor','/api/dashboard/cancel',{taskId:creation.value.task.id})).status,200);
  assert.equal((await request('charlie','/api/dashboard/editions',{bookId,submissionId:crypto.randomUUID(),confirmedCost:defaultPoints.editionCost})).status,403);
  const edition = await request('editor','/api/dashboard/editions',{bookId,submissionId:crypto.randomUUID(),confirmedCost:defaultPoints.editionCost});
  assert.equal(edition.status,200);assert.equal(edition.value.changeCount,1);
  assert.equal((await request('editor', '/api/dashboard/cancel', { taskId: edition.value.taskId })).status, 200);
  const state = (await request('bob', '/api/dashboard')).value;
  assert.deepEqual(state.tasks, []);
  assert.equal(state.canManageTasks, false);
  assert.equal(state.changes.find(change => change.id === proposal.value.submissionId).processing.state, 'cancelled');
  const edit = await submit('editor','edit',bookId);
  assert.equal(edit.status,202);
  assert.equal(edit.value.state,'accepted');
  assert.equal((await request('editor','/api/dashboard/access',{bookId,email:user('bob').email,remove:true})).status,200);
  assert.equal((await request('bob','/api/dashboard/book-context?bookId='+bookId)).status,404);
});

test('annotations are reviewed individually, owner edits auto-accept, and typed claims exclude rejected text',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'scripta-annotations-'));
  const store=new DashboardStore(directory);t.after(async()=>{store.close();await fs.rm(directory,{recursive:true,force:true});});
  const owner=user('system'),author=user('writer');store.remember(owner,[{id:'bk-annotated',title:'Annotated book'}]);store.remember(author);
  const make=(who,revision=store.book('bk-annotated').revision,starts=[0,0])=>{
    const result=record(who,'bk-annotated');result.metadata.language='en';result.metadata.values={baseRevision:String(revision),annotations:JSON.stringify(['one','two'].map((id,index)=>({id,quote:'Text',start:starts[index],end:starts[index]+4,kind:'Editorial structure',feedback:id,sources:'',edition:'edition-1',language:'en'})))};return result;
  };
  const change=make(author);store.submit(change);
  assert.throws(()=>store.decide(author,change.id,'accept','',{one:'accept',two:'reject'}),/Only the book owner/);
  assert.throws(()=>store.decide(owner,change.id,'accept','',{one:'accept'}),/Decide every annotation/);
  assert.throws(()=>store.decide(owner,change.id,'accept','',{one:'accept',two:'accept'}),/overlaps this passage/);
  const accepted=store.decide(owner,change.id,'accept','',{one:'accept',two:'reject'});
  assert.equal(accepted.task,null);store.submitEdition(owner,'bk-annotated',crypto.randomUUID());
  const {TaskExecution}=await import('../task-execution.mjs');const service=new TaskExecution(store,directory);
  assert.equal(service.claim('agent:test/robot',{runId:'manuscript-run'}).task,null);
  const task=service.claim('agent:test/robot',{runId:'edit-run',taskType:'edit'}).task;
  assert.equal(task.type,'scriptahub.edit');assert.deepEqual(task.annotations.map(item=>item.id),['one']);assert.equal(task.values.annotations,undefined);
  assert.throws(()=>service.claim('agent:test/robot',{runId:'edit-run',taskType:'manuscript'}),/another task type/);
  service.finish('agent:test/robot',{executionId:task.executionId,state:'failed',error:'Test processor failure'});
  assert.equal(service.status('agent:test/robot',{executionId:task.executionId}).state,'failed');
  const rejected=make(author);store.submit(rejected);assert.equal(store.decide(owner,rejected.id,'accept','',{one:'reject',two:'reject'}).state,'rejected');
  assert.equal(store.receipt(store.db.prepare('SELECT * FROM changes WHERE id=?').get(rejected.id)).task,null);
  assert.throws(()=>store.submit(make(owner)),/overlaps this passage/);
  const self=make(owner,0,[4,8]);assert.equal(store.submit(self).state,'accepted');
  store.submitEdition(owner,'bk-annotated',crypto.randomUUID());
  const own=service.claim('agent:test/robot',{runId:'next-edit',taskType:'edit'}).task;assert.equal(own.annotations.length,3);assert.equal(own.requests.length,2);
  store.db.prepare('UPDATE books SET revision=revision+1 WHERE id=?').run('bk-annotated');
  const stale=make(author,0);assert.throws(()=>store.submit(stale),/book has changed/);
});

test('a mixed proposal sends the approved general changes and passage corrections independently', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-mixed-revision-'));
  const store = new DashboardStore(directory);
  t.after(async () => { store.close(); await fs.rm(directory, {recursive:true, force:true}); });
  const owner = user('system'), author = user('writer');
  store.remember(owner, [{id:'bk-mixed', title:'Mixed revisions'}]);
  store.remember(author);
  const propose = (feedback, file, start = 0) => {
    const submission = record(author, 'bk-mixed');
    submission.metadata.language = 'en';
    submission.metadata.values = {feedback, sources:'See notes', baseRevision:'0', annotations:JSON.stringify([
      {id:'passage', quote:'Text', start, end:start + 4, kind:'Other', feedback:'Clarify this', edition:'edition-en', language:'en'},
    ])};
    submission.files = [{originalName:file, sha256:'a'.repeat(64)}];
    store.submit(submission);
    return submission.id;
  };
  const general = propose('Expand the conclusion', 'accepted.pdf');
  const passage = propose('Remove the conclusion', 'rejected.pdf');
  const both = propose('Improve the introduction', 'both.pdf', 4);
  const conflict = propose('Clarify another section', 'conflict.pdf', 2);
  assert.equal(store.decide(owner, general, 'accept', '', {passage:'reject'}).state, 'accepted');
  assert.equal(store.decide(owner, passage, 'reject', '', {passage:'accept'}).state, 'accepted');
  assert.throws(() => store.decide(owner, conflict, 'accept', '', {passage:'accept'}), /overlaps this passage/);
  assert.equal(store.decide(owner, conflict, 'reject', '', {passage:'reject'}).state, 'rejected');
  assert.equal(store.decide(owner, both, 'accept', '', {passage:'accept'}).state, 'accepted');
  assert.equal(store.decide(owner, passage, 'reject', '', {passage:'accept'}).state, 'accepted');
  assert.throws(() => store.decide(owner, passage, 'accept', '', {passage:'accept'}), /already been decided/);
  store.submitEdition(owner, 'bk-mixed', crypto.randomUUID());
  const {TaskExecution} = await import('../task-execution.mjs');
  const service = new TaskExecution(store, directory);
  const {task} = service.claim('agent:test/robot', {runId:'mixed-edition', taskType:'edit'});
  const requests = new Map(task.requests.map(request => [request.id, request]));
  assert.equal(requests.get(general).values.feedback, 'Expand the conclusion');
  assert.deepEqual(requests.get(general).annotations, []);
  assert.deepEqual(requests.get(passage).values, {});
  assert.deepEqual(requests.get(passage).files, []);
  assert.equal(requests.get(passage).annotations[0].id, 'passage');
  assert.equal(requests.get(both).values.feedback, 'Improve the introduction');
  assert.equal(requests.get(both).annotations[0].id, 'passage');
  assert.deepEqual(task.files.map(file => file.originalName), ['accepted.pdf','both.pdf']);
  await assert.rejects(service.documentBytes('agent:test/robot', task.executionId, 2), /Document not found/);
});

test('change requests expose processing status while technical tasks require the admin role', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-dashboard-status-'));
  const store = new DashboardStore(directory);
  t.after(async () => { store.close(); await fs.rm(directory, {recursive:true,force:true}); });
  const owner = user('status-owner'), collaborator = user('status-collaborator');
  store.remember(owner); store.remember(collaborator);
  const creation = store.submit(record(owner, undefined, 'book-proposal'));
  store.access(owner, creation.bookId, collaborator.email);
  const proposal = record(collaborator, creation.bookId); store.submit(proposal);
  assert.equal(store.overview(collaborator).changes.find(c => c.id === proposal.id).processing, null);
  store.decide(owner, proposal.id, 'accept');
  store.cancel(owner,creation.task.id);store.submitEdition(owner,creation.bookId,crypto.randomUUID());
  for (const state of ['queued','running','stop_requested','completed','failed','cancelled']) {
    store.db.prepare('UPDATE tasks SET state=?,error=? WHERE change_id=?').run(state,'internal diagnostic',proposal.id);
    const regular = store.overview(collaborator);
    assert.equal(regular.canManageTasks,false); assert.deepEqual(regular.tasks,[]);
    const processing=regular.changes.find(c => c.id === proposal.id).processing;
    assert.equal(processing.state,state);
    assert.equal(processing.updatedAt,store.db.prepare('SELECT updated_at FROM tasks WHERE change_id=?').get(proposal.id).updated_at);
    const admin = store.overview({...owner,roles:['admin']});
    assert.equal(admin.canManageTasks,true);
    assert.equal(admin.tasks.find(task => task.change_id === proposal.id).state,state);
  }
  const rejected = record(collaborator, creation.bookId); store.submit(rejected); store.decide(owner,rejected.id,'reject');
  const change = store.overview(collaborator).changes.find(c => c.id === rejected.id);
  assert.equal(change.state,'rejected'); assert.equal(change.processing,null);
});

test('All books follows the active catalogue after removal and re-addition without deleting history', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-dashboard-catalogue-'));
  const admin = {...user('system'), roles:['admin']};
  const site = async (name, ids) => {
    const folder = path.join(root, name);
    await fs.mkdir(folder);
    const books = ids.map(id => ({id, title:{en:id}, directory:'books/'+id, editions:{}}));
    await fs.writeFile(path.join(folder, 'collection.json'), JSON.stringify({books}));
    return folder;
  };
  const both = await site('both', ['bk-old', 'bk-current']);
  const server = createSiteServer(both, {dataDir:root, verifyUser:async () => admin});
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, {recursive:true, force:true});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const overview = async () => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/dashboard');
    assert.equal(response.status, 200);
    return response.json();
  };
  const check = async expected => {
    const data = await overview();
    assert.deepEqual(data.books.map(book => book.id).sort(), expected);
    assert.deepEqual(data.editions.map(book => book.bookId).sort(), expected);
    return data;
  };
  await check(['bk-current', 'bk-old']);
  const store = server.getDashboardStore();
  const edit = record(admin, 'bk-old');
  store.submit(edit);
  const created = store.submit(record(admin, undefined, 'book-proposal'));
  store.db.prepare('UPDATE books SET revision=1 WHERE id=?').run(created.bookId);
  server.setSiteRoot(await site('remaining', ['bk-current']));
  const reduced = await check(['bk-current']);
  assert.ok(reduced.changes.some(change => change.id === edit.id));
  server.setSiteRoot(await site('empty', []));
  await check([]);
  server.setSiteRoot(both);
  const restored = await check(['bk-current', 'bk-old']);
  assert.ok(restored.changes.some(change => change.id === edit.id));
});
