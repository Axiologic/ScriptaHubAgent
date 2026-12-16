import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { configuredScanPolicy, inspectSubmission } from '../inputGuard-scan.mjs';
import { describeScanPolicy, sealScanResult } from '../scan-contract.mjs';
import { createReview, validReview } from '../inputGuard-verdict.mjs';

test('legacy scanner pin remains valid and conflicting pins fail closed', t => {
  const previous = [process.env.INPUT_GUARD_ANALYSIS_ID, process.env.SECURITY_FIREWALL_ANALYSIS_ID];
  t.after(() => {
    for (const [name, value] of [['INPUT_GUARD_ANALYSIS_ID',previous[0]],['SECURITY_FIREWALL_ANALYSIS_ID',previous[1]]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  delete process.env.INPUT_GUARD_ANALYSIS_ID;
  process.env.SECURITY_FIREWALL_ANALYSIS_ID = 'a'.repeat(64);
  assert.equal(configuredScanPolicy().analysisId, 'a'.repeat(64));
  process.env.INPUT_GUARD_ANALYSIS_ID = 'a'.repeat(64);
  assert.equal(configuredScanPolicy().analysisId, 'a'.repeat(64));
  process.env.INPUT_GUARD_ANALYSIS_ID = 'b'.repeat(64);
  assert.throws(() => configuredScanPolicy(), /Conflicting/);
});

test('v2 verifies policy, identity and result and stales decisions when analysis changes', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'scan-v2-')); t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const directory=path.join(root,'submission-quarantine','abc'); await fs.mkdir(directory,{recursive:true});
  const record={id:'abc',owner:'user:owner',proof:'a'.repeat(64),metadata:{kind:'book-proposal',values:{prompt:'test'}},files:[]};
  process.env.INPUT_GUARD_ANALYSIS_ID='a'.repeat(64); t.after(()=>delete process.env.INPUT_GUARD_ANALYSIS_ID);
  const policy=describeScanPolicy({revision:'technical-editorial-v1',analysisId:'a'.repeat(64)});
  let request;
  const result=await inspectSubmission(directory,record,async input=>{ if(input.action==='describe') return policy; request=input; return sealScanResult(input.identity,{state:'passed',findings:[],pendingChecks:[]}); });
  assert.equal(request.context.queue,'add-books'); assert.equal(result.scanBinding.policyId,policy.policyId);
  const decision=createReview(record,[{state:'review',reason:'hate_or_harassment',field:'prompt'}],result.digest,result.scanBinding);
  assert.equal(validReview(record,decision),true);
  process.env.INPUT_GUARD_ANALYSIS_ID='b'.repeat(64); assert.equal(validReview(record,decision),false);
  await assert.rejects(inspectSubmission(directory,record,async()=>policy));
  process.env.INPUT_GUARD_ANALYSIS_ID='a'.repeat(64);
  await assert.rejects(inspectSubmission(directory,record,async input=> input.action==='describe'?policy:{state:'passed',findings:[],digest:input.digest}));
  process.env.INPUT_GUARD_ANALYSIS_ID='invalid'; await assert.rejects(inspectSubmission(directory,record,async()=>policy));
});

test('v2 binds original file indexes and refuses unsupported roles and tampering', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'scan-mixed-')); t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const dir=path.join(root,'submission-quarantine','abc'); await fs.mkdir(dir,{recursive:true});
  const file={name:'source.pdf',originalName:'source.pdf',sha256:'b'.repeat(64)};
  await fs.writeFile(path.join(dir,file.name),'fixture');
  const record={id:'abc',owner:'user:owner',metadata:{kind:'edit',values:{instructions:'edit'}},files:[file]};
  process.env.INPUT_GUARD_ANALYSIS_ID='a'.repeat(64); t.after(()=>delete process.env.INPUT_GUARD_ANALYSIS_ID);
  const policy=describeScanPolicy({revision:'technical-editorial-v1',analysisId:'a'.repeat(64)});
  const call=async input=>input.action==='describe'?policy:sealScanResult(input.identity,{state:'passed',findings:[],pendingChecks:[]});
  const result=await inspectSubmission(dir,record,call); assert.equal(result.state,'passed');
  await assert.rejects(inspectSubmission(dir,{...record,files:[{...file,role:'other'}]},call));
  await assert.rejects(inspectSubmission(dir,record,async input=>{if(input.action==='describe') return policy; const sealed=sealScanResult(input.identity,{state:'passed',findings:[],pendingChecks:[]}); return {...sealed,contextDigest:'c'.repeat(64)};}));
});

test('quarantine cursor retains v2 across pending, removal, stale review and updated policy', async t => {
  const {createSiteServer}=await import('../server.mjs');
  const {processQuarantine,decideQuarantine}=await import('../submission-quarantine.mjs');
  const {defaultPoints}=await import('../points-policy.mjs');
  const {contributionAgreementVersion}=await import('../site/assets/submission-policy.js');
  const {randomUUID}=await import('node:crypto');
  process.env.SCRIPTA_RECORD_KEY='test-record-key-0123456789abcdef0123456789';
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'v2-intake-')));
  const user={id:'user:owner',email:'owner@example.test',displayName:'Owner',emailVerified:true};
  const server=createSiteServer(root,{dataDir:root,quarantineSubmissions:true,verifyUser:async()=>user});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{delete process.env.INPUT_GUARD_ANALYSIS_ID; await new Promise(resolve=>server.close(resolve)); await fs.rm(root,{recursive:true,force:true});});
  const id=randomUUID(); const body=new FormData();
  body.set('metadata',JSON.stringify({submissionId:id,kind:'book-proposal',language:'en',confirmedCost:defaultPoints.promptBookCost,agreementVersion:contributionAgreementVersion,agreementAccepted:true,values:{titles:'A book',description:'Original garden book',audience:'Readers'}}));
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/submissions`,{method:'POST',body})).status,202);
  const store=server.getDashboardStore(); let state='pending', calls=0;
  const scan=(dir,record)=>inspectSubmission(dir,record,async input=>{
    calls++; const policy=describeScanPolicy({revision:'technical-editorial-v1',analysisId:process.env.INPUT_GUARD_ANALYSIS_ID});
    if(input.action==='describe') return policy;
    return sealScanResult(input.identity,{state,findings:state==='review'?[{state:'review',reason:'hate_or_harassment',field:'description'}]:[],pendingChecks:[]});
  });
  const run=()=>processQuarantine({dataDir:root,store,policy:defaultPoints,queue:'add-books',inspect:true,after:'00000000-0000-4000-8000-000000000000',scan,lock:async(_f,fn)=>fn(),resolveActor:async()=>user});
  process.env.INPUT_GUARD_ANALYSIS_ID='a'.repeat(64);
  assert.equal((await run()).cursor,id); const before=calls;
  delete process.env.INPUT_GUARD_ANALYSIS_ID; assert.equal((await run()).deferred,1); assert.equal(calls,before);
  const dir=path.join(root,'submission-quarantine',id); assert.equal(JSON.parse(await fs.readFile(path.join(dir,'inputGuard.json'))).state,'operational_hold');
  process.env.INPUT_GUARD_ANALYSIS_ID='a'.repeat(64); state='review'; await run();
  const old=JSON.parse(await fs.readFile(path.join(dir,'inputGuard.json'))); assert.equal(old.state,'review');
  const describe = async () => describeScanPolicy({ revision: 'technical-editorial-v1', analysisId: 'b'.repeat(64) });
  for (const decision of ['approve', 'reject']) {
    await assert.rejects(decideQuarantine({ dataDir:root, store, policy:defaultPoints, user:{...user,roles:['admin']},
      submissionId:id, decision, reviewId:old.reviewId, describe, lock:async(_f,fn)=>fn(),resolveActor:async()=>user }), { status:409 });
  }
  assert.equal(store.intakeDecision(old.reviewId), undefined);
  assert.ok(await fs.stat(path.join(dir,'record.json')));
  process.env.INPUT_GUARD_ANALYSIS_ID='b'.repeat(64);
  await assert.rejects(decideQuarantine({dataDir:root,store,policy:defaultPoints,user:{...user,roles:['admin']},submissionId:id,decision:'reject',reviewId:old.reviewId,lock:async(_f,fn)=>fn(),resolveActor:async()=>user}));
  await run(); const current=JSON.parse(await fs.readFile(path.join(dir,'inputGuard.json')));
  assert.equal(current.state,'review'); assert.notEqual(current.reviewId,old.reviewId);
  assert.ok(await fs.stat(path.join(dir,'record.json')));
  store.db.prepare('INSERT INTO intake_holds VALUES(?)').run(id);
  const beforeHold = await fs.readFile(path.join(dir,'record.json'));
  await processQuarantine({dataDir:root,store,policy:defaultPoints,queue:'add-books',inspect:false,lock:async(_f,fn)=>fn(),resolveActor:async()=>user});
  assert.equal(JSON.parse(await fs.readFile(path.join(dir,'inputGuard.json'))).state,'review');
  assert.deepEqual(await fs.readFile(path.join(dir,'record.json')), beforeHold);
  await assert.rejects(decideQuarantine({dataDir:root,store,policy:defaultPoints,user:{...user,roles:['admin']},submissionId:id,decision:'reject',reviewId:current.reviewId,lock:async(_f,fn)=>fn(),resolveActor:async()=>user}), {status:409});
  const retry = new FormData();
  retry.set('metadata', JSON.stringify({submissionId:id,kind:'book-proposal',language:'en',confirmedCost:defaultPoints.promptBookCost,agreementVersion:contributionAgreementVersion,agreementAccepted:true,values:{titles:'A book',description:'Original garden book',audience:'Readers'}}));
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/submissions`,{method:'POST',body:retry})).status,409);
  assert.deepEqual(await fs.readFile(path.join(dir,'record.json')), beforeHold);
});
