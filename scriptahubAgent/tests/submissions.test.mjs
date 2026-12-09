import {defaultPoints} from '../points-policy.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createSiteServer } from '../server.mjs';
import { DashboardStore } from '../dashboard-store.mjs';
import { TaskExecution } from '../task-execution.mjs';

process.env.SCRIPTA_RECORD_KEY = 'test-record-key-0123456789abcdef0123456789';

test('authenticated PDF intake persists one pending task', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-upload-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const site = path.join(root, 'site');
  await fs.mkdir(site);
  await fs.writeFile(path.join(site, 'index.html'), 'ok');
  await fs.mkdir(path.join(site, 'create'));
  await fs.writeFile(path.join(site, 'create', 'index.html'), 'create form');
  const server = createSiteServer(site, { dataDir: root, verifyUser: async req => req.headers['x-test-user'] ? { id: req.headers['x-test-user'], email: 'alice@example.test', displayName: 'Alice' } : null }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const id = '9fdfd120-b243-4559-bc4d-41891967f0f6';
  const makeBody = () => {
    const form = new FormData();
    form.set('metadata', JSON.stringify({ submissionId: id, kind: 'manuscript', agreementVersion: '2026-12-09', agreementAccepted: true, values: { titles: 'Test book' }, language: 'en' }));
    form.append('documents', new Blob(['%PDF-1.7\npage'], { type: 'application/pdf' }), 'book.pdf');
    return form;
  };
  const endpoint = `${base}/api/submissions`;
  assert.equal((await fetch(`${base}/create/index.html`)).status, 401);
  assert.equal((await fetch(`${base}/create/index.html`, { headers: { 'x-test-user': 'user:alice' } })).status, 200);
  assert.equal((await fetch(endpoint, { method: 'POST', body: makeBody() })).status, 401);
  const response = await fetch(endpoint, { method: 'POST', body: makeBody(), headers: { 'x-test-user': 'user:alice' } });
  assert.equal(response.status, 202);
  const received = await response.json();
  assert.equal(received.state, 'accepted');
  assert.deepEqual(received.task, { schemaVersion: 1, id, type: 'scriptahub.manuscript', state: 'queued' });
  assert.match(received.bookId, /^bk-[a-f0-9]+$/);
  assert.equal((await fetch(endpoint, { method: 'POST', body: makeBody(), headers: { 'x-test-user': 'user:alice' } })).status, 202);
  assert.equal((await fetch(endpoint, { method: 'POST', body: makeBody(), headers: { 'x-test-user': 'user:bob' } })).status, 409);
  const record = JSON.parse(await fs.readFile(path.join(root, 'inbox', id, 'record.json'), 'utf8'));
  assert.equal(record.files.length, 1);
  assert.equal(record.task, null, 'inbox is immutable provenance, not an execution queue');
  assert.deepEqual(await fs.readdir(path.join(root, 'inbox')), [id]);
  assert.deepEqual(record.contact, { email: 'alice@example.test', displayName: 'Alice' });
  assert.match(record.files[0].sha256, /^[0-9a-f]{64}$/);
  const status = await fetch(`${base}/api/submissions/${id}`, { headers: { 'x-test-user': 'user:alice' } });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).task.id, id);
  assert.equal((await fetch(`${base}/api/submissions/${id}`, { headers: { 'x-test-user': 'user:bob' } })).status, 403);
  const session = await fetch(`${base}/api/session`, { headers: { 'x-test-user': 'user:alice' } });
  assert.equal(session.status, 200);
  assert.equal((await session.json()).user.email, 'alice@example.test');
  const stale = makeBody();
  const staleMetadata = JSON.parse(stale.get('metadata'));
  stale.set('metadata',JSON.stringify({...staleMetadata,submissionId:crypto.randomUUID(),agreementVersion:'2026-09-10'}));
  const staleResponse = await fetch(endpoint,{method:'POST',body:stale,headers:{'x-test-user':'user:alice'}});
  assert.equal(staleResponse.status,400);
  assert.match((await staleResponse.json()).error,/Contribution agreement is required/);
  const forged = makeBody();
  forged.set('metadata', JSON.stringify({ submissionId: crypto.randomUUID(), kind: 'manuscript', agreementVersion: '2026-12-09', agreementAccepted: true, values: { name: 'Impersonated', titles: 'Test book' }, language: 'en' }));
  assert.equal((await fetch(endpoint, { method: 'POST', body: forged, headers: { 'x-test-user': 'user:alice' } })).status, 400);
});

test('a revision proposal saves its instructions and attachment before any edition task is created', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-revision-proposal-'));
  const user = {id:'user:alice', email:'alice@example.test', installationAdministratorId:'user:alice'};
  const server = createSiteServer(root, {dataDir:root, verifyUser:async()=>user});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  const base = `http://127.0.0.1:${server.address().port}`;
  const store = server.getDashboardStore();
  const bookId = 'bk-existing';
  store.remember(user, [{id:bookId,title:'Existing book'}]);
  function propose(feedback, cover, coverSettings = {}) {
    const body = new FormData();
    body.set('metadata', JSON.stringify({submissionId:crypto.randomUUID(),kind:'edit',bookId,
      agreementVersion:'2026-12-09',agreementAccepted:true,language:'ro',
      values:{feedback,...(cover && {coverMode:'upload'}),...coverSettings}}));
    if (cover) body.append('coverImage',cover);
    else if (!coverSettings.coverMode) body.append('documents',new File(['%PDF-1.7\nReference'], 'references.pdf'));
    return fetch(base+'/api/submissions',{method:'POST',body});
  }
  assert.equal((await propose('  ')).status,400);
  const response = await propose('Update the historical sources in chapter two.');
  assert.equal(response.status,202);
  const contribution = await response.json();
  assert.equal(contribution.bookId,bookId);
  assert.equal(contribution.task,null);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=','base64');
  const artwork = await propose('',new File([png],'replacement.png'));
  assert.equal(artwork.status,202);
  assert.equal((await artwork.json()).task,null);
  const edition = store.submitEdition(user,bookId,crypto.randomUUID());
  const [snapshot] = store.editionRequests(edition.taskId);
  assert.equal(snapshot.id,contribution.submissionId);
  assert.equal(JSON.parse(snapshot.payload).metadata.values.feedback,'Update the historical sources in chapter two.');
  assert.equal(JSON.parse(snapshot.payload).files[0].originalName,'references.pdf');
  const service = new TaskExecution(store,root);
  const executor = 'agent:test/revision';
  const {task} = service.claim(executor,{runId:'edition-cover',taskType:'edit'});
  assert.equal(task.editionCover.originalName,'replacement.png');
  assert.equal(task.editionCover.index,1);
  const image = await service.document(executor,{executionId:task.executionId,index:task.editionCover.index});
  assert.deepEqual(Buffer.from(image.data,'base64'),png);
  service.finish(executor,{executionId:task.executionId,state:'failed',error:'End fixture run'});
  const generated = await propose('',null,{coverMode:'generate',coverDescription:'A coastal village',coverStyle:'Literary',coverPalette:'Soft pastels',coverComposition:'Large title'});
  assert.equal(generated.status,202);
  store.submitEdition(user,bookId,crypto.randomUUID());
  const next = service.claim(executor,{runId:'edition-cover-generated',taskType:'edit'}).task;
  assert.deepEqual(next.editionCover,{mode:'generate',description:'A coastal village',style:'Literary',palette:'Soft pastels',composition:'Large title'});
});

test('a description without attachments reaches the Add book executor with its instructions', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-proposal-'));
  const server = createSiteServer(root, { dataDir: root, verifyUser: async () => ({ id: 'user:alice', email: 'alice@example.test' }) }).listen(0, '127.0.0.1');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); });
  await new Promise(resolve => server.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/api/submissions`;
  const send = (values, withFile = false) => {
    const body = new FormData();
    body.set('metadata', JSON.stringify({ submissionId: crypto.randomUUID(), kind: 'book-proposal', confirmedCost:defaultPoints.promptBookCost, agreementVersion: '2026-12-09', agreementAccepted: true, language: 'ro', values }));
    if (withFile) body.set('documents', new File(['%PDF-1.7\npage'], 'test.pdf'));
    return fetch(endpoint, { method: 'POST', body });
  };
  const values = { titles: 'Grădini de cartier', description: 'O carte despre grădini comunitare.', bookLanguage: 'fr', audience: 'Începători', structure: 'Ghid pas cu pas', coverMode: 'generate', coverStyle: 'Botanic; Minimalist', coverPalette: 'Verde de pădure', coverComposition: 'Titlu mare', coverDescription: 'Frunze și grădini pe acoperișuri, fără oameni.' };
  assert.equal((await send({ description: ' ' })).status, 400);
  assert.equal((await send(values, true)).status, 400);
  assert.equal((await send({...values, bookLanguage: 'xx'})).status, 400);
  const response = await send(values);
  assert.equal(response.status, 202);
  const receipt = await response.json();
  assert.equal(receipt.task.type, 'scriptahub.book-proposal');
  const store = new DashboardStore(root);
  try {
    const service = new TaskExecution(store, root), executor = 'agent:test/processor';
    const {taskIds} = service.snapshot(executor,{taskType:'add-book',batchId:'create-batch'});
    assert.deepEqual(taskIds,[receipt.task.id]);
    const args = {taskType:'add-book',batchId:'create-batch',taskId:receipt.task.id,runId:'generation-run'};
    const {task} = service.claim(executor,args);
    assert.equal(task.type,'scriptahub.book-proposal');
    assert.equal(task.language,'ro');
    assert.deepEqual(task.files,[]);
    assert.deepEqual(task.values,values);
    assert.deepEqual(service.claim(executor,args).task,task);
  } finally { store.close(); }
});

test('untitled requests use recognizable dashboard titles without supplying a title to the robot', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-draft-title-'));
  const user = { id:'user:alice', email:'alice@example.test', roles:['admin'] };
  const server = createSiteServer(root, {dataDir:root, verifyUser:async()=>user});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  const base = `http://127.0.0.1:${server.address().port}`;
  async function submit(kind, values, filename) {
    const body = new FormData();
    body.set('metadata', JSON.stringify({submissionId:crypto.randomUUID(),kind,values,agreementVersion:'2026-12-09',
      agreementAccepted:true,confirmedCost:defaultPoints.promptBookCost,language:'ro'}));
    if (filename) body.set('documents',new File(['%PDF-1.7'],filename));
    const response = await fetch(base+'/api/submissions',{method:'POST',body});
    assert.equal(response.status,202);
    return response.json();
  }
  const proposal = await submit('book-proposal',{titles:' ',description:'Scrie o carte despre cetățile dacice'});
  const similar = await submit('book-proposal',{description:'Scrie o carte despre cetățile dacice'});
  const french = await submit('book-proposal',{description:'J’aimerais un livre sur les forteresses daces, les découvertes archéologiques récentes et leur contexte.'});
  const manuscript = await submit('manuscript',{},'Punguța_cu_doi_bani.pdf');
  const explicit = await submit('book-proposal',{titles:'Untitled book',description:'A book about urban gardens'});
  const store = server.getDashboardStore();
  assert.equal(store.book(proposal.bookId).title,'Scrie o carte despre cetățile dacice');
  assert.equal(store.book(similar.bookId).title,'Scrie o carte despre cetățile dacice (2)');
  assert.equal(store.book(french.bookId).title,'J’aimerais un livre sur les forteresses daces, les découvertes…');
  assert.equal(store.book(manuscript.bookId).title,'Punguța cu doi bani');
  assert.equal(store.book(explicit.bookId).title,'Untitled book');

  const executor = 'agent:test/draft-title';
  const service = new TaskExecution(store,root);
  service.snapshot(executor,{taskType:'add-book',batchId:'draft-titles'});
  const {task} = service.claim(executor,{taskType:'add-book',batchId:'draft-titles',taskId:proposal.task.id,runId:'draft-titles'});
  assert.equal(task.values.titles,' ');
  assert.equal(task.values.title,undefined);

  store.db.prepare("UPDATE books SET title='Untitled book' WHERE id=?").run(manuscript.bookId);
  const reopened = new DashboardStore(root);
  reopened.close();
  const dashboard = await (await fetch(base+'/api/dashboard')).json();
  assert.equal(dashboard.books.find(book=>book.id===manuscript.bookId).title,'Punguța cu doi bani');
  assert.equal(dashboard.tasks.find(item=>item.id===proposal.task.id).title,'Scrie o carte despre cetățile dacice');
  assert.equal(dashboard.changes.find(item=>item.id===similar.submissionId).title,'Scrie o carte despre cetățile dacice (2)');
  assert.equal(dashboard.books.find(book=>book.id===explicit.bookId).title,'Untitled book');
});

test('an uploaded cover stays separate from manuscripts and reaches the executor with verified bytes', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-cover-'));
  const server = createSiteServer(root, {dataDir:root, verifyUser:async()=>({id:'user:alice',email:'alice@example.test'})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  const endpoint=`http://127.0.0.1:${server.address().port}/api/submissions`;
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=','base64');
  const makeBody=(id=crypto.randomUUID(),{kind='book-proposal',mode='upload',image=new File([png],'cover.png'),duplicate=false}={})=>{
    const body=new FormData();
    body.set('metadata',JSON.stringify({submissionId:id,kind,confirmedCost:defaultPoints.promptBookCost,agreementVersion:'2026-12-09',agreementAccepted:true,language:'ro',values:{...(kind==='manuscript' ? {readerTypography:'readable'} : {description:'O carte despre grădini.'}),coverMode:mode}}));
    if(image)body.append('coverImage',image);
    if(duplicate)body.append('coverImage',image);
    if(kind==='manuscript')body.append('documents',new File(['%PDF-1.7\nsource'],'source.pdf'));
    return body;
  };
  const send=body=>fetch(endpoint,{method:'POST',body});
  const id=crypto.randomUUID(),response=await send(makeBody(id));
  assert.equal(response.status,202);assert.equal((await response.json()).task.type,'scriptahub.book-proposal');
  assert.equal((await send(makeBody(id))).status,202);
  assert.equal((await send(makeBody(id,{image:new File([Buffer.concat([png,Buffer.from('changed')])],'cover.png')}))).status,409);
  const store=new DashboardStore(root);
  try {
    const service=new TaskExecution(store,root),executor='agent:test/cover';
    const {task}=service.claim(executor,{runId:'cover-only',taskType:'add-book'});
    assert.equal(task.type,'scriptahub.book-proposal');
    assert.equal(task.values.coverMode,'upload');
    assert.deepEqual(task.files,[{index:0,originalName:'cover.png',sha256:crypto.createHash('sha256').update(png).digest('hex'),role:'cover'}]);
    const image=await service.document(executor,{executionId:task.executionId,index:0});
    assert.deepEqual(Buffer.from(image.data,'base64'),png);
  } finally {store.close();}
  assert.equal((await send(makeBody(undefined,{kind:'manuscript'}))).status,202);
  for(const options of [
    {image:null}, {duplicate:true}, {mode:'generate'},
    {image:new File(['<svg/>'],'cover.svg')},
    {image:new File(['not an image'],'cover.png')},
    {image:new File([new Uint8Array(10_000_001)],'cover.png')},
    {kind:'animation'},
  ])assert.equal((await send(makeBody(undefined,options))).status,400);
});

test('intake enforces the configured prompt cost and limits manuscript changes to presentation', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'scripta-create-modes-'));
  const user={id:'user:alice',email:'alice@example.test'};
  const site=createSiteServer(root,{dataDir:root,manageApprovals:true,verifyUser:async()=>user});
  await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>site.close(resolve));await fs.rm(root,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${site.address().port}`;
  const send=(kind,values,confirmedCost)=>{
    const body=new FormData();
    body.set('metadata',JSON.stringify({submissionId:crypto.randomUUID(),kind,values,confirmedCost,
      agreementVersion:'2026-12-09',agreementAccepted:true}));
    if (kind==='manuscript') body.set('documents',new File(['%PDF-1.7'],'manuscript.pdf'));
    return fetch(base+'/api/submissions',{method:'POST',body});
  };
  assert.equal((await send('manuscript',{prompt:'Rewrite the book'})).status,400);
  assert.equal((await send('book-proposal',{description:'Write a handbook'},0)).status,409);
  const source=await send('manuscript',{titles:'Original manuscript',readerLayout:'reflow'});
  const prompt=await send('book-proposal',{description:'Write a handbook'},defaultPoints.promptBookCost);
  assert.equal(source.status,202);
  assert.equal(prompt.status,202);
  const receipts=await Promise.all([source.json(),prompt.json()]);
  const {books}=await fetch(base+'/api/dashboard').then(result=>result.json());
  const rows=receipts.map(receipt=>books.find(book=>book.id===receipt.bookId).creation);
  assert.deepEqual(rows.map(({kind,state,cycle})=>[kind,state,cycle.phase,cycle.cost]),[
    ['manuscript','queued','active',0],['book-proposal','queued','funding',defaultPoints.promptBookCost]
  ]);
});
