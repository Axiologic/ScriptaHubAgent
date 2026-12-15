import { wordConversion } from '../manuscript-conversion.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DashboardStore } from '../dashboard-store.mjs';
import { TaskExecution } from '../task-execution.mjs';
import { TaskPublication, catalogueRefreshFile } from '../task-publication.mjs';
import { ProcessingStore } from '../processing-store.mjs';
import { gitObjectId, publicationGit } from '../publication-git.mjs';
import { publishQueuedBooks } from '../../skills/scriptahub-tasks/scripts/robot-publication.mjs';
import { publishFromRobot } from './legacy-publication-fixture.mjs';
import { publicationTarget, checkPublicationPackage, verifyCatalogueBranch } from '../publication-policy.mjs';
import { sha256 } from '../publication-transfer.mjs';
import { sealRecord } from '../record-integrity.mjs';
const exec = promisify(execFile), agent = 'agent:test/processor';
process.env.SCRIPTA_RECORD_KEY = 'publication-tests-record-key-012345678901234567890';
async function fixture(t, { kind = 'manuscript', manageApprovals = false, coverMode, coverImage, wordSource, approvePackage = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'scripta-publication-'));
  const remote = path.join(root,'remote.git'), seed = path.join(root,'seed'), data = path.join(root,'data');
  const git = async (cwd,...args) => (await exec('git',args,{cwd,env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.test',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.test'}})).stdout.trim();
  await git(root,'init','--bare',remote); await fs.mkdir(seed); await git(seed,'init','--initial-branch=main');
  const previous = {schemaVersion:2,bookCount:0,books:[]};
  await fs.writeFile(path.join(seed,'collection.json'),JSON.stringify(previous));
  await git(seed,'add','.'); await git(seed,'commit','-m','Initial catalogue'); await git(seed,'remote','add','origin',remote); await git(seed,'push','origin','main');
  const baseCommit = await git(seed,'rev-parse','HEAD');
  const store = new DashboardStore(data,{manageApprovals}), service = new TaskExecution(store,data);
  t.after(async () => { store.close(); await fs.rm(root,{recursive:true,force:true}); });
  store.remember({id:'user:owner',email:'owner@example.test',displayName:'Owner'});
  const source = Buffer.from('%PDF-1.7\nOriginal manuscript\n');
  const submitted = store.submit(sealRecord({id:crypto.randomUUID(),owner:'user:owner',contact:{email:'owner@example.test'},
    metadata:{kind,language:'en',values:{description:kind==='book-proposal'?'A book about gardens':'Process the original manuscript',...(coverMode?{coverMode}:{})}},
    files:[...(kind==='manuscript'?[{name:crypto.randomUUID()+(wordSource?'.docx':'.pdf'),originalName:wordSource?'source.docx':'source.pdf',sha256:sha256(wordSource ?? source)}]:[]),
      ...(coverImage?[{role:'cover',name:crypto.randomUUID()+'.png',originalName:'cover.png',sha256:sha256(coverImage)}]:[])],createdAt:new Date().toISOString(),state:'received',task:null}));
  const task = service.claim(agent,{runId:'run-publication',taskType:kind}).task;
  service.saveModeration(task.executionId,'submission');
  const catalogue = 'https://github.com/example/books/blob/main/collection.json';
  const config = {repositories:[catalogue]};
  let pushes = 0, losePushResponse = false, beforeGit, afterGit;
  const publisher = new TaskPublication(service,{workspaceRoot:root,gitFactory:async (...args) => {
    const run = await publicationGit(...args);
    return async (...command) => {
      if (command[0] === 'remote' && command[1] === 'add') command[3] = remote;
      if (command.join(' ') === 'config --local --get remote.origin.url' && await run(...command) === remote) {
        return 'https://github.com/example/books.git';
      }
      assert.notEqual(command[0], 'push');
      assert.notEqual(command[0], 'commit');
      await beforeGit?.(command);
      const result = await run(...command);
      await afterGit?.(command);
      return result;
    };
  }});
  if (approvePackage) {
    const prepare = publisher.prepare.bind(publisher);
    publisher.prepare = (...args) => {
      const prepared = prepare(...args);
      service.saveModeration(prepared.executionId,'submission');
      service.saveModeration(prepared.executionId,'package',prepared.packageDigest);
      return prepared;
    };
  }
  const publishService = publisher.publish.bind(publisher);
  publisher.publish = (executor, payload, settings) => payload.action
    ? publishService(executor,payload,settings)
    : publishFromRobot((_tool, input) => publishService(executor,input,settings),payload.executionId,{
      executeGit:async (binary,args,options) => {
        const command = args.slice(4);
        if (command[0] === 'push') pushes++;
        await beforeGit?.(command);
        const result = await exec(binary,args.map(arg => arg.toLowerCase() === 'https://github.com/example/books.git' ? remote : arg),{
          ...options,env:{...options.env,GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
            GIT_AUTHOR_NAME:'Publishing robot',GIT_AUTHOR_EMAIL:'robot@example.test',GIT_COMMITTER_NAME:'Publishing robot',GIT_COMMITTER_EMAIL:'robot@example.test'}
        });
        await afterGit?.(command);
        if (command[0] === 'push' && losePushResponse) { losePushResponse = false; throw new Error('Transport closed after accepted push'); }
        return result;
      }
    });
  const directory = 'books/test-' + task.bookId;
  const files = new Map();
  const id = task.bookId;
  const metadata = {id, currentEdition:'edition-1', editions:{en:{book:'en/book.html',fullContent:'en/full.html'}}};
  const document = {schemaVersion:2,id,contentDirectory:directory,metadata,
    history:{bookId:id,currentEdition:'edition-1',editions:[{id:'edition-1'}]},resources:{}};
  putResource(files,document,'en/full.html',Buffer.from('<p>Original manuscript</p>'));
  if (kind === 'manuscript') {
    metadata.editions.en.pdf = 'en/book.pdf';
    putResource(files,document,'en/book.pdf',source);
  }
  writeBook(files,{schemaVersion:2,bookCount:1,books:[{id,path:directory+'/book.json'}]},document);
  const input = {executionId:task.executionId,catalogue,branch:'main',baseCommit,
    files:[...files].map(([path,bytes]) => ({path,size:bytes.length,sha256:sha256(bytes)})),
    validation:{executionId:task.executionId,runId:task.runId,bookId:task.bookId,publicationPermitted:true,audit:{autoCorrect:false,status:'passed_with_warnings',errorFindings:0,...(kind==='book-proposal'?{scope:'html_layout_integrity',nativeScope:'edition_layout_regression',existingFindings:0}:{scope:'layout_and_structure'})}}};
  const upload = () => {
    const result = publisher.prepare(agent,input,config);
    for (const [file,bytes] of files) publisher.upload(agent,{executionId:task.executionId,file,offset:0,data:bytes.toString('base64')});
    return result;
  };
  return {root,remote,seed,git,directory,service,store,publisher,task,config,files,input,upload,submitted,previous, before: hook => { beforeGit = hook; }, after: hook => { afterGit = hook; }, pushes:() => pushes, loseNextPushResponse:() => { losePushResponse = true; }};
}

function queueSecondBook(f) {
  const second = f.store.submit(sealRecord({id:crypto.randomUUID(),owner:'user:owner',contact:{email:'owner@example.test'},
    metadata:{kind:'book-proposal',language:'en',values:{description:'A different book about forests'}},
    files:[],createdAt:new Date().toISOString(),state:'received',task:null}));
  const next = f.service.claim(agent,{runId:'second-publication',taskType:'book-proposal'}).task;
  assert.equal(next.bookId,second.bookId);
  const directory = 'books/test-'+next.bookId;
  const book = {schemaVersion:2,id:next.bookId,contentDirectory:directory,metadata:{id:next.bookId,
    editions:{en:{book:'en/book.html',fullContent:'en/full.html'}}},
    history:{bookId:next.bookId,editions:[{id:'edition-1'}]},resources:{}};
  const files = new Map();
  putResource(files,book,'en/full.html',Buffer.from('<p>Different book</p>'));
  writeBook(files,{schemaVersion:2,bookCount:1,books:[{id:next.bookId,path:directory+'/book.json'}]},book);
  f.publisher.prepare(agent,{...f.input,executionId:next.executionId,
    validation:{...f.input.validation,executionId:next.executionId,runId:next.runId,bookId:next.bookId},
    files:[...files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}))},f.config);
  for (const [file,bytes] of files) f.publisher.upload(agent,{executionId:next.executionId,file,offset:0,data:bytes.toString('base64')});
  return next;
}

test('queue-only admission checks identity and bytes without reconciling earlier entries',async t=>{
  const f = await fixture(t,{kind:'book-proposal'});
  const first = f.upload();
  const next = queueSecondBook(f);
  const firstId = f.task.executionId, nextId = next.executionId;
  const args = (id,digest) => ({executionId:id,packageDigest:digest,catalogue:f.input.catalogue,branch:'main'});
  f.publisher.enqueueOnly(agent,args(firstId,first.packageDigest),f.config);
  f.store.db.prepare("UPDATE task_publications SET commit_id=?,push_state='attempting' WHERE execution_id=?").run('a'.repeat(40),firstId);
  const previous = f.publisher.row(firstId);
  const digest = f.publisher.row(nextId).digest;
  assert.throws(()=>f.publisher.enqueueOnly(agent,args(nextId,'0'.repeat(64)),f.config),/package changed/);
  assert.throws(()=>f.publisher.enqueueOnly(agent,{...args(nextId,digest),branch:'other'},f.config),/destination changed/);
  assert.throws(()=>f.publisher.enqueueOnly('agent:other',args(nextId,digest),f.config),/Execution not found/);
  f.store.db.prepare('UPDATE task_publications SET lease_until=? WHERE execution_id=?').run(Date.now()+60000,nextId);
  assert.throws(()=>f.publisher.enqueueOnly(agent,args(nextId,digest),f.config),/unavailable/);
  f.store.db.prepare('UPDATE task_publications SET lease_until=0 WHERE execution_id=?').run(nextId);
  f.publisher.gitFactory = () => { throw Error('Git must not run'); };
  f.publisher.enqueueOnly(agent,args(nextId,digest),f.config);
  const queued = f.publisher.row(nextId);
  f.publisher.enqueueOnly(agent,args(nextId,digest),f.config);
  assert.deepEqual(f.publisher.row(nextId),queued);
  assert.deepEqual(f.publisher.row(firstId),previous);
  assert.ok(queued.queued_at > previous.queued_at);
  f.store.db.prepare('UPDATE task_publication_chunks SET data=? WHERE execution_id=? AND file_path=(SELECT file_path FROM task_publication_chunks WHERE execution_id=? LIMIT 1)').run(Buffer.from('corrupt'),nextId,nextId);
  assert.throws(()=>f.publisher.enqueueOnly(agent,args(nextId,digest),f.config),/checksum mismatch/);
});

test('the scheduled publisher serializes one clone and preserves both validated catalogue entries across retries',async t=>{
  const f = await fixture(t,{kind:'book-proposal'});
  f.upload();
  const next = queueSecondBook(f);
  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  const author = {name:'Robot',email:'robot@example.test'};
  const enqueue = executionId => call(null,{action:'enqueue',executionId,author});
  assert.equal((await enqueue(f.task.executionId)).publicationQueued,true);
  const firstCommit = f.publisher.row(f.task.executionId).commit_id;
  assert.match(firstCommit,/^[a-f0-9]{40}$/);
  assert.equal(await f.git(f.remote,'rev-parse','main'),f.input.baseCommit);
  let entered, unblock;
  const readyToPush = new Promise(resolve=>{entered=resolve;});
  const continuePush = new Promise(resolve=>{unblock=resolve;});
  const executeGit = async () => ({stdout:'Robot <robot@example.test> 0 +0000'});
  let rejectCredential = true, loseResponse = false, pushCount = 0;
  const pushGit = async args => {
    pushCount++;
    if (rejectCredential) {
      entered();
      await continuePush;
      throw Object.assign(Error('rejected'),{stderr:'401 Bad credentials'});
    }
    await f.git(f.root,...args.map(arg=>arg==='https://github.com/example/books.git'? f.remote : arg));
    if (loseResponse) {loseResponse=false;throw Error('Transport closed after push');}
  };
  const publish = () => publishQueuedBooks(call,{pushGit,executeGit});
  const firstRun = publish();
  await Promise.race([readyToPush,firstRun.then(result=>{assert.fail(JSON.stringify(result));})]);
  try {
    assert.equal((await enqueue(next.executionId)).publicationQueued,true);
    assert.equal(f.publisher.row(next.executionId).commit_id,null);
    assert.equal((await publish()).results.length,2);
    assert.equal(pushCount,1);
  } finally {unblock();}
  const refused = await firstRun;
  assert.match(refused.results[0].error,/rejected the publishing robot credential/);
  assert.equal(f.publisher.row(f.task.executionId).commit_id,firstCommit);
  assert.equal(await f.git(f.remote,'rev-parse','main'),f.input.baseCommit);

  await enqueue(next.executionId);
  const stagedSecond = f.publisher.row(next.executionId);
  const clone = path.join(f.root,'content-repositories/example/books');
  assert.equal(stagedSecond.commit_base,firstCommit);
  assert.deepEqual(JSON.parse(await f.git(clone,'show',stagedSecond.commit_id+':collection.json')).books.map(item=>item.id),
    [f.task.bookId,next.bookId]);
  const external = {id:'bk-external',path:'books/external/book.json'};
  await fs.writeFile(path.join(f.seed,'collection.json'),JSON.stringify({
    schemaVersion:2,bookCount:1,books:[external],
  }));
  await f.git(f.seed,'add','collection.json');
  await f.git(f.seed,'commit','-m','Add unrelated catalogue entry');
  await f.git(f.seed,'push','origin','main');
  rejectCredential=false;
  loseResponse=true;
  const published = await publish();
  assert.deepEqual(published.results.map(result=>result.state),['completed','completed']);
  assert.deepEqual(JSON.parse(await f.git(f.remote,'show','main:collection.json')).books.map(item=>item.id),
    [external.id,f.task.bookId,next.bookId]);
  assert.equal((await publish()).results.length,0);
  assert.equal(pushCount,3);
});

test('the cron adopts an already prepared publication without re-uploading its package',async t=>{
  const f = await fixture(t);
  const old = f.upload();
  const executionId = f.task.executionId;
  assert.ok((await f.publisher.publish(agent,{action:'prepare',executionId},f.config)).push);
  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  const result = await publishQueuedBooks(call,{
    executeGit:async()=>({stdout:'Robot <robot@example.test> 0 +0000'}),
    pushGit:async args=>{await f.git(f.root,...args.map(arg=>arg==='https://github.com/example/books.git'? f.remote : arg));},
  });
  assert.equal(result.results[0].state,'completed');
  assert.equal(result.results[0].publication.packageDigest,old.packageDigest);
  assert.equal(await f.git(f.remote,'rev-parse','main'),result.results[0].publication.commit);
});

test('the cron confirms cancellation of a locally committed request before push',async t=>{
  const f = await fixture(t);
  f.upload();
  const executionId = f.task.executionId;
  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  const enqueued = await call(null,{action:'enqueue',executionId,author:{name:'Robot',email:'robot@example.test'}});
  assert.equal(enqueued.publicationQueued,true);
  assert.ok(f.publisher.row(executionId).commit_id);
  f.store.cancel({id:'user:owner'},f.task.taskId);
  const result = await publishQueuedBooks(call,{pushGit:()=>assert.fail('cancelled request must not push')});
  assert.equal(result.results[0].state,'cancelled',JSON.stringify(result));
  assert.equal(await f.git(f.remote,'rev-parse','main'),f.input.baseCommit);
});

test('authorization without starting Git leaves the request safe to cancel',async t=>{
  const f = await fixture(t);
  f.upload();
  const executionId = f.task.executionId;
  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  await call(null,{action:'enqueue',executionId,author:{name:'Robot',email:'robot@example.test'}});
  const ready = await call(null,{action:'ready',executionId});
  assert.equal((await call(null,{action:'begin',executionId,tree:ready.push.commit})).authorizedCommit,ready.push.commit);
  assert.equal(f.publisher.row(executionId).push_state,'prepared');
  f.store.cancel({id:'user:owner'},f.task.taskId);
  assert.equal((await call(null,{action:'start-push',executionId,tree:ready.push.commit})).authorizedCommit,undefined);
  const {results} = await publishQueuedBooks(call,{pushGit:()=>assert.fail('cancelled request must not push')});
  assert.equal(results[0].state,'cancelled');
  assert.equal(await f.git(f.remote,'rev-parse','main'),f.input.baseCommit);
});

test('a stopped uncertain push does not hold later books in the same repository',async t=>{
  const f = await fixture(t,{kind:'book-proposal'});
  f.upload();
  const next = queueSecondBook(f);
  const executionId = f.task.executionId;
  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  const author = {name:'Robot',email:'robot@example.test'};
  await call(null,{action:'enqueue',executionId,author});
  await call(null,{action:'enqueue',executionId:next.executionId,author});
  const ready = await call(null,{action:'ready',executionId});
  assert.equal(f.publisher.row(next.executionId).commit_base,ready.push.commit);
  assert.equal((await call(null,{action:'start-push',executionId,tree:ready.push.commit})).authorizedCommit,ready.push.commit);
  f.store.cancel({id:'user:owner'},f.task.taskId);
  await call(null,{action:'reconcile',executionId});
  assert.equal(f.service.status(agent,{executionId}).state,'stop_requested');

  const {results} = await publishQueuedBooks(call,{
    pushGit:async args=>{await f.git(f.root,...args.map(arg=>arg==='https://github.com/example/books.git' ? f.remote : arg));},
  });
  assert.equal(results.find(result=>result.executionId===next.executionId).state,'completed');
  assert.equal(f.service.status(agent,{executionId}).state,'cancelled');
  const catalogue=JSON.parse(await f.git(f.remote,'show','main:collection.json'));
  assert.deepEqual(catalogue.books.map(item=>item.id),[next.bookId]);
});

test('an abandoned repository index lock does not block a new publication index',async t=>{
  const f = await fixture(t);
  f.upload();
  const directory = path.join(f.root,'content-repositories/example/books');
  await fs.mkdir(directory,{recursive:true});
  await f.git(directory,'init','--bare');
  const staleLock = path.join(directory,'index.lock');
  await fs.writeFile(staleLock,'abandoned');
  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  const executionId = f.task.executionId;
  const queued = await call(null,{action:'enqueue',executionId,author:{name:'Robot',email:'robot@example.test'}});
  assert.equal(queued.preparationError,undefined);
  assert.ok(f.publisher.row(executionId).commit_id);
  assert.equal(await fs.readFile(staleLock,'utf8'),'abandoned');
});

test('an interrupted publication ref write is recovered without touching other Git locks',async t=>{
  const f = await fixture(t,{kind:'book-proposal'});
  f.upload();
  const next = queueSecondBook(f);
  const clone = path.join(f.root,'content-repositories/example/books');
  await fs.mkdir(clone,{recursive:true});
  await f.git(clone,'init','--bare');
  const stale = path.join(clone,'refs/scriptahub/publications',f.task.executionId+'.lock');
  const unrelated = path.join(clone,'refs/heads/main.lock');
  await fs.mkdir(path.dirname(stale),{recursive:true});
  await fs.writeFile(stale,'interrupted');
  await fs.writeFile(unrelated,'other git lock');

  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  const author = {name:'Robot',email:'robot@example.test'};
  for (const executionId of [f.task.executionId,next.executionId]) {
    const queued = await call(null,{action:'enqueue',executionId,author});
    assert.equal(queued.preparationError,undefined);
    assert.ok(f.publisher.row(executionId).commit_id);
  }
  await assert.rejects(fs.stat(stale),{code:'ENOENT'});
  assert.equal(await fs.readFile(unrelated,'utf8'),'other git lock');
  const {results} = await publishQueuedBooks(call,{pushGit:async args=>{
    await f.git(f.root,...args.map(arg=>arg==='https://github.com/example/books.git' ? f.remote : arg));
  }});
  assert.deepEqual(results.map(item=>item.state),['completed','completed']);
  assert.equal(await fs.readFile(unrelated,'utf8'),'other git lock');
});

test('the cron cannot overwrite a concurrent ordinary push that removes a book',async t=>{
  const f = await fixture(t,{kind:'book-proposal'});
  f.upload();
  const catalogPath = path.join(f.seed,'collection.json');
  const existing = {id:'bk-removed',path:'books/removed/book.json'};
  await fs.writeFile(catalogPath,JSON.stringify({schemaVersion:2,bookCount:1,books:[existing]}));
  await f.git(f.seed,'add','collection.json');
  await f.git(f.seed,'commit','-m','Add an unrelated book');
  await f.git(f.seed,'push','origin','main');
  const call = (_tool,args) => f.publisher.publish(agent,args,f.config);
  const executionId = f.task.executionId;
  await call(null,{action:'enqueue',executionId,author:{name:'Robot',email:'robot@example.test'}});
  const firstCommit = f.publisher.row(executionId).commit_id;
  let deletion;
  const pushGit = async args => {
    assert.ok(args.includes('--no-force'));
    assert.ok(args.includes('--no-mirror'));
    assert.ok(args.includes('--no-follow-tags'));
    assert.equal(args.at(-1),f.publisher.row(executionId).commit_id+':refs/heads/main');
    if (!deletion) {
      await fs.writeFile(catalogPath,JSON.stringify(f.previous));
      await f.git(f.seed,'add','collection.json');
      await f.git(f.seed,'commit','-m','Delete the unrelated book');
      deletion = await f.git(f.seed,'rev-parse','HEAD');
      await f.git(f.seed,'push','origin','main');
    }
    await f.git(f.root,...args.map(arg=>arg==='https://github.com/example/books.git' ? f.remote : arg));
  };
  const failed = await publishQueuedBooks(call,{pushGit});
  assert.equal(failed.results[0].state,'running');
  assert.match(failed.results[0].error,/will be retried/);
  assert.equal(await f.git(f.remote,'rev-parse','main'),deletion);
  const retried = await publishQueuedBooks(call,{pushGit});
  assert.equal(retried.results[0].state,'completed');
  assert.notEqual(retried.results[0].publication.commit,firstCommit);
  assert.equal(await f.git(f.remote,'rev-parse','main^'),deletion);
  assert.deepEqual(JSON.parse(await f.git(f.remote,'show','main:collection.json')).books.map(item=>item.id),[f.task.bookId]);
});

test('a prompt-based book publishes its declared PDF download alongside HTML', async t => {
  const f = await fixture(t, { kind: 'book-proposal' });
  const target = publicationTarget(f.input.catalogue, f.input.branch);
  const manifest = { taskType:f.task.type, bookId:f.task.bookId, sourceHashes:[] };
  assert.equal([...f.files.keys()].some(name=>/\.(pdf|docx)$/i.test(name)),false);
  const withPdf=new Map(f.files);withPdf.set('books/extra.pdf',Buffer.from('%PDF-1.7'));
  assert.throws(()=>checkPublicationPackage(manifest,target,withPdf,f.previous),/only their declared download PDFs/);
  const invalid=new Map(f.files);invalid.delete([...invalid.keys()].find(name=>name.endsWith('/full.html')));
  assert.throws(()=>checkPublicationPackage(manifest,target,invalid,f.previous),/resource|full HTML/);
  assert.throws(() => checkPublicationPackage({...manifest,sourceHashes:['0'.repeat(64)]},target,f.files,f.previous),/uploaded source/);
  const {collection,document} = readBook(f.files);
  const pdf = 'en/book.pdf';
  document.metadata.editions.en.pdf = pdf;
  putResource(f.files,document,pdf,Buffer.from('%PDF-1.7\n'));
  writeBook(f.files,collection,document);
  f.input.files=[...f.files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}));
  f.input.validation.requirePdf=true;
  f.upload();
  const result = await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(result.state,'completed');
  assert.equal(f.pushes(),1);
  assert.equal(await f.git(f.remote,'show','main:'+f.directory+'/'+pdf),'%PDF-1.7');
  assert.equal(await f.git(f.remote,'show','-s','--format=%an <%ae>',result.publication.commit),'Publishing robot <robot@example.test>');
});

test('only the owning executor can register a successful validated package for an authorized catalogue', async t => {
  const f = await fixture(t), {publisher,input,config} = f;
  assert.throws(() => publisher.prepare('agent:test/other',input,config),/not found/);
  assert.throws(() => publisher.prepare(agent,{...input,catalogue:'https://github.com/other/books/blob/main/collection.json'},config),/outside/);
  assert.throws(() => publisher.prepare(agent,{...input,validation:{...input.validation,executionId:'wrong'}},config),/independent/);
  assert.throws(() => publisher.prepare(agent,{...input,validation:{...input.validation,audit:{autoCorrect:true,status:'passed',errorFindings:0}}},config),/independent/);
  for (const name of ['../escape','books/.git/config','/absolute','books/x\\y','books/%2e%2e/file']) {
    assert.throws(() => publisher.prepare(agent,{...input,files:[{...input.files[0],path:name},...input.files.slice(1)]},config),/file path/);
  }
  publisher.prepare(agent,input,config);
  assert.throws(() => publisher.prepare(agent,{...input,baseCommit:'a'.repeat(40)},config),/different package/);
});

test('a fork requires its own PDF even when the approval omits requirePdf',async t=>{
  const f = await fixture(t,{kind:'book-proposal'});
  const source = {bookId:'bk-source',edition:'edition-1',language:'en',title:'Original',license:'CC0-1.0'};
  const manifest = {taskType:'scriptahub.fork',bookId:f.task.bookId,source,sourceHashes:[sha256('Original source HTML')]};
  const target = publicationTarget(f.input.catalogue,f.input.branch);
  const {collection,document} = readBook(f.files);
  document.provenance = {fork:source};
  writeBook(f.files,collection,document);
  assert.throws(()=>checkPublicationPackage(manifest,target,f.files,f.previous),/Missing download PDF for en/);
  const pdf = 'en/book.pdf';
  document.metadata.editions.en.pdf = pdf;
  putResource(f.files,document,pdf,Buffer.from('%PDF-1.7\nDerived book'));
  writeBook(f.files,collection,document);
  assert.doesNotThrow(()=>checkPublicationPackage(manifest,target,f.files,f.previous));
});

function readBook(files) {
  const collection = JSON.parse(files.get('collection.json'));
  return {collection,document:JSON.parse(files.get(collection.books[0].path))};
}

function writeBook(files, collection, document) {
  const book = collection.books.find(item=>item.id===document.id);
  const bytes = Buffer.from(JSON.stringify(document));
  book.sha256 = sha256(bytes);
  files.set(book.path,bytes);
  files.set('collection.json',Buffer.from(JSON.stringify(collection)));
}

function putResource(files, document, alias, bytes) {
  const name = document.contentDirectory+'/'+alias;
  document.resources[alias] = name;
  (document.resourceChecksums ??= {})[name] = sha256(bytes);
  files.set(name,bytes);
}

function stageRevision(files, {discardHistory = false, cover} = {}) {
  const {collection,document} = readBook(files);
  const {metadata,history,contentDirectory:directory} = document;
  const id = 'edition-2', base = 'editions/' + id + '/en/';
  const fullContent = base+'full.html', pdf = base+'book.pdf', filename = base+(cover?'cover.png':'cover.svg');
  const html = Buffer.from('<p>Approved revised manuscript</p>');
  const download = Buffer.from('%PDF-1.7\nRevised manuscript');
  metadata.currentEdition = history.currentEdition = id;
  metadata.editions.en = {...metadata.editions.en,fullContent,pdf};
  metadata.coverUrl = metadata.thumbnailUrl = {en:filename};
  if (discardHistory) history.editions = [];
  history.editions.push({id,readers:{en:{fullContent}},pdf:{en:pdf},covers:{en:filename}});
  putResource(files,document,filename,cover || Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  putResource(files,document,fullContent,html);
  putResource(files,document,pdf,download);
  writeBook(files,collection,document);
  return {directory,pdfExports:{en:{sourceSha256:sha256(html),sha256:sha256(download),...(cover && {coverSha256:sha256(cover)})}}};
}

test('an edit package requires edition regression evidence, while existing findings can remain warnings',async t=>{
  const f=await fixture(t);
  f.store.submit(sealRecord({id:crypto.randomUUID(),owner:'user:owner',contact:{email:'owner@example.test'},createdAt:new Date().toISOString(),files:[],metadata:{kind:'edit',bookId:f.task.bookId,language:'en',values:{baseRevision:String(f.store.book(f.task.bookId).revision),annotations:JSON.stringify([{id:'table',quote:'Text',start:0,end:4,kind:'Editorial structure',feedback:'Render as a table',edition:'edition-1',language:'en'}])}}}));
  f.store.cancel({id:'user:owner'},f.task.taskId);f.service.finish(agent,{executionId:f.task.executionId,state:'cancelled'});
  f.store.submitEdition({id:'user:owner'},f.task.bookId,crypto.randomUUID());
  const task=f.service.claim(agent,{runId:'edit-publication',taskType:'edit'}).task;
  const input={...f.input,executionId:task.executionId,validation:{...f.input.validation,executionId:task.executionId,runId:task.runId,bookId:task.bookId}};
  assert.throws(()=>f.publisher.prepare(agent,input,f.config),/layout regression/);
  input.validation.audit={...input.validation.audit,scope:'edition_layout_regression',existingFindings:12};
  assert.throws(()=>f.publisher.prepare(agent,input,f.config),/evidence for every language PDF/);
  Object.assign(input.validation,{requirePdf:true,pdfExports:{en:{sourceSha256:'a'.repeat(64),sha256:'b'.repeat(64)}}});
  assert.equal(f.publisher.prepare(agent,input,f.config).executionId,task.executionId);
});

test('uploads are contiguous, bounded and idempotent, and the service checks actual bytes', async t => {
  const {publisher,input,config,files,task} = await fixture(t);
  publisher.prepare(agent,input,config);
  const [file,bytes] = [...files][0], data = bytes.toString('base64'), executionId = task.executionId;
  assert.throws(() => publisher.upload(agent,{executionId,file,offset:1,data}),/size|offset/);
  publisher.upload(agent,{executionId,file,offset:0,data});
  publisher.upload(agent,{executionId,file,offset:0,data});
  assert.throws(() => publisher.upload(agent,{executionId,file,offset:0,data:Buffer.alloc(bytes.length).toString('base64')}),/Conflicting/);
  await assert.rejects(publisher.publish(agent,{executionId},config),/checksum mismatch/);
});

test('real Git publication confirms the remote before completion and retries do not push twice', async t => {
  const f = await fixture(t); f.upload();
  assert.throws(() => f.service.finish(agent,{executionId:f.task.executionId,state:'completed',result:'I pushed it'}),/Only ScriptaHub/);
  const result = await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(result.state,'completed'); assert.match(result.publication.commit,/^[a-f0-9]{40}$/);
  assert.equal(await f.git(f.remote,'rev-parse','refs/heads/main'),result.publication.commit);
  assert.equal(f.pushes(),1);
  assert.deepEqual(await f.publisher.publish(agent,{executionId:f.task.executionId},f.config),result);
  assert.equal(f.pushes(),1);
  assert.equal(JSON.stringify(result).includes('test-only-secret'),false);
});

async function concurrentBook(f, id = 'bk-another') {
  await f.git(f.seed,'fetch','origin','main');
  await f.git(f.seed,'merge','--ff-only','origin/main');
  const collectionPath = path.join(f.seed,'collection.json');
  const collection = JSON.parse(await fs.readFile(collectionPath,'utf8'));
  collection.books.push({id,path:'books/another/book.json',sha256:'1'.repeat(64)});
  collection.bookCount = collection.books.length;
  await fs.writeFile(collectionPath,JSON.stringify(collection));
  await f.git(f.seed,'add','collection.json');
  await f.git(f.seed,'commit','-m','Publish another book');
  await f.git(f.seed,'push','origin','main');
}

async function resume(f, executionId = f.task.executionId) {
  f.store.db.prepare('UPDATE task_publications SET retry_at=0 WHERE execution_id=?').run(executionId);
  await f.publisher.resume(async () => f.config, message => assert.fail(message));
  const status = f.service.status(agent,{executionId});
  return status.state === 'running' ? f.publisher.publish(agent,{executionId},f.config) : status;
}

test('a newer remote catalogue keeps other books when publishing the validated book', async t => {
  const f = await fixture(t); f.upload();
  await concurrentBook(f);
  const result = await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(result.state,'completed');
  const catalogue = JSON.parse(await f.git(f.remote,'show','main:collection.json'));
  assert.deepEqual(catalogue.books.map(book => book.id),['bk-another',f.task.bookId]);
  assert.equal(catalogue.bookCount,2);
});

test('a non-fast-forward rejection is resumed from the current branch without reuploading', async t => {
  const f = await fixture(t); f.upload();
  f.before(async ([command]) => {
    if (command === 'push' && f.pushes() <= 4) await concurrentBook(f,'bk-concurrent-' + f.pushes());
  });
  const pending = await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(pending.publicationPending,true);
  assert.equal(f.publisher.row(f.task.executionId).commit_id,null);
  assert.throws(() => f.service.finish(agent,{executionId:f.task.executionId,state:'failed',error:'Premature finish'}),/reconciled/);
  for (let i = 0; i < 3; i++) assert.equal((await resume(f)).publicationPending,true);
  const completed = await resume(f);
  assert.equal(completed.state,'completed');
  assert.match(completed.publication.commit,/^[a-f0-9]{40}$/);
  const catalogue = JSON.parse(await f.git(f.remote,'show','main:collection.json'));
  assert.deepEqual(catalogue.books.map(book => book.id),['bk-concurrent-1','bk-concurrent-2','bk-concurrent-3','bk-concurrent-4',f.task.bookId]);
  assert.equal(f.pushes(),5);
});

test('a stop before push finishes the deferred publication as cancelled', async t => {
  const f = await fixture(t); f.upload();
  f.after(async ([command]) => {
    if (command === 'write-tree') {
      f.after(null);
      await concurrentBook(f);
    }
  });
  assert.equal((await f.publisher.publish(agent,{executionId:f.task.executionId},f.config)).publicationPending,true);
  assert.equal(f.pushes(),0);
  f.store.cancel({id:'user:owner'},f.submitted.task.id);
  assert.equal((await resume(f)).state,'cancelled');
  assert.equal(f.pushes(),0);
  await assert.rejects(fs.access(path.join(f.service.dataDir,catalogueRefreshFile)),{code:'ENOENT'});
});

test('an unreadable remote defers reconciliation and an ancestor receipt completes without another push', async t => {
  const f = await fixture(t); f.upload();
  let unreachable = false;
  f.before(([command]) => {
    if (unreachable && command === 'ls-remote') throw Object.assign(new Error('Remote unavailable'),{status:502});
  });
  f.after(async ([command]) => {
    if (command === 'push') {
      unreachable = true;
      await concurrentBook(f);
    }
  });
  const pending = await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(pending.publicationPending,true);
  assert.equal(f.publisher.row(f.task.executionId).push_state,'attempting');
  assert.throws(() => f.service.finish(agent,{executionId:f.task.executionId,state:'failed',error:'Guessing failure'}),/reconciled/);
  unreachable = false;
  const result = await resume(f);
  assert.equal(result.state,'completed');
  assert.equal(f.pushes(),1);
  await f.git(f.remote,'merge-base','--is-ancestor',f.publisher.row(f.task.executionId).commit_id,'main');
});

test('publications to the same repo and branch take the same lease across different catalogue URLs', async t => {
  const f = await fixture(t); f.upload();
  const other = f.store.submit(sealRecord({id:crypto.randomUUID(),owner:'user:owner',createdAt:new Date().toISOString(),
    contact:{email:'owner@example.test'},metadata:{kind:'manuscript',language:'en',values:{}},files:f.task.files.map(file => ({
      name:crypto.randomUUID()+'.pdf',originalName:file.originalName,sha256:file.sha256
    }))}));
  const {task} = f.service.claim(agent,{runId:'another-book',taskId:other.task.id,taskType:'manuscript'});
  f.service.saveModeration(task.executionId,'submission');
  const replace = value => value.replaceAll(f.task.bookId,task.bookId);
  const nextFiles = new Map([...f.files].map(([name,bytes])=>[replace(name),Buffer.from(replace(bytes.toString()))]));
  const next = readBook(nextFiles);
  writeBook(nextFiles,next.collection,next.document);
  const files = [...nextFiles];
  const catalogue = 'https://raw.githubusercontent.com/EXAMPLE/BOOKS/main/collection.json';
  f.config.repositories.push(catalogue);
  f.publisher.prepare(agent,{...f.input,catalogue,executionId:task.executionId,
    files:files.map(([name,bytes]) => ({path:name,size:bytes.length,sha256:sha256(bytes)})),
    validation:{...f.input.validation,executionId:task.executionId,bookId:task.bookId,runId:task.runId}},f.config);
  for (const [file,bytes] of files) f.publisher.upload(agent,{executionId:task.executionId,file,offset:0,data:bytes.toString('base64')});
  let start, release;
  const started = new Promise(resolve => { start = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  f.before(async ([command]) => { if (command === 'write-tree' && f.pushes() === 0) { start(); await blocked; } });
  const first = f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  await started;
  try {
    assert.equal((await f.publisher.publish(agent,{executionId:task.executionId},f.config)).publicationPending,true);
    assert.equal(f.pushes(),0);
  } finally { release(); await first; }
  assert.equal((await resume(f,task.executionId)).state,'completed');
  assert.equal(f.pushes(),2);
});

test('a durable receipt can complete the task after the publisher response was lost', async t => {
  const f = await fixture(t); f.upload();
  const original = f.publisher.complete;
  f.publisher.complete = () => { throw new Error('Response lost after receipt persistence'); };
  await assert.rejects(f.publisher.publish(agent,{executionId:f.task.executionId},f.config),/Response lost/);
  assert.equal(f.service.status(agent,{executionId:f.task.executionId}).state,'running');
  assert.throws(() => f.service.finish(agent,{executionId:f.task.executionId,state:'failed',error:'Guessing failure'}),/reconciled/);
  f.publisher.complete = original;
  assert.equal((await f.publisher.publish(agent,{executionId:f.task.executionId},f.config)).state,'completed');
  assert.equal(f.pushes(),1);
});

test('a conflicting change to the current book restores a paid edition before retry', async t => {
  const f = await fixture(t,{manageApprovals:true});
  f.upload();
  await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  await f.git(f.seed,'fetch','origin','main');
  await f.git(f.seed,'merge','--ff-only','origin/main');
  const baseCommit = await f.git(f.seed,'rev-parse','HEAD');
  const user = {id:'user:owner'};
  f.store.submit(sealRecord({id:crypto.randomUUID(),owner:user.id,contact:{email:'owner@example.test'},createdAt:new Date().toISOString(),files:[],
    metadata:{kind:'edit',bookId:f.task.bookId,language:'en',values:{feedback:'Correct the closing paragraph'}}}));
  const request = f.store.submitEdition(user,f.task.bookId,crypto.randomUUID(),8);
  const {advanceCycles} = await import('../cycle-worker.mjs');
  const operations = [], notices = [];
  const options = {
    apply: async (_row, operation, amount) => { operations.push([operation,amount]); return {}; },
    send: async notice => { notices.push(notice.subject); return {providerMessageId:'mail'}; },
  };
  await advanceCycles(f.store,options);
  const {task} = f.service.claim(agent,{runId:'paid-edition',taskType:'edit'});
  const files = new Map(f.files);
  const {directory,pdfExports} = stageRevision(files);
  f.publisher.prepare(agent,{...f.input,executionId:task.executionId,baseCommit,
    files:[...files].map(([path,bytes]) => ({path,size:bytes.length,sha256:sha256(bytes)})),
    validation:{...f.input.validation,executionId:task.executionId,runId:task.runId,
      requirePdf:true,pdfExports,
      audit:{...f.input.validation.audit,scope:'edition_layout_regression'}}},f.config);
  for (const [file,bytes] of files) f.publisher.upload(agent,{executionId:task.executionId,file,offset:0,data:bytes.toString('base64')});
  f.before(async ([command]) => {
    if (command !== 'push') return;
    f.before(null);
    const external = directory + '/en/full.html';
    await fs.writeFile(path.join(f.seed,external),'<p>Externally corrected</p>');
    await f.git(f.seed,'add',external);
    await f.git(f.seed,'commit','-m','Externally edit this book');
    await f.git(f.seed,'push','origin','main');
  });
  assert.equal((await f.publisher.publish(agent,{executionId:task.executionId},f.config)).publicationPending,true);
  assert.equal(f.publisher.row(task.executionId).commit_id,null);
  const failed = await resume(f,task.executionId);
  assert.equal(failed.state,'failed');
  assert.match(failed.taskError,/current book or a resource/);
  assert.equal(await f.git(f.remote,'show','main:' + directory + '/en/full.html'),'<p>Externally corrected</p>');
  assert.throws(() => f.store.transaction(() => f.store.cycles.retry(user,request.id,1)),/once the previous attempt/);
  await advanceCycles(f.store,options);
  assert.equal(f.store.cycles.read(request.id).phase,'restoring');
  assert.throws(() => f.store.transaction(() => f.store.cycles.retry(user,request.id,1)),/once the previous attempt/);
  await advanceCycles(f.store,options);
  await advanceCycles(f.store,options);
  assert.deepEqual(operations,[['debit',8],['refund',8]]);
  assert.equal(notices.filter(subject => subject.endsWith('Request restored')).length,1);
  assert.notEqual(f.store.transaction(() => f.store.cycles.retry(user,request.id,1)).taskId,task.taskId);
});

test('a DOCX manuscript publishes only its verified conversion as a download PDF', async t => {
  const f = await fixture(t, {wordSource: Buffer.from('Uploaded DOCX bytes'), approvePackage:false});
  const execution = f.task.executionId;
  const pdfPath = f.directory + '/en/book.pdf';
  const pdfSha256 = sha256(f.files.get(pdfPath));
  const prepare = () => f.publisher.prepare(agent, f.input, f.config);
  assert.throws(prepare, /verified manuscript PDF/);

  const cwd = '/workspace/book', prefix = 'tasks/' + f.task.taskId + '/';
  const request = {skill:'doc2pdf', virtualCwd:cwd,
    args:['convert', prefix+'source.docx', '--output='+cwd+'/'+prefix+'converted.pdf']};
  const sourceSha256 = f.task.files[0].sha256;
  const evidence = wordConversion(request, f.task.taskId, [{path:'source.docx',sha256:sourceSha256}],
    [{path:'converted.pdf', sha256:pdfSha256}]);
  assert.deepEqual(evidence, {sourceSha256,pdfSha256});
  assert.equal(wordConversion(request, f.task.taskId, [], [{path:'converted.pdf',sha256:pdfSha256}]), null);
  new ProcessingStore(f.service);
  const insert = f.store.db.prepare(`INSERT INTO task_processing_jobs
    (execution_id,job_id,executor_agent_id,request,digest,state,runtime_id,exit_code,created_at,updated_at,manuscript_conversion)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  const addJob = (id, state, conversion) => insert.run(execution,id,agent,JSON.stringify(request),id,state,
    'runtime',state==='succeeded'?0:1,'now','now',JSON.stringify(conversion));
  addJob('failed','failed',evidence);
  addJob('unrelated','succeeded',{...evidence,sourceSha256:'0'.repeat(64)});
  assert.throws(prepare, /verified manuscript PDF/);
  addJob('converted','succeeded',evidence);
  prepare();

  assert.ok([...f.files.keys()].every(name => !name.endsWith('.docx')));
  const manifest = JSON.parse(f.publisher.row(execution).manifest);
  const target = publicationTarget(f.input.catalogue, 'main');
  assert.deepEqual(manifest.verifiedPdfHashes,[pdfSha256]);
  checkPublicationPackage(manifest,target,f.files,f.previous);
  assert.throws(() => checkPublicationPackage({...manifest,verifiedPdfHashes:['0'.repeat(64)]},target,f.files,f.previous),
    /verified source manuscript PDF/);
});

test('scope checks refuse other books, unrelated files and a missing original manuscript', async t => {
  const f = await fixture(t); const target = publicationTarget(f.input.catalogue,'main');
  const manifest = {...f.input,bookId:f.task.bookId,sourceHashes:f.task.files.map(file => file.sha256)};
  checkPublicationPackage(manifest,target,f.files,f.previous);
  assert.throws(() => checkPublicationPackage(manifest,target,new Map([...f.files,['admin/settings.json',Buffer.from('{}')]]),f.previous),/outside the claimed book/);
  assert.throws(() => checkPublicationPackage({...manifest,sourceHashes:['0'.repeat(64)]},target,f.files,f.previous),/source manuscript/);
  assert.throws(() => publicationTarget('https://user:secret@github.com/example/books/blob/main/collection.json','main'),/Unsupported/);
});


test('a lost push response is reconciled against the real remote without a duplicate push', async t => {
  const f = await fixture(t); f.upload(); f.loseNextPushResponse();
  const signal = path.join(f.service.dataDir,catalogueRefreshFile);
  f.after(async ([command]) => {
    if (command === 'push') await assert.rejects(fs.access(signal),{code:'ENOENT'});
  });
  const result = await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(result.state,'completed');
  assert.equal(f.pushes(),1);
  assert.equal(await f.git(f.remote,'rev-parse','refs/heads/main'),result.publication.commit);
  assert.deepEqual(JSON.parse(await fs.readFile(signal,'utf8')),{commit:result.publication.commit});
  const {ino} = await fs.stat(signal);
  const replay = await f.publisher.publish(agent,{executionId:f.task.executionId,action:'confirm'},f.config);
  assert.deepEqual(replay.publication,result.publication);
  assert.equal((await fs.stat(signal)).ino,ino);
});

test('a durable Git receipt retries the catalogue signal after a write failure without pushing again', async t => {
  const f = await fixture(t); f.upload();
  const signal = path.join(f.service.dataDir,catalogueRefreshFile);
  await fs.mkdir(signal);

  // The robot has already pushed, but the refresh signal cannot replace a directory.
  const interrupted = await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(interrupted.state,'running');
  assert.equal(interrupted.publicationPending,true);
  assert.equal(f.pushes(),1);
  const receipt = JSON.parse(f.publisher.row(f.task.executionId).receipt);
  assert.equal(await f.git(f.remote,'rev-parse','main'),receipt.commit);

  await fs.rmdir(signal);
  await f.publisher.resume(() => assert.fail('A confirmed receipt needs no repository configuration'), assert.fail);
  assert.equal(f.service.status(agent,{executionId:f.task.executionId}).state,'completed');
  assert.deepEqual(JSON.parse(await fs.readFile(signal,'utf8')),{commit:receipt.commit});
  assert.equal(f.pushes(),1);
});

test('a successful push remains completed when a stop request arrives before receipt finalization', async t => {
  const f = await fixture(t); f.upload();
  const complete = f.publisher.complete.bind(f.publisher);
  f.publisher.complete = (...args) => {
    f.store.cancel({id:'user:owner'},f.submitted.task.id);
    f.service.reconcileStops(message=>assert.fail(message));
    assert.equal(f.service.status(agent,{executionId:f.task.executionId}).state,'stop_requested');
    return complete(...args);
  };
  assert.equal((await f.publisher.publish(agent,{executionId:f.task.executionId},f.config)).state,'completed');
});


test('schema 2 submits content metadata and its exact mapped resources without schema conversion', async t => {
  const f = await fixture(t), id = f.task.bookId, directory = 'books/converted-book';
  const source = f.files.get(f.directory + '/en/book.pdf');
  const document = {schemaVersion:2,id,contentDirectory:directory,
    metadata:{id,editions:{en:{book:'en/book.html',pdf:'en/book.pdf',fullContent:'en/full.html'}}},
    history:{bookId:id,editions:[]},resources:{'en/book.pdf':directory+'/en/book.pdf','en/full.html':directory+'/en/full.html'}};
  const metadata = Buffer.from(JSON.stringify(document));
  f.files.clear();
  f.files.set('collection.json',Buffer.from(JSON.stringify({schemaVersion:2,bookCount:1,books:[{id,path:directory+'/book.json',sha256:sha256(metadata)}]})));
  f.files.set(directory+'/book.json',metadata); f.files.set(directory+'/en/book.pdf',source); f.files.set(directory+'/en/full.html',Buffer.from('<p>Original manuscript</p>'));
  f.input.files = [...f.files].map(([path,bytes]) => ({path,size:bytes.length,sha256:sha256(bytes)}));
  f.upload();
  assert.equal((await f.publisher.publish(agent,{executionId:f.task.executionId},f.config)).state,'completed');
});

test('publication rejects keyword metadata that would prevent a catalogue refresh', async t => {
  const f = await fixture(t);
  const {collection, document} = readBook(f.files);
  const target = publicationTarget(f.input.catalogue, 'main');
  const manifest = {taskType:f.task.type,bookId:f.task.bookId,sourceHashes:f.task.files.map(file=>file.sha256)};
  document.metadata.keywordIds = ['term:garden','term:plants'];
  document.metadata.keywords = {en:['Garden']};
  writeBook(f.files,collection,document);
  assert.throws(() => checkPublicationPackage(manifest,target,f.files,f.previous), /Invalid keyword catalogue/);
  document.metadata.keywords = {ro:['Grădină','Plante']};
  writeBook(f.files,collection,document);
  assert.doesNotThrow(() => checkPublicationPackage(manifest,target,f.files,f.previous));
});

test('publication refuses a schema 1 destination before Git publication', async t => {
  const f = await fixture(t);
  const manifest = {taskType:f.task.type,bookId:f.task.bookId,sourceHashes:f.task.files.map(file=>file.sha256)};
  assert.throws(() => checkPublicationPackage(manifest,publicationTarget(f.input.catalogue,'main'),f.files,
    {...f.previous,schemaVersion:1}), /requires catalogue schema 2/);
});

test('catalogue branch resolution cannot redirect publication to a shorter matching branch', () => {
  const url = 'https://github.com/example/books/blob/content/stable/collection.json';
  const refs = 'a'.repeat(40)+'\trefs/heads/content\n'+'b'.repeat(40)+'\trefs/heads/content/stable';
  assert.throws(() => verifyCatalogueBranch(url,'content',refs),/does not match/);
  verifyCatalogueBranch(url,'content/stable',refs);
});

test('edit publication changes only its existing book and keeps its content location', async t => {
  const f = await fixture(t);
  const {collection,document} = readBook(f.files);
  const manifest = {taskType:'scriptahub.edit',bookId:f.task.bookId,sourceHashes:[]};
  const target = publicationTarget(f.input.catalogue,'main');
  assert.throws(()=>checkPublicationPackage(manifest,target,f.files,collection,document),/distinct new edition/);
  assert.throws(()=>checkPublicationPackage({...manifest,taskType:'scriptahub.manuscript'},target,f.files,collection),/already exists/);
  assert.throws(()=>checkPublicationPackage(manifest,target,f.files,f.previous),/must already exist/);
  const moved = new Map(f.files);
  moved.set('collection.json',Buffer.from(JSON.stringify({...collection,books:[{...collection.books[0],path:'books/another/book.json'}]})));
  assert.throws(()=>checkPublicationPackage(manifest,target,moved,collection),/cannot relocate/);
});

test('a schema 2 edition binds its versioned download and cover to its reader and history', () => {
  const id = 'bk-edited', folder = 'books/example', edition = 'edition-2';
  const reader = 'editions/' + edition + '/ro/full.html', pdf = 'editions/' + edition + '/ro/book.pdf';
  const cover = 'editions/' + edition + '/ro/cover.png';
  const book = {id,path:folder+'/book.json'};
  const previous = {schemaVersion:2,bookCount:1,books:[book]};
  const before = {schemaVersion:2,id,contentDirectory:folder,
    metadata:{id,currentEdition:'edition-1',editions:{ro:{book:'ro/book.html',fullContent:'ro/full.html'},fr:{book:'fr/book.html'}}},
    history:{bookId:id,currentEdition:'edition-1',editions:[{id:'edition-1',readers:{ro:{fullContent:'ro/full.html'}}}]},
    resources:{'ro/full.html':folder+'/ro/full.html','fr/cover.png':folder+'/fr/cover.png'}};
  const bytes = new Map([
    [folder+'/ro/full.html',Buffer.from('<p>Original</p>')],
    [folder+'/'+reader,Buffer.from('<p>Revised</p>')],
    [folder+'/'+pdf,Buffer.from('%PDF-1.7\nRevised')],
    [folder+'/'+cover,Buffer.from('cover image')],
    [folder+'/fr/cover.png',Buffer.from('published French cover')],
  ]);
  const document = {...before,
    metadata:{...before.metadata,currentEdition:edition,editions:{...before.metadata.editions,ro:{book:'ro/book.html',fullContent:reader,pdf}},
      coverUrl:{ro:cover,fr:'fr/cover.png'},thumbnailUrl:{ro:cover}},
    history:{...before.history,currentEdition:edition,editions:[...before.history.editions,
      {id:edition,readers:{ro:{fullContent:reader}},pdf:{ro:pdf},covers:{ro:cover}}]},
    resources:{...before.resources,...Object.fromEntries([reader,pdf,cover].map(name=>[name,folder+'/'+name]))}};
  const metadata = Buffer.from(JSON.stringify(document));
  bytes.set(book.path,metadata);
  bytes.set('collection.json',Buffer.from(JSON.stringify({...previous,books:[{...book,sha256:sha256(metadata)}]})));
  const proof = {sourceSha256:sha256(bytes.get(folder+'/'+reader)),sha256:sha256(bytes.get(folder+'/'+pdf)),coverSha256:sha256(bytes.get(folder+'/'+cover))};
  const manifest = {taskType:'scriptahub.edit',bookId:id,coverRequired:true,coverSourceHash:proof.coverSha256,
    validation:{requirePdf:true,pdfExports:{ro:proof}}};
  const target = {collection:'collection.json',root:''};
  assert.doesNotThrow(()=>checkPublicationPackage(manifest,target,bytes,previous,before));
  const generated = {...manifest,coverSourceHash:undefined,editionCoverMode:'generate'};
  assert.doesNotThrow(()=>checkPublicationPackage(generated,target,bytes,previous,before));
  const wrongCover = {...generated,validation:{...generated.validation,pdfExports:{ro:{...proof,coverSha256:'0'.repeat(64)}}}};
  assert.throws(()=>checkPublicationPackage(wrongCover,target,bytes,previous,before),/match the approved cover/);
  bytes.set(folder+'/'+pdf,Buffer.from('%PDF-1.7\nOld content'));
  assert.throws(()=>checkPublicationPackage(manifest,target,bytes,previous,before),/new PDF exported from its current HTML/);

  const oldPdf = 'ro/book.pdf', oldCover = 'ro/cover.png';
  Object.assign(before.metadata.editions.ro,{pdf:oldPdf});
  before.metadata.coverUrl = {ro:oldCover};
  before.resources[oldPdf] = folder+'/'+oldPdf;
  before.resources[oldCover] = folder+'/'+oldCover;
  Object.assign(document.resources,before.resources);
  bytes.set(folder+'/'+reader,bytes.get(folder+'/ro/full.html'));
  bytes.set(folder+'/'+oldPdf,bytes.get(folder+'/'+pdf));
  bytes.set(folder+'/'+oldCover,bytes.get(folder+'/'+cover));
  const reusedMetadata = Buffer.from(JSON.stringify(document));
  bytes.set(book.path,reusedMetadata);
  bytes.set('collection.json',Buffer.from(JSON.stringify({...previous,books:[{...book,sha256:sha256(reusedMetadata)}]})));
  const unchanged = new Map(Object.values(before.resources).map(name=>[name,gitObjectId('blob',bytes.get(name))]));
  const reuse = {...manifest,coverSourceHash:undefined,validation:{requirePdf:true,pdfExports:{ro:{
    reused:true,sourceSha256:sha256(bytes.get(folder+'/'+reader)),sha256:sha256(bytes.get(folder+'/'+pdf)),
  }}}};
  assert.throws(()=>checkPublicationPackage(reuse,target,bytes,previous,before,unchanged),/PDF reuse requires the original PDF, reader and cover/);
  document.metadata.editions.ro.pdf = oldPdf;
  document.history.editions.at(-1).pdf.ro = oldPdf;
  delete document.resources[pdf];
  bytes.delete(folder+'/'+pdf);
  const linkedMetadata = Buffer.from(JSON.stringify(document));
  bytes.set(book.path,linkedMetadata);
  bytes.set('collection.json',Buffer.from(JSON.stringify({...previous,books:[{...book,sha256:sha256(linkedMetadata)}]})));
  assert.doesNotThrow(()=>checkPublicationPackage(reuse,target,bytes,previous,before,unchanged));
  assert.throws(()=>checkPublicationPackage(reuse,target,bytes,previous,before),/PDF reuse requires the original PDF, reader and cover/);
  unchanged.set(folder+'/'+oldCover,'0'.repeat(40));
  assert.throws(()=>checkPublicationPackage(reuse,target,bytes,previous,before,unchanged),/PDF reuse requires the original PDF, reader and cover/);
});

for (const discardHistory of [true,false]) test(`real Git edition publication ${discardHistory?'rejects lost history before push':'preserves previous editions and resources'}`,async t=>{
  const f=await fixture(t);f.upload();await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  const baseline=await f.git(f.remote,'rev-parse','main');
  const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=','base64');
  f.store.submit(sealRecord({id:crypto.randomUUID(),owner:'user:owner',createdAt:new Date().toISOString(),contact:{email:'owner@example.test'},
    metadata:{kind:'edit',bookId:f.task.bookId,language:'en',values:{instructions:'Improve the approved passage',coverMode:'upload'}},
    files:[{role:'cover',name:crypto.randomUUID()+'.png',originalName:'edition-cover.png',sha256:sha256(cover)}]}));
  f.store.submitEdition({id:'user:owner'},f.task.bookId,crypto.randomUUID());
  const task=f.service.claim(agent,{runId:'history-edition',taskType:'edit'}).task;
  const files = new Map(f.files);
  const {directory,pdfExports} = stageRevision(files,{discardHistory,cover});
  const input={...f.input,executionId:task.executionId,baseCommit:baseline,
    files:[...files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)})),
    validation:{...f.input.validation,executionId:task.executionId,runId:task.runId,requirePdf:true,pdfExports,audit:{...f.input.validation.audit,scope:'edition_layout_regression'}}};
  f.publisher.prepare(agent,input,f.config);
  for(const [file,bytes]of files)f.publisher.upload(agent,{executionId:task.executionId,file,offset:0,data:bytes.toString('base64')});
  if(discardHistory){
    await assert.rejects(f.publisher.publish(agent,{executionId:task.executionId},f.config),/cannot remove or rewrite a previous edition/);
    assert.equal(f.pushes(),1);assert.equal(await f.git(f.remote,'rev-parse','main'),baseline);
    assert.equal(f.service.status(agent,{executionId:task.executionId}).state,'running');
  }else{
    await f.publisher.publish(agent,{executionId:task.executionId},f.config);assert.equal(f.pushes(),2);
    const stored=JSON.parse(await f.git(f.remote,'show','main:'+directory+'/book.json')).history;
    assert.deepEqual(stored.editions.map(e=>e.id),['edition-1','edition-2']);
    assert.equal(stored.editions[1].pdf.en,'editions/edition-2/en/book.pdf');
    assert.equal(stored.editions[1].covers.en,'editions/edition-2/en/cover.png');
    assert.equal(await f.git(f.remote,'show','main:'+directory+'/en/full.html'),'<p>Original manuscript</p>');
    assert.equal(f.service.status(agent,{executionId:task.executionId}).state,'completed');
  }
});


test('real Git publication keeps the original download path when an edition PDF is reused',async t=>{
  const f = await fixture(t);
  const {collection,document} = readBook(f.files);
  const directory = document.contentDirectory;
  const cover = 'en/cover.svg', pdf = 'en/book.pdf', reader = 'en/full.html';
  document.metadata.coverUrl = document.metadata.thumbnailUrl = {en:cover};
  putResource(f.files,document,cover,Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  writeBook(f.files,collection,document);
  const inventory = files => [...files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}));
  f.input.files = inventory(f.files);
  f.upload();
  await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  const baseline = await f.git(f.remote,'rev-parse','main');

  f.store.submit(sealRecord({id:crypto.randomUUID(),owner:'user:owner',contact:{email:'owner@example.test'},
    createdAt:new Date().toISOString(),files:[],metadata:{kind:'edit',bookId:document.id,language:'en',values:{instructions:'Update edition metadata'}}}));
  f.store.submitEdition({id:'user:owner'},document.id,crypto.randomUUID());
  const task = f.service.claim(agent,{runId:'reuse-pdf-edition',taskType:'edit'}).task;
  const files = new Map(f.files);
  const currentEdition = 'edition-2';
  const next = structuredClone(document);
  next.metadata.currentEdition = next.history.currentEdition = currentEdition;
  next.history.editions.push({id:currentEdition,readers:{en:{fullContent:reader}},pdf:{en:pdf},covers:{en:cover}});
  writeBook(files,collection,next);
  const input = {...f.input,executionId:task.executionId,baseCommit:baseline,files:inventory(files),
    validation:{...f.input.validation,executionId:task.executionId,runId:task.runId,requirePdf:true,
      audit:{...f.input.validation.audit,scope:'edition_layout_regression'},pdfExports:{en:{
        reused:true,sourceSha256:sha256(files.get(directory+'/'+reader)),sha256:sha256(files.get(directory+'/'+pdf)),
      }}}};
  f.publisher.prepare(agent,input,f.config);
  for (const [file,bytes] of files) f.publisher.upload(agent,{executionId:task.executionId,file,offset:0,data:bytes.toString('base64')});
  const result = await f.publisher.publish(agent,{executionId:task.executionId},f.config);
  assert.equal(result.state,'completed');
  const stored = JSON.parse(await f.git(f.remote,'show','main:'+directory+'/book.json')).history;
  assert.equal(stored.editions.at(-1).pdf.en,pdf);
  const changed = await f.git(f.remote,'diff','--name-only',baseline,'main');
  assert.ok(!changed.split('\n').some(name=>name.endsWith('.pdf')),changed);
});

test('processing gates publication and finish, and registered packages permanently gate new jobs',async t=>{
  const f=await fixture(t), jobs=new ProcessingStore(f.service);
  const request={executionId:f.task.executionId,jobId:'job-1',virtualCwd:'/workspace/run'};
  jobs.prepare(agent,request,'runtime',0);
  for (const state of ['uploading','starting','running','stopping']) {
    f.store.db.prepare('UPDATE task_processing_jobs SET state=? WHERE execution_id=?').run(state,request.executionId);
    assert.throws(()=>f.publisher.prepare(agent,f.input,f.config),{status:409});
    assert.throws(()=>f.service.finish(agent,{executionId:request.executionId,state:'failed',error:'stopped'}),{status:409});
  }
  f.store.db.prepare("UPDATE task_processing_jobs SET state='cancelled' WHERE execution_id=?").run(request.executionId);
  f.publisher.prepare(agent,f.input,f.config);
  assert.throws(()=>jobs.prepare(agent,{...request,jobId:'job-2'},'runtime',0),{status:409});
});

test('ScriptaHub rejects a robot commit for a different tree',async t=>{
  const f=await fixture(t); f.upload();
  const executionId=f.task.executionId;
  const prepared=await f.publisher.publish(agent,{executionId,action:'prepare'},f.config);
  assert.ok(prepared.push.tree);
  const changed=Buffer.from('tree '+'a'.repeat(40)+'\nparent '+prepared.push.parent+'\n\nChanged');
  await assert.rejects(f.publisher.publish(agent,{executionId,action:'authorize',tree:prepared.push.tree,commitObject:changed.toString('base64')},f.config),/validated publication tree/);
  assert.equal(f.publisher.row(executionId).commit_id,null);
  assert.equal(f.pushes(),0);
});

test('managed books publish on the workflow validation decision without a human gate and reward only once after push',async t=>{
  const f=await fixture(t,{kind:'book-proposal',manageApprovals:true});
  assert.equal(f.submitted.cycle.phase,'active');
  assert.equal(f.submitted.state,'accepted');
  f.store.db.prepare('UPDATE approval_cycles SET reward=10 WHERE id=?').run(f.submitted.submissionId);
  const {advanceCycles}=await import('../cycle-worker.mjs');
  let awarded=0;const references=new Set();
  const options={send:async()=>({providerMessageId:'test'}),apply:async(row,operation,amount)=>{
    assert.equal(operation,'reward');
    if(!references.has(row.id)){references.add(row.id);awarded+=amount;}
    return {};
  }};
  await advanceCycles(f.store,options);assert.equal(awarded,0);
  assert.throws(()=>f.publisher.prepare(agent,{...f.input,validation:{...f.input.validation,publicationPermitted:false}},f.config),/successful independent final validation/);
  assert.equal(f.pushes(),0);
  f.upload();
  const result=await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(result.state,'completed');assert.ok(result.publication.commit);
  assert.equal(f.pushes(),1);
  await advanceCycles(f.store,options);await advanceCycles(f.store,options);
  assert.equal(awarded,10);
  await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  await advanceCycles(f.store,options);
  assert.equal(f.pushes(),1);assert.equal(awarded,10);
});

test('Git publication materializes only the current package, preserving unrelated remote files in the index',async t=>{
 const f=await fixture(t);
 await fs.mkdir(path.join(f.seed,'books/unrelated'),{recursive:true});
 await fs.writeFile(path.join(f.seed,'books/unrelated/full.html'),'ANOTHER BOOK');
 await f.git(f.seed,'add','.');await f.git(f.seed,'commit','-m','Unrelated existing content');await f.git(f.seed,'push','origin','main');
 f.input.baseCommit=await f.git(f.seed,'rev-parse','HEAD');f.upload();
 const result=await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
 assert.equal(result.state,'completed');
 const worktree=path.join(f.root,'data/publications',f.task.executionId);
 await assert.rejects(fs.stat(path.join(worktree,'books/unrelated/full.html')),{code:'ENOENT'});
 assert.equal(await f.git(worktree,'show','HEAD:books/unrelated/full.html'),'ANOTHER BOOK');
});

test('schema 2 publishes a Romanian HTML-only generated book with no English or PDF edition',async t=>{
 const f=await fixture(t,{kind:'book-proposal',coverMode:'generate'}),id=f.task.bookId,directory='books/generated-romanian';
 const document={schemaVersion:2,id,contentDirectory:directory,
  metadata:{id,title:{ro:'Carte generată'},coverUrl:{ro:'ro/cover.svg'},thumbnailUrl:{ro:'ro/cover.svg'},editions:{ro:{book:'ro/book.html',fullContent:'ro/full.html'}}},
  history:{bookId:id,editions:[]},resources:{'ro/full.html':directory+'/ro/full.html','ro/cover.svg':directory+'/ro/cover.svg'}};
 const metadata=Buffer.from(JSON.stringify(document));f.files.clear();
 f.files.set('collection.json',Buffer.from(JSON.stringify({schemaVersion:2,bookCount:1,books:[{id,path:directory+'/book.json',sha256:sha256(metadata)}]})));
 f.files.set(directory+'/book.json',metadata);f.files.set(directory+'/ro/full.html',Buffer.from('<!doctype html><html lang="ro"><body><main><h1>Carte generată</h1><p>Conținutul cărții.</p></main></body></html>'));
 f.files.set(directory+'/ro/cover.svg',Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1800"><text x="100" y="250">Carte generată</text></svg>'));
 const broken=structuredClone(document);delete broken.resources['ro/cover.svg'];const brokenBytes=Buffer.from(JSON.stringify(broken));
 const brokenFiles=new Map(f.files);brokenFiles.set(directory+'/book.json',brokenBytes);
 const brokenCollection=JSON.parse(brokenFiles.get('collection.json'));brokenCollection.books[0].sha256=sha256(brokenBytes);brokenFiles.set('collection.json',Buffer.from(JSON.stringify(brokenCollection)));
 assert.throws(()=>checkPublicationPackage({taskType:f.task.type,bookId:id,sourceHashes:[],coverRequired:true},publicationTarget(f.input.catalogue,f.input.branch),brokenFiles,f.previous),/Missing.*artwork/);
 f.input.files=[...f.files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}));
 assert.throws(()=>f.publisher.prepare(agent,{...f.input,validation:{...f.input.validation,audit:{...f.input.validation.audit,existingFindings:1}}},f.config),/HTML integrity/);
 f.upload();assert.equal((await f.publisher.publish(agent,{executionId:f.task.executionId},f.config)).state,'completed');assert.equal(f.pushes(),1);
});

test('a requested generated cover is required, inventoried and published with its thumbnail reference', async t => {
  const f = await fixture(t,{kind:'book-proposal',coverMode:'generate'});
  const target=publicationTarget(f.input.catalogue,f.input.branch);
  const manifest={taskType:f.task.type,bookId:f.task.bookId,sourceHashes:[],coverRequired:true};
  assert.throws(()=>checkPublicationPackage(manifest,target,f.files,f.previous),/requires its cover/);
  const {collection,document}=readBook(f.files);
  const alias = 'en/cover.svg', cover = f.directory+'/'+alias;
  document.metadata.coverUrl = document.metadata.thumbnailUrl = {en:alias};
  document.resources[alias] = cover;
  writeBook(f.files,collection,document);
  assert.throws(()=>checkPublicationPackage(manifest,target,f.files,f.previous),/Missing.*artwork/);
  putResource(f.files,document,alias,Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1800"><rect width="1200" height="1800" fill="#163e30"/><text x="100" y="300" fill="white">Gardens</text></svg>'));
  writeBook(f.files,collection,document);
  assert.ok(checkPublicationPackage(manifest,target,f.files,f.previous));
  f.input.files=[...f.files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}));
  f.upload();
  assert.equal((await f.publisher.publish(agent,{executionId:f.task.executionId},f.config)).state,'completed');
  const published=JSON.parse(await f.git(f.remote,'show','main:'+f.directory+'/book.json'));
  assert.equal(published.metadata.coverUrl.en,alias);
  assert.equal(published.metadata.thumbnailUrl.en,alias);
  assert.match(await f.git(f.remote,'show','main:'+cover),/viewBox="0 0 1200 1800"/);
});

for (const kind of ['book-proposal','manuscript']) test(`an uploaded cover publishes unchanged for ${kind}`, async t => {
  const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=','base64');
  const f=await fixture(t,{kind,coverMode:'upload',coverImage:image});
  const {collection,document}=readBook(f.files);
  const alias='en/cover.png', cover=f.directory+'/'+alias;
  document.metadata.coverUrl = document.metadata.thumbnailUrl = {en:alias};
  putResource(f.files,document,alias,image);
  writeBook(f.files,collection,document);
  const sourceHashes=kind==='manuscript'?[sha256(f.files.get(f.directory+'/en/book.pdf'))]:[];
  const manifest={taskType:f.task.type,bookId:f.task.bookId,coverRequired:true,coverSourceHash:sha256(image),sourceHashes};
  const target=publicationTarget(f.input.catalogue,f.input.branch);
  assert.ok(checkPublicationPackage(manifest,target,f.files,f.previous));
  const changed=new Map(f.files);changed.set(cover,Buffer.concat([image,Buffer.from('changed')]));
  assert.throws(()=>checkPublicationPackage(manifest,target,changed,f.previous),/uploaded cover image unchanged/);
  f.input.files=[...f.files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}));
  f.upload();
  const stored=JSON.parse(f.publisher.row(f.task.executionId).manifest);
  assert.deepEqual(stored.sourceHashes,sourceHashes);assert.equal(stored.coverSourceHash,sha256(image));assert.equal(stored.coverRequired,true);
  assert.equal((await f.publisher.publish(agent,{executionId:f.task.executionId},f.config)).state,'completed');
  const published=await exec('git',['show','main:'+cover],{cwd:f.remote,encoding:'buffer'});
  assert.deepEqual(published.stdout,image);
});

test('publishing the source and one translated edition retains the omitted-language warning in results and email',async t=>{
  const f=await fixture(t,{manageApprovals:true});
  const {collection,document}=readBook(f.files);
  document.metadata.editions.ro={book:'ro/book.html',fullContent:'ro/full.html'};
  putResource(f.files,document,'ro/full.html',Buffer.from('<html lang="ro"><p>Manuscrisul tradus.</p></html>'));
  writeBook(f.files,collection,document);
  f.input.files=[...f.files].map(([path,bytes])=>({path,size:bytes.length,sha256:sha256(bytes)}));
  f.input.validation.translationOutcome={sourceLanguage:'en',requestedLanguages:['en','ro','es'],publishedLanguages:['en','ro'],omitted:[{language:'es',reason:'Spanish translation could not be validated.'}]};
  f.store.db.prepare('UPDATE approval_cycles SET reward=10 WHERE task_id=?').run(f.task.taskId);
  f.upload();
  const result=await f.publisher.publish(agent,{executionId:f.task.executionId},f.config);
  assert.equal(result.state,'completed');assert.match(result.result,/Partially completed.*en, ro.*es.*could not be validated/);
  assert.equal(f.pushes(),1);
  const published=JSON.parse(await f.git(f.root,'--git-dir='+f.remote,'show','main:'+f.directory+'/book.json'));
  assert.deepEqual(Object.keys(published.metadata.editions).sort(),['en','ro']);
  const {advanceCycles}=await import('../cycle-worker.mjs');const mail=[];
  await advanceCycles(f.store,{apply:async()=>({}),send:async notice=>{mail.push(notice);return {providerMessageId:'test-mail'};},report:message=>assert.fail(message)});
  assert.ok(mail.some(notice=>notice.subject.includes('incomplete translations') && /en, ro.*es.*could not be validated/.test(notice.message)),'the owner must receive the partial-completion warning even when a reward is pending');
});

test('the agent and packaged workflow validate the same content-book schema',async ()=>{
  const service = await fs.readFile(new URL('../content-book-schema.mjs',import.meta.url));
  const helper = await fs.readFile(new URL('../../skills/scriptahub-tasks/scripts/content-book-schema.mjs',import.meta.url));
  assert.deepEqual(service,helper);
});

test('explicit review of an uploaded package supports ordered verdicts and blocking',async t=>{
  const f=await fixture(t,{kind:'book-proposal',approvePackage:false});
  f.input.validation.moderation={version:4,status:'passed'};
  f.service.prepareModeration=async (context,files)=>{
    assert.equal(context.stage,'package');
    const html=files.find(file=>file.path.endsWith('/full.html'));
    assert.ok(html);
    return {units:[
      {digest:'a'.repeat(64),file:html.path,text:'First part',changeId:null,image:null},
      {digest:'b'.repeat(64),file:html.path,text:'Second part',changeId:null,image:Buffer.from('fixture image')}
    ]};
  };
  const args={executionId:f.task.executionId,stage:'package'};
  assert.deepEqual(await f.service.moderateTask(agent,{...args,action:'status'}),{status:'pending'});
  f.upload();
  const first=await f.service.moderateTask(agent,args);
  assert.equal(first.position,0);
  await assert.rejects(f.service.moderateTask(agent,{...args,action:'record',position:0,digest:'0'.repeat(64),verdict:'passed'}),/does not match/);
  const grouped = {...args,batchSize:4};
  const batch = await f.service.moderateTask(agent,grouped);
  assert.deepEqual(batch.units.map(unit=>unit.position),[0,1]);
  const passed = ({position,digest}) => ({position,digest,verdict:'passed'});
  await assert.rejects(f.service.moderateTask(agent,{...grouped,action:'record-batch',
    verdicts:[passed(batch.units[1])]}),/next pending units/);
  const resumed = await f.service.moderateTask(agent,{...grouped,action:'record-batch',verdicts:[passed(batch.units[0])]});
  assert.deepEqual(await f.service.moderateTask(agent,grouped),resumed);
  assert.deepEqual(resumed.units.map(unit=>unit.position),[1]);
  const [second] = resumed.units;
  assert.deepEqual(await f.service.moderateTask(agent,{...args,action:'status'}),{status:'pending',completedUnits:1});
  const image=await f.service.moderateTask(agent,{...args,action:'image',position:1,digest:second.digest});
  assert.equal(Buffer.from(image.data,'base64').toString(),'fixture image');
  const result=await f.service.moderateTask(agent,{...grouped,action:'record-batch',
    verdicts:[{position:1,digest:second.digest,verdict:'blocked',category:'extreme_presentation'}]});
  assert.equal(result.state,'failed');
  assert.match(result.taskError,/outside the ScriptaHub content policy/);
  assert.equal(f.pushes(),0);
  assert.equal(f.service.moderationPassed(f.task.executionId,'package',f.publisher.row(f.task.executionId).digest),false);
});

for (const change of ['unchanged','changed bytes','changed render']) {
  test('final moderation handles earlier artifact evidence: '+change,async t=>{
    const f = await fixture(t,{kind:'book-proposal',approvePackage:false});
    const {prepareReviewUnits} = await import('../content-moderation.mjs');
    let renderedText = 'Original reader';
    f.service.prepareModeration = (context,files) => prepareReviewUnits(context,files,{
      prepare: async (root, _taskId, _file, output) => {
        const directory = path.join(root,output);
        await fs.mkdir(directory,{recursive:true});
        await fs.writeFile(path.join(directory,'page.png'),'image:'+renderedText);
        await fs.writeFile(path.join(directory,'units.json'),JSON.stringify([{image:'page.png',text:renderedText}]));
        return true;
      }
    });
    const executionId = f.task.executionId;
    const artifact = {executionId,stage:'artifact'};
    const finalFile = [...f.files.keys()].find(name => name.endsWith('/full.html'));
    const file = 'sources/reader.html';
    const bytes = change === 'changed bytes' ? Buffer.from('<p>Earlier bytes</p>') : f.files.get(finalFile);
    const inventory = [{path:file,sha256:sha256(bytes),size:bytes.length}];
    const {artifactId} = await f.service.moderateTask(agent,{...artifact,action:'prepare',file,files:inventory});
    await f.service.moderateTask(agent,{...artifact,artifactId,action:'upload',file,offset:0,data:bytes.toString('base64')});
    const first = await f.service.moderateTask(agent,{...artifact,artifactId,action:'next'});
    assert.equal(first.file,file);
    assert.equal(first.text,'Original reader');
    assert.deepEqual(await f.service.moderateTask(agent,{...artifact,artifactId,action:'record',
      position:first.position,digest:first.digest,verdict:'passed'}),{status:'passed'});
    assert.deepEqual(await f.service.moderateTask(agent,{...artifact,action:'prepare',file,files:inventory}),
      {artifactId,status:'passed'});
    assert.deepEqual(await f.service.moderateTask(agent,{...artifact,action:'status'}),{status:'idle',completedUnits:1});
    assert.deepEqual(await f.service.moderateTask(agent,{...artifact,action:'status',file,digest:sha256(bytes)}),{status:'passed'});
    assert.deepEqual(await f.service.moderateTask(agent,{...artifact,action:'status',file,digest:'0'.repeat(64)}),{status:'pending'});
    if (change === 'changed render') renderedText = 'Rendered with different dependencies';
    f.input.validation.inventorySha256 = '2'.repeat(64);
    f.upload();
    const publication = {executionId,stage:'package'};
    const reviewed = [];
    let unit = await f.service.moderateTask(agent,publication);
    while (unit.status === 'review') {
      reviewed.push(unit.file);
      unit = await f.service.moderateTask(agent,{...publication,action:'record',position:unit.position,digest:unit.digest,verdict:'passed'});
    }
    assert.equal(reviewed.includes(finalFile),change !== 'unchanged');
    assert.ok(reviewed.includes('collection.json'));
    const verdict = await f.service.moderateTask(agent,{...publication,action:'status'});
    assert.equal(verdict.status,'passed');
    assert.equal(verdict.inventorySha256,f.input.validation.inventorySha256);
    assert.ok(verdict.completedUnits >= 1);
  });
}

test('restart a partial upload for the same artifact and discard a stale draft by exact identity',async t=>{
  const f = await fixture(t,{kind:'book-proposal',approvePackage:false});
  const req = {executionId:f.task.executionId,stage:'artifact'};
  const file = 'sources/book.html';
  const prepare = (value, filename=file) => f.service.moderateTask(agent,{...req,action:'prepare',
    replaceIncomplete:true,file:filename,files:[{path:filename,sha256:sha256(value),size:Buffer.byteLength(value)}]});
  const upload = (artifactId,value) => f.service.moderateTask(agent,{...req,artifactId,action:'upload',file,offset:0,data:Buffer.from(value).toString('base64')});
  const original = await prepare('first');
  await upload(original.artifactId,'fi');
  await assert.rejects(prepare('second','sources/other.html'),/active artifact review/);
  const replacement = await prepare('second');
  assert.notEqual(replacement.artifactId,original.artifactId);
  await assert.rejects(upload(original.artifactId,'first'),/does not match/);
  await upload(replacement.artifactId,'second');
  await assert.rejects(prepare('third'),/active artifact review/);
  const discard = artifactId => f.service.moderateTask(agent,{...req,artifactId,action:'discard'});
  await assert.rejects(discard(original.artifactId),/does not match/);
  assert.equal((await discard(replacement.artifactId)).status,'discarded');
  assert.equal((await discard(replacement.artifactId)).status,'discarded');
  assert.ok((await prepare('third')).artifactId);
});

test('package rendering skips an independently moderated PDF with identical bytes',async t=>{
  const f = await fixture(t,{kind:'book-proposal',approvePackage:false});
  const {prepareReviewUnits} = await import('../content-moderation.mjs');
  const rendered = [];
  f.service.prepareModeration = (context,files) => prepareReviewUnits(context,files,{
    prepare:async (root,_task,file,output) => {
      rendered.push(file);
      const folder = path.join(root,output);
      await fs.mkdir(folder,{recursive:true});
      await fs.writeFile(path.join(folder,'page.png'),'image');
      await fs.writeFile(path.join(folder,'units.json'),JSON.stringify([{image:'page.png',text:'Readable page'}]));
      return true;
    }
  });
  const file = 'sources/download.pdf';
  const bytes = Buffer.from('%PDF-1.7\n');
  const args = {executionId:f.task.executionId,stage:'artifact'};
  const {artifactId} = await f.service.moderateTask(agent,{...args,action:'prepare',file,
    files:[{path:file,size:bytes.length,sha256:sha256(bytes)}]});
  await f.service.moderateTask(agent,{...args,artifactId,action:'upload',file,offset:0,data:bytes.toString('base64')});
  const unit = await f.service.moderateTask(agent,{...args,artifactId,action:'next'});
  await f.service.moderateTask(agent,{...args,artifactId,action:'record',position:unit.position,digest:unit.digest,verdict:'passed'});
  const publishedPdf = f.directory + '/en/book.pdf';
  f.files.set(publishedPdf,bytes);
  f.input.files.push({path:publishedPdf,size:bytes.length,sha256:sha256(bytes)});
  f.upload();
  await f.service.moderateTask(agent,{executionId:args.executionId,stage:'package'});
  assert.deepEqual(rendered.filter(name=>name.endsWith('.pdf')),['inputs/'+file]);
});

test('a technically validated package publishes without a robot moderation verdict',async t=>{
  const f=await fixture(t,{kind:'book-proposal',approvePackage:false});
  const executionId=f.task.executionId;
  f.store.db.prepare('DELETE FROM task_moderation WHERE execution_id=?').run(executionId);
  const {packageDigest}=f.upload();
  assert.equal(f.service.moderationPassed(executionId,'submission'),false);
  assert.equal(f.service.moderationPassed(executionId,'package',packageDigest),false);
  assert.equal((await f.publisher.publish(agent,{executionId},f.config)).state,'completed');
  assert.equal(f.pushes(),1);
});
