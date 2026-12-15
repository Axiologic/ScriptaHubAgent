import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID, generateKeyPairSync, randomBytes } from 'node:crypto';
import { defaultPoints } from '../points-policy.mjs';
const keys = generateKeyPairSync('ed25519');
const trust = {controllerKey: keys.publicKey.export({type:'spki',format:'pem'}), channelKey:randomBytes(32).toString('base64')};
import { DashboardStore } from '../dashboard-store.mjs';
import { TaskExecution } from '../task-execution.mjs';
import { TaskPublication } from '../task-publication.mjs';
import { sealRecord } from '../record-integrity.mjs';
import { createApproval } from '../securityFirewall-verdict.mjs';
import { enrollmentForAdmission } from '../document-enrollment.mjs';

process.env.SCRIPTA_RECORD_KEY = 'test-record-key-0123456789abcdef0123456789';
test('enrollment requires matching inspected input and permanently excludes legacy task access', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-enrollment-')));
  const store = new DashboardStore(root); t.after(async () => { store.close(); await fs.rm(root, {recursive:true, force:true}); });
  const user = {id:'user:owner', email:'owner@example.test', displayName:'Owner', emailVerified:true};
  store.remember(user);
  const record = sealRecord({id:randomUUID(), owner:user.id, metadata:{kind:'book-proposal', values:{prompt:'Create a book'}}, files:[], createdAt:new Date().toISOString(), state:'received', task:null});
  const manifest = JSON.stringify({fields:record.metadata.values,files:[]});
  const digest = createHash('sha256').update(manifest).digest('hex');
  const config = {...trust,version:1,policyId:'v1',graphDigest:'a'.repeat(64),submissionIds:[record.id]};
  await fs.mkdir(path.join(root,'server-state')); await fs.writeFile(path.join(root,'server-state','document-reader.json'), JSON.stringify(config), {mode:0o600});
  const approval = createApproval(record,{findings:[],scanDigest:digest});
  await fs.writeFile(path.join(root,'server-state','document-reader.json'), JSON.stringify({...config, controllerKey:undefined}), {mode:0o600});
  await assert.rejects(enrollmentForAdmission(root,record,approval,store,true));
  await fs.writeFile(path.join(root,'server-state','document-reader.json'), JSON.stringify(config), {mode:0o600});
  await enrollmentForAdmission(root,record,approval,store,true);
  await fs.rm(path.join(root,'server-state','document-reader.json'));
  await assert.rejects(enrollmentForAdmission(root,record,approval,store));
  await fs.writeFile(path.join(root,'server-state','document-reader.json'), JSON.stringify({...config,policyId:'v2'}), {mode:0o600});
  await assert.rejects(enrollmentForAdmission(root,record,approval,store));
  await fs.writeFile(path.join(root,'server-state','document-reader.json'), JSON.stringify(config), {mode:0o600});
  await assert.rejects(enrollmentForAdmission(root,record,createApproval(record,{findings:[],disabled:true})));
  await assert.rejects(enrollmentForAdmission(root,record,createApproval(record,{findings:[],scanDigest:'b'.repeat(64)})));
  const enrollment = await enrollmentForAdmission(root,record,approval);
  assert.throws(() => store.submit(record,{},user), /reservation/);
  assert.throws(() => store.submit(record,{},user,{...enrollment,sourceDigest:'f'.repeat(64)}), /reservation/);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM changes').get().n,0);
  const receipt = store.submit(record,{},user,enrollment);
  assert.equal(store.db.prepare('SELECT source_digest FROM document_enrollments WHERE submission_id=?').get(record.id).source_digest,digest);
  await fs.rm(path.join(root,'server-state','document-reader.json'));
  const service = new TaskExecution(store,root);
  assert.deepEqual(service.snapshot('agent:test/worker',{batchId:'batch',taskType:'add-book'}).taskIds,[]);
  assert.equal(service.claim('agent:test/worker',{runId:'run',taskId:receipt.task.id,taskType:'add-book'}).task,null);
  store.db.prepare("UPDATE tasks SET state='running' WHERE id=?").run(receipt.task.id);
  store.db.prepare('INSERT INTO task_executions(id,task_id,executor_agent_id,run_id,created_at) VALUES(?,?,?,?,?)').run('execution',receipt.task.id,'agent:test/worker','existing',new Date().toISOString());
  assert.throws(() => service.status('agent:test/worker',{executionId:'execution'}), /not found/);
  const ordinary = sealRecord({...record,id:randomUUID(),metadata:{kind:'book-proposal',values:{prompt:'Another book'}}});
  const otherReceipt = store.submit(ordinary,{},user);
  store.db.prepare("UPDATE tasks SET state='running' WHERE id=?").run(otherReceipt.task.id);
  store.db.prepare('INSERT INTO task_executions(id,task_id,executor_agent_id,run_id,created_at) VALUES(?,?,?,?,?)').run('ordinary',otherReceipt.task.id,'agent:test/worker','other',new Date().toISOString());
  const insert = store.db.prepare('INSERT INTO task_publications(execution_id,manifest,digest,queued_at) VALUES(?,?,?,?)');
  insert.run('execution','{}','digest',1); insert.run('ordinary','{}','digest',2);
  const publication = new TaskPublication(service);
  assert.deepEqual(publication.listQueued('agent:test/worker').executions,['ordinary']);
  store.db.prepare('UPDATE task_publications SET queued_at=NULL,retry_at=0').run();
  assert.deepEqual(publication.listQueued('agent:test/worker').executions,['ordinary']);
  const resumed=[]; publication.publish=async (_executor,args)=>{resumed.push(args.executionId);};
  await publication.resume(async()=>({repositories:[]}));
  assert.deepEqual(resumed,['ordinary']);
});

test('quarantine admission records inspected enrollment in the same submission transaction', async t => {
  const {createSiteServer} = await import('../server.mjs');
  const {processQuarantine} = await import('../submission-quarantine.mjs');
  const {contributionAgreementVersion} = await import('../site/assets/submission-policy.js');
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-admission-')));
  const user = {id:'user:owner',email:'owner@example.test',displayName:'Owner',emailVerified:true};
  const server = createSiteServer(root,{dataDir:root,quarantineSubmissions:true,verifyUser:async()=>user});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{ await new Promise(resolve=>server.close(resolve)); await fs.rm(root,{recursive:true,force:true}); });
  const id = randomUUID();
  await fs.mkdir(path.join(root,'server-state'),{recursive:true});
  await fs.writeFile(path.join(root,'server-state','document-reader.json'),JSON.stringify({...trust,version:1,policyId:'v1',graphDigest:'a'.repeat(64),submissionIds:[id]}),{mode:0o600});
  const body = new FormData();
  body.set('metadata',JSON.stringify({submissionId:id,kind:'book-proposal',language:'en',confirmedCost:defaultPoints.promptBookCost,agreementVersion:contributionAgreementVersion,agreementAccepted:true,values:{titles:'A book',description:'An original book about gardens',audience:'Readers'}}));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/submissions`,{method:'POST',body});
  assert.equal(response.status,202);
  const store = server.getDashboardStore();
  assert.ok(store.db.prepare('SELECT 1 FROM document_reservations WHERE submission_id=?').get(id));
  const configFile = path.join(root,'server-state','document-reader.json');
  const config = await fs.readFile(configFile);
  await fs.unlink(configFile);
  const intake = {dataDir:root,store,policy:defaultPoints,queue:'add-books',inspect:true,
    lock:async (_file,callback)=>callback(),resolveActor:async()=>user};
  const held = await processQuarantine({...intake,scan:async()=>assert.fail('missing enrollment settings')});
  assert.equal(held.deferred,1);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM changes').get().n,0);
  await fs.writeFile(configFile,config,{mode:0o600});
  const {saveSubmission} = await import('../submissions.mjs');
  const request = new Request('http://localhost/upload',{method:'POST',body});
  await assert.rejects(saveSubmission({dataDir:root,store,user,policy:defaultPoints,quarantine:false,
    contentType:request.headers.get('content-type'),body:Buffer.from(await request.arrayBuffer())}),{status:503});
  await assert.rejects(fs.stat(path.join(root,'inbox',id)),{code:'ENOENT'});
  await processQuarantine({...intake,
    scan:async (_directory,record)=>({state:'passed',findings:[],digest:createHash('sha256').update(JSON.stringify({fields:record.metadata.values,files:[]})).digest('hex')})});
  assert.ok(store.db.prepare('SELECT 1 FROM document_enrollments WHERE submission_id=?').get(id));
  assert.ok(store.db.prepare('SELECT 1 FROM changes WHERE id=?').get(id));
});

test('reserved proposals with review, prior human approval, attachments or excess text can only be rejected', async t => {
  const {processQuarantine, writeQuarantineControl, decideQuarantine, quarantineOverview} = await import('../submission-quarantine.mjs');
  const {renderSecurityFirewall} = await import('../site/assets/securityFirewall-review.js');
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-pilot-')));
  const store = new DashboardStore(root, {manageApprovals:true});
  t.after(async () => { store.close(); await fs.rm(root, {recursive:true, force:true}); });
  const owner = {id:'user:owner',email:'author@example.test'};
  const user = {id:'user:reviewer',roles:['admin']};
  store.remember(owner);
  const items = ['review','legacy','cover','oversize','limit'].map(kind => ({kind,id:randomUUID()}));
  await fs.mkdir(path.join(root,'server-state'));
  await fs.writeFile(path.join(root,'server-state','document-reader.json'),JSON.stringify({
    ...trust,version:1,policyId:'v1',graphDigest:'a'.repeat(64),submissionIds:items.map(item => item.id),
  }),{mode:0o600});
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const args = {dataDir:root,store,queue:'add-books',policy:{},inspect:true,resolveActor:async()=>owner,
    lock:async (_dir, action)=>action()};
  for (const {kind,id} of items) {
    const folder = path.join(root,'submission-quarantine',id);
    await fs.mkdir(folder,{recursive:true});
    const fields = {description:'A garden story ' + kind};
    if (['oversize','limit'].includes(kind)) {
      for (let i=0;i<4;i++) fields['part'+i]='x'.repeat(15000);
      fields.last='';
      fields.last='x'.repeat((kind==='limit'?65536:65537)-Buffer.byteLength(JSON.stringify({fields,files:[]})));
    }
    const files = [];
    if (kind==='cover') {
      files.push({name:'cover.png',role:'cover',originalName:'cover.png',sha256:hash('fixture')});
      await fs.writeFile(path.join(folder,'cover.png'),'fixture');
    }
    const record = sealRecord({id,owner:owner.id,metadata:{kind:'book-proposal',values:fields},files,createdAt:new Date().toISOString(),state:'received',task:null});
    await writeQuarantineControl(folder,record);
    await fs.writeFile(path.join(folder,'record.json'),JSON.stringify(record));
    const digest = hash(JSON.stringify({fields,files:[]}));
    if (kind==='legacy') {
      const approval = createApproval(record,{reviewer:user.id,findings:[],scanDigest:digest});
      await fs.writeFile(path.join(folder,'securityFirewall.json'),JSON.stringify(approval));
    }
    const scan = async () => kind==='review' ? {state:'review',digest,findings:[{field:'description',state:'review',reason:'classification-uncertain'}]}
      : {state:'passed',findings:[],digest};
    await processQuarantine({...args,scan});
    if (kind==='limit') {
      assert.ok(store.db.prepare('SELECT 1 FROM document_enrollments WHERE submission_id=?').get(id));
      continue;
    }
    const current = async () => (await quarantineOverview(root,user,store)).find(item=>item.submissionId===id);
    const item = await current();
    assert.equal(item.pilotOnly,true,kind);
    assert.ok(item.reviewId);
    const review = { ...args, user, submissionId:id, reviewId:item.reviewId };
    await assert.rejects(decideQuarantine({...review,decision:'approve'}),{status:409});
    assert.equal(store.intakeDecision(item.reviewId),undefined);
    await processQuarantine({...args,scan});
    assert.equal((await current()).reviewId,item.reviewId);
    await assert.rejects(decideQuarantine({...review,decision:'reject',reviewId:'stale'}),{status:409});
    await fs.stat(path.join(folder,'record.json'));
    assert.equal(store.db.prepare('SELECT 1 FROM changes WHERE id=?').get(id),undefined);
    assert.equal(store.cycles.read(id),undefined);
    if (kind==='review') {
      const previousDocument=globalThis.document;
      try {
        for (const lang of ['en','ro']) {
          globalThis.document={documentElement:{lang}};
          const labels=[];
          const element=()=>({append(){}, setAttribute(){}});
          renderSecurityFirewall([item],{element,card:element,button:label=>{labels.push(label);return element();},
            requestTypes:{},t:x=>x,date:()=>'',confirmDecision:()=>true});
          assert.ok(labels.includes(lang==='en'?'Reject request':'Respinge cererea'));
          assert.ok(!labels.includes(lang==='en'?'Approve request':'Aprobă cererea'));
        }
      } finally { if (previousDocument===undefined) delete globalThis.document; else globalThis.document=previousDocument; }
    }
    assert.equal((await decideQuarantine({...review,decision:'reject'})).state,'rejected');
    assert.equal(store.intakeDecision(item.reviewId).decision,'reject');
    assert.ok(store.db.prepare('SELECT 1 FROM document_reservations WHERE submission_id=?').get(id));
    await assert.rejects(fs.stat(path.join(folder,'record.json')),{code:'ENOENT'});
  }
});
