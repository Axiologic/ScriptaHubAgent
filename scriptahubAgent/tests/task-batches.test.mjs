import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {DashboardStore} from '../dashboard-store.mjs';
import {TaskExecution} from '../task-execution.mjs';
const executor='agent:test/processor';
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'scripta-batches-'));
  const store=new DashboardStore(root),service=new TaskExecution(store,root);
  t.after(async()=>{store.close();await fs.rm(root,{recursive:true,force:true});});
  const add=(kind='manuscript',bookId)=>{
    const record={id:crypto.randomUUID(),owner:'user:owner',createdAt:new Date().toISOString(),metadata:{kind,values:{title:'Book'},...(bookId?{bookId}:{})},files:[]};
    const receipt=store.submit(record);
    if(kind==='edit') return {...receipt,task:{id:store.submitEdition({id:'user:owner'},bookId,crypto.randomUUID()).taskId}};
    return receipt;
  };
  return {root,store,service,add};
}
test('snapshot is fixed, type-filtered, exclusive and durable; later arrivals wait for another batch',async t=>{
  const f=await fixture(t);f.store.remember({id:'user:owner',email:'owner@example.test',installationAdministratorId:'user:owner'},[{id:'catalogue-edit',title:'Published book'}]);
  const one=f.add(),two=f.add(),edit=f.add('edit','catalogue-edit');
  const initial=f.service.snapshot(executor,{batchId:'batch-a',taskType:'manuscript'});
  assert.deepEqual(new Set(initial.taskIds),new Set([one.task.id,two.task.id]));
  const later=f.add();
  assert.deepEqual(f.service.snapshot(executor,{batchId:'batch-a',taskType:'manuscript'}),initial);
  const other=f.service.snapshot(executor,{batchId:'batch-b',taskType:'manuscript'});
  assert.deepEqual(other.taskIds,[later.task.id]);
  assert.deepEqual(f.service.snapshot(executor,{batchId:'batch-edit',taskType:'edit'}).taskIds,[edit.task.id]);
  assert.equal(f.service.claim(executor,{runId:'outside'}).task,null,'ordinary claims must not steal reserved tasks');
  assert.throws(()=>f.service.claim(executor,{runId:'wrong',batchId:'batch-b',taskType:'manuscript',taskId:one.task.id}),/not reserved/);
  assert.throws(()=>f.service.snapshot('agent:other/processor',{batchId:'batch-a',taskType:'manuscript'}),/identity mismatch/);
  const anotherStore=new DashboardStore(f.root);try{
    const second=new TaskExecution(anotherStore,f.root);
    assert.deepEqual(second.snapshot(executor,{batchId:'batch-a',taskType:'manuscript'}),initial);
    assert.deepEqual(second.snapshot(executor,{batchId:'batch-c',taskType:'manuscript'}).taskIds,[]);
  }finally{anotherStore.close();}
});
test('settlement records failed or cancelled executions; closing releases unstarted work',async t=>{
  const f=await fixture(t);f.add();f.add();
  const snapshot=f.service.snapshot(executor,{batchId:'batch',taskType:'manuscript'});
  const one={task:{id:snapshot.taskIds[0]}},two={task:{id:snapshot.taskIds[1]}};
  const task=f.service.claim(executor,{batchId:'batch',taskId:one.task.id,taskType:'manuscript',runId:'flow-one'}).task;
  assert.throws(()=>f.service.closeBatch(executor,{batchId:'batch'}),/Settle/);
  assert.throws(()=>f.service.settle(executor,{batchId:'batch',taskId:one.task.id,runId:'another-flow'}),/does not belong/);
  assert.throws(()=>f.service.settle(executor,{batchId:'batch',taskId:one.task.id,runId:'flow-one'}),/terminal task result/);
  f.service.finish(executor,{executionId:task.executionId,state:'failed',error:'Robot process failed'});
  const result=f.service.settle(executor,{batchId:'batch',taskId:one.task.id,runId:'flow-one'});
  assert.equal(result.state,'failed');assert.equal(f.service.status(executor,{executionId:task.executionId}).state,'failed');
  f.service.closeBatch(executor,{batchId:'batch'});
  assert.deepEqual(f.service.snapshot(executor,{batchId:'next',taskType:'manuscript'}).taskIds,[two.task.id]);
  const next=f.service.claim(executor,{batchId:'next',taskId:two.task.id,taskType:'manuscript',runId:'flow-two'}).task;
  f.store.cancel({id:'user:owner'},two.task.id);
  f.service.finish(executor,{executionId:next.executionId,state:'cancelled'});
  assert.equal(f.service.settle(executor,{batchId:'next',taskId:two.task.id,runId:'flow-two'}).state,'cancelled');
  assert.equal(f.service.status(executor,{executionId:next.executionId}).state,'cancelled');
});
test('an unresolved publication cannot be failed or released by batch reconciliation',async t=>{
  const f=await fixture(t),one=f.add();f.service.snapshot(executor,{batchId:'batch',taskType:'manuscript'});
  const task=f.service.claim(executor,{batchId:'batch',taskId:one.task.id,runId:'flow'}).task;
  f.store.db.prepare('INSERT INTO task_publications(execution_id,manifest,digest,commit_id) VALUES(?,?,?,?)').run(task.executionId,'{}','digest','a'.repeat(40));
  assert.throws(()=>f.service.finish(executor,{executionId:task.executionId,state:'failed',error:'Publication interrupted'}),/reconciled/);
  assert.throws(()=>f.service.settle(executor,{batchId:'batch',taskId:one.task.id,runId:'flow'}),/terminal task result/);
  assert.equal(f.store.db.prepare('SELECT released FROM task_batch_items WHERE batch_id=?').get('batch').released,0);
  assert.equal(f.service.status(executor,{executionId:task.executionId}).state,'running');
});

test('concurrent processes reserve disjoint snapshots of the same queue',async t=>{
  const f=await fixture(t);const ids=[f.add().task.id,f.add().task.id];
  const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');const exec=promisify(execFile);
  const script=`import {DashboardStore} from ${JSON.stringify(new URL('../dashboard-store.mjs',import.meta.url).href)};
    import {TaskExecution} from ${JSON.stringify(new URL('../task-execution.mjs',import.meta.url).href)};
    const store=new DashboardStore(process.argv[1]);try{console.log(JSON.stringify(new TaskExecution(store,process.argv[1]).snapshot(${JSON.stringify(executor)},{batchId:process.argv[2],taskType:'manuscript'})));}finally{store.close();}`;
  const results=await Promise.all(['batch-one','batch-two'].map(id=>exec(process.execPath,['--input-type=module','-e',script,f.root,id])));
  const batches=results.map(result=>JSON.parse(result.stdout).taskIds);
  assert.equal(batches[0].some(id=>batches[1].includes(id)),false);
  assert.deepEqual(new Set(batches.flat()),new Set(ids));
});

test('the flow helper drains its fixed batch sequentially, preserving claims, evidence and new arrivals',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t),one=f.add(),two=f.add('book-proposal');
  const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',scriptahub_task_batch_settle:'settle',scriptahub_task_claim:'claim'};
  const call=async(tool,args)=>f.service[methods[tool]](executor,args);
  const run=(op,input={})=>runBatchOperation(call,op,input,{root:f.root});
  const batch=await run('batch-start',{taskType:'add-book'});
  assert.deepEqual(new Set(batch.taskIds),new Set([one.task.id,two.task.id]));
  const later=f.add();
  assert.deepEqual(await run('batch-start',{taskType:'add-book'}),batch);
  const first=await run('batch-next');
  assert.equal(first.task.taskId,batch.taskIds[0]);
  assert.equal(first.taskDirectory,'tasks/'+first.task.taskId);
  const initialHandoff=JSON.parse(await fs.readFile(path.join(f.root,first.handoffPath),'utf8'));
  assert.equal(initialHandoff.step,'select-task');
  for(const key of ['executionId','runId','taskId','bookId']) assert.equal(initialHandoff.context[key],first.task[key]);
  assert.deepEqual(initialHandoff.context.task,JSON.parse(JSON.stringify(first.task)));
  assert.equal(initialHandoff.context.claimedPath,first.claimedPath);
  const acceptedHandoff=JSON.stringify({...initialHandoff,step:'process-content',context:{...initialHandoff.context,
    notes:'x'.repeat(128*1024),
    editorialSource:{path:first.taskDirectory+'/sources/book.html',sha256:'a'.repeat(64),language:'ro'},
    editorialResults:{summary:{path:first.taskDirectory+'/editorial/summary.html',sha256:'b'.repeat(64)}}}})+'\n';
  await fs.writeFile(path.join(f.root,first.handoffPath),acceptedHandoff);
  assert.deepEqual(await run('batch-next'),first,'a lost response or repeated selection must recover the same execution');
  assert.equal(await fs.readFile(path.join(f.root,first.handoffPath),'utf8'),acceptedHandoff,'dispatch must preserve pinned sources and accepted results byte for byte');
  assert.throws(()=>f.service.claim(executor,{batchId:batch.batchId,runId:'out-of-order',taskType:'add-book',taskId:batch.taskIds[1]}),/preceding task/);
  await fs.writeFile(path.join(f.root,first.taskDirectory,'evidence.txt'),'original evidence');
  f.store.db.prepare('INSERT INTO task_publications(execution_id,manifest,digest,retry_at) VALUES(?,?,?,?)').run(first.task.executionId,'{}','digest',0);
  assert.deepEqual(await run('batch-next'),{batchId:batch.batchId,publicationPending:true,taskId:first.task.taskId,executionId:first.task.executionId,taskDirectory:first.taskDirectory});
  assert.equal((await run('batch-status')).items.find(item=>item.taskId===batch.taskIds[1]).state,'queued');
  f.store.db.prepare('UPDATE task_publications SET retry_at=NULL WHERE execution_id=?').run(first.task.executionId);

  f.service.finish(executor,{executionId:first.task.executionId,state:'failed',error:'Conversion failed'});
  const second=await run('batch-next');
  assert.equal(second.task.taskId,batch.taskIds[1]);
  assert.deepEqual(new Set([first.task.type,second.task.type]),new Set(['scriptahub.manuscript','scriptahub.book-proposal']));
  assert.notEqual(second.task.runId,first.task.runId);
  assert.notEqual(second.taskDirectory,first.taskDirectory);
  assert.equal(await fs.readFile(path.join(f.root,first.taskDirectory,'evidence.txt'),'utf8'),'original evidence');
  f.store.cancel({id:'user:owner'},second.task.taskId);
  f.service.finish(executor,{executionId:second.task.executionId,state:'cancelled'});
  assert.equal((await run('batch-next')).closed,true);
  assert.equal((await run('batch-next')).task,null);
  assert.deepEqual(f.service.snapshot(executor,{batchId:'later-run',taskType:'manuscript'}).taskIds,[later.task.id]);
});

test('a resumed execution cannot reconstruct a missing or mismatched handoff or overwrite its evidence',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t);f.add();
  const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_claim:'claim'};
  const run=(op,input={})=>runBatchOperation(async(tool,args)=>f.service[methods[tool]](executor,args),op,input,{root:f.root});
  await run('batch-start',{taskType:'add-book'});
  const first=await run('batch-next'),filename=path.join(f.root,first.handoffPath);
  const original=await fs.readFile(filename,'utf8'),claim=await fs.readFile(path.join(f.root,first.claimedPath),'utf8');
  const evidence=path.join(f.root,first.taskDirectory,'accepted-result.html');await fs.writeFile(evidence,'accepted book');
  await fs.unlink(filename);
  await assert.rejects(run('batch-next'),/missing its durable handoff/);
  await assert.rejects(fs.stat(filename),{code:'ENOENT'});
  const wrong=JSON.parse(original);wrong.context.executionId='another-execution';
  await fs.writeFile(filename,JSON.stringify(wrong));
  await assert.rejects(run('batch-next'),/another execution/);
  assert.equal(await fs.readFile(filename,'utf8'),JSON.stringify(wrong));
  await fs.unlink(filename);await fs.symlink(evidence,filename);
  await assert.rejects(run('batch-next'),{code:'ELOOP'});
  assert.equal(await fs.readFile(evidence,'utf8'),'accepted book');
  assert.equal(await fs.readFile(path.join(f.root,first.claimedPath),'utf8'),claim);
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM events WHERE action='task.started'").get().n,1);
});

test('new handoffs cannot silently initialize over existing book artifacts',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t),submission=f.add();
  const directory=path.join(f.root,'tasks',submission.task.id);
  await fs.mkdir(directory,{recursive:true});await fs.writeFile(path.join(directory,'book.html'),'retained book');
  const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_claim:'claim'};
  const run=(op,input={})=>runBatchOperation(async(tool,args)=>f.service[methods[tool]](executor,args),op,input,{root:f.root});
  await run('batch-start',{taskType:'add-book'});
  await assert.rejects(run('batch-next'),/existing task artifacts/);
  assert.equal(await fs.readFile(path.join(directory,'book.html'),'utf8'),'retained book');
  await assert.rejects(fs.stat(path.join(directory,'run-state/handoff.json')),{code:'ENOENT'});
});

test('flow batch setup is retry safe and rejects changed task types and symlinked state',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t);f.add();
  const call=async(tool,args)=>f.service.snapshot(executor,args);
  const start=()=>runBatchOperation(call,'batch-start',{taskType:'manuscript'},{root:f.root});
  const [one,two]=await Promise.all([start(),start()]);assert.equal(one.batchId,two.batchId);
  await assert.rejects(runBatchOperation(call,'batch-start',{taskType:'edit'},{root:f.root}),/identity mismatch/);
  await fs.rename(path.join(f.root,'run-state/task-batch.json'),path.join(f.root,'original.json'));
  await fs.symlink(path.join(f.root,'original.json'),path.join(f.root,'run-state/task-batch.json'));
  await assert.rejects(start());
});

test('book workflows traverse their fixed batch using ordinary graph edges, with no RoboTeam queue extensions',async()=>{
  for (const name of ['add-books','edit-book']) {
    const graph=JSON.parse(await fs.readFile(new URL('../../flows/'+name+'.json',import.meta.url),'utf8'));
    assert.equal(graph.entryTaskId,'select-task');
    assert.equal(graph.taskQueueAgent,undefined);assert.equal(graph.taskType,undefined);
    assert.ok(graph.edges.some(edge=>['result-to-next','item-to-next'].includes(edge.id)&&edge.targetTaskId==='select-next-task'));
    assert.ok(graph.edges.some(edge=>edge.id==='batch-to-result'&&edge.targetTaskId==='batch-result'));
    assert.equal(graph.edges.filter(edge=>edge.sourceTaskId==='batch-result').length,0);
    assert.doesNotMatch(JSON.stringify(graph),/queueTask|batch management belongs to RoboTeam/);
    assert.equal(graph.skillExecution,undefined);
  }
});

test('a Cron run reusing a finished run folder starts a new batch, while an open batch resumes and status never reserves',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t),first=f.add();
  const reservations=[];
  const call=async(tool,args)=>{
    if(tool==='scriptahub_task_batch_snapshot') reservations.push(args.batchId);
    return f.service[{scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch'}[tool]](executor,args);
  };
  const run=(op,input={})=>runBatchOperation(call,op,input,{root:f.root});
  const statePath=path.join(f.root,'run-state/task-batch.json');
  const open=await run('batch-start',{taskType:'manuscript'});
  assert.deepEqual(open.taskIds,[first.task.id]);
  assert.deepEqual(await run('batch-start',{taskType:'add-book'}),open,'an open manuscript batch is resumed');
  await run('batch-close');
  const before=await fs.readFile(statePath,'utf8');reservations.length=0;
  const status=await run('batch-status');
  assert.equal(status.batchId,open.batchId);assert.equal(status.closed,true);
  assert.equal(await fs.readFile(statePath,'utf8'),before,'status never replaces the batch');
  assert.deepEqual(reservations,[open.batchId],'status only reads the stored batch');
  const later=f.add('book-proposal');
  const next=await run('batch-start',{taskType:'add-book'});
  assert.notEqual(next.batchId,open.batchId);assert.equal(next.closed,false);
  assert.deepEqual(new Set(next.taskIds),new Set([first.task.id,later.task.id]),'released and new work joins the new batch');
  assert.equal(JSON.parse(await fs.readFile(statePath,'utf8')).batchId,next.batchId);
  assert.deepEqual(await run('batch-start',{taskType:'add-book'}),next);
});

test('a deferred active book does not block other books or future batches and cannot be stolen', async t => {
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t);f.add();f.add();
  const call=async(tool,args)=>f.service[{scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',scriptahub_task_batch_settle:'settle',scriptahub_task_claim:'claim'}[tool]](executor,args);
  const run=(op,input={})=>runBatchOperation(call,op,input,{root:f.root});
  const batch=await run('batch-start',{taskType:'add-book'});
  const first=(await run('batch-next')).task;
  assert.throws(()=>f.service.closeBatch(executor,{batchId:batch.batchId,retainActive:true}),/Defer each active task/);
  await assert.rejects(run('batch-defer',{taskId:first.taskId,executionId:'wrong-execution',reason:'Wrong identity'}),/identified active item/);
  await run('batch-defer',{taskId:first.taskId,executionId:first.executionId,reason:'The child failed while processing was still active'});
  assert.equal((await run('batch-status')).deferred.length,1);
  // Restart the local helper: deferral is read from disk, not memory.
  const second=(await run('batch-next')).task;
  assert.notEqual(second.taskId,first.taskId);
  f.service.finish(executor,{executionId:second.executionId,state:'failed',error:'Only this second book failed validation'});
  const end=await run('batch-next');
  assert.equal(end.closed,true);assert.deepEqual(end.retainedTaskIds,[first.taskId]);
  assert.equal(f.service.status(executor,{executionId:first.executionId}).state,'running');
  assert.equal(f.store.db.prepare('SELECT released FROM task_batch_items WHERE batch_id=? AND task_id=?').get(batch.batchId,first.taskId).released,0);
  assert.equal(f.service.claim('agent:other/processor',{runId:'steal',taskType:'add-book'}).task,null);
  const later=f.add();
  const next=await run('batch-start',{taskType:'add-book'});
  assert.notEqual(next.batchId,batch.batchId);assert.deepEqual(next.taskIds,[later.task.id]);
  assert.equal((await run('batch-next')).task.taskId,later.task.id);
  // Recovery of the retained original execution still works after batch traversal closed.
  f.service.finish(executor,{executionId:first.executionId,state:'failed',error:'Original processing reconciled'});
  f.service.settle(executor,{batchId:batch.batchId,taskId:first.taskId,runId:first.runId});
});

for(const finalState of ['cancelled','failed','completed']) {
  test(`startup replaces an old open ${finalState}-only batch and dispatches the current queue immediately`,async t=>{
    const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
    const f=await fixture(t),old=f.add('book-proposal');
    const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',scriptahub_task_batch_settle:'settle',scriptahub_task_claim:'claim'};
    const run=(op,input={})=>runBatchOperation(async(tool,args)=>f.service[methods[tool]](executor,args),op,input,{root:f.root});
    const initial=await run('batch-start',{taskType:'add-book'}),claimed=await run('batch-next');
    await fs.writeFile(path.join(f.root,claimed.taskDirectory,'retained.txt'),'keep previous execution evidence');
    if(finalState==='cancelled') {f.store.cancel({id:'user:owner'},old.task.id);f.service.finish(executor,{executionId:claimed.task.executionId,state:'cancelled'});}
    else if(finalState==='failed')f.service.finish(executor,{executionId:claimed.task.executionId,state:'failed',error:'Existing attempt ended'});
    else {
      // This fixture isolates terminal-batch cleanup; publication itself has dedicated tests.
      f.store.db.prepare("UPDATE tasks SET state='completed' WHERE id=?").run(old.task.id);
      f.store.db.prepare('UPDATE task_executions SET finished_at=? WHERE id=?').run(new Date().toISOString(),claimed.task.executionId);
    }
    const later=f.add('book-proposal');
    assert.equal((await run('batch-status')).closed,false,'old terminal lot was not closed by the interrupted flow');
    const next=await run('batch-start',{taskType:'add-book'});
    assert.notEqual(next.batchId,initial.batchId);assert.deepEqual(next.taskIds,[later.task.id]);
    assert.equal(f.service.snapshot(executor,{batchId:initial.batchId,taskType:'add-book'}).closed,true);
    assert.equal((await run('batch-next')).task.taskId,later.task.id,'no wasted empty workflow run');
    assert.equal(await fs.readFile(path.join(f.root,claimed.taskDirectory,'retained.txt'),'utf8'),'keep previous execution evidence');
    assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM task_executions WHERE task_id=?').get(old.task.id).n,1);
  });
}

test('empty saved batches rotate at startup, while a fresh empty batch and read-only status stay unchanged',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t),calls=[];
  const run=(op,input={})=>runBatchOperation(async(tool,args)=>{calls.push(tool);return f.service[{scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch'}[tool]](executor,args);},op,input,{root:f.root});
  const empty=await run('batch-start',{taskType:'add-book'});assert.deepEqual(empty.items,[]);
  assert.equal(calls.includes('scriptahub_task_batch_close'),false);
  const later=f.add('book-proposal');
  assert.equal((await run('batch-status')).batchId,empty.batchId,'status cannot rotate an exhausted lot');
  const next=await run('batch-start',{taskType:'add-book'});
  assert.notEqual(next.batchId,empty.batchId);assert.deepEqual(next.taskIds,[later.task.id]);
});

test('startup preserves active, queued, stopped and uncertain-publication batches and excludes later arrivals',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t);f.add('book-proposal');
  const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',scriptahub_task_claim:'claim'};
  const run=(op,input={})=>runBatchOperation(async(tool,args)=>f.service[methods[tool]](executor,args),op,input,{root:f.root});
  const initial=await run('batch-start',{taskType:'add-book'});f.add('book-proposal');
  assert.deepEqual(await run('batch-start',{taskType:'add-book'}),initial,'queued reservations still belong to this fixed batch');
  const claimed=await run('batch-next');
  const stateFile=path.join(f.root,'run-state/task-batch.json'),before=await fs.readFile(stateFile,'utf8');
  assert.equal((await run('batch-start',{taskType:'add-book'})).batchId,initial.batchId,'active execution cannot be replaced');
  f.store.db.prepare('INSERT INTO task_publications(execution_id,manifest,digest,retry_at) VALUES(?,?,?,?)').run(claimed.task.executionId,'{}','digest',0);
  const pending=await run('batch-start',{taskType:'add-book'});
  assert.equal(pending.batchId,initial.batchId);assert.equal(pending.items[0].publicationPending,1);
  f.store.cancel({id:'user:owner'},claimed.task.taskId);
  assert.equal((await run('batch-start',{taskType:'add-book'})).batchId,initial.batchId,'stop_requested needs confirmation, not rollover');
  assert.equal(await fs.readFile(stateFile,'utf8'),before);
});

test('uncertain batch closure retains its identity and retries without losing queued work',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t);f.add('book-proposal');let loseClose=false;
  const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',scriptahub_task_claim:'claim'};
  const run=(op,input={})=>runBatchOperation(async(tool,args)=>{
    const result=f.service[methods[tool]](executor,args);
    if(tool==='scriptahub_task_batch_close'&&loseClose){loseClose=false;throw Error('Closure reply was lost');}
    return result;
  },op,input,{root:f.root});
  const initial=await run('batch-start',{taskType:'add-book'}),claimed=await run('batch-next');
  f.service.finish(executor,{executionId:claimed.task.executionId,state:'failed',error:'Known terminal failure'});
  const later=f.add('book-proposal'),stateFile=path.join(f.root,'run-state/task-batch.json'),before=await fs.readFile(stateFile,'utf8');
  loseClose=true;await assert.rejects(run('batch-start',{taskType:'add-book'}),/Closure reply was lost/);
  assert.equal(await fs.readFile(stateFile,'utf8'),before,'do not replace before receiving closure confirmation');
  const next=await run('batch-start',{taskType:'add-book'});
  assert.notEqual(next.batchId,initial.batchId);assert.deepEqual(next.taskIds,[later.task.id]);
  assert.equal((await run('batch-next')).task.taskId,later.task.id);
});

test('continuation closes a fixed batch without pulling in new arrivals after its last item',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t);f.add('book-proposal');
  const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',scriptahub_task_batch_settle:'settle',scriptahub_task_claim:'claim'};
  const run=(op,input={})=>runBatchOperation(async(tool,args)=>f.service[methods[tool]](executor,args),op,input,{root:f.root});
  const initial=await run('batch-start',{taskType:'add-book'}),claimed=await run('batch-next'),later=f.add('book-proposal');
  f.service.finish(executor,{executionId:claimed.task.executionId,state:'failed',error:'Completed this attempt'});
  const end=await run('batch-next');
  assert.equal(end.batchId,initial.batchId);assert.equal(end.task,null);assert.equal(end.closed,true);
  assert.equal(f.service.snapshot(executor,{batchId:'later-workflow',taskType:'add-book'}).taskIds[0],later.task.id);
});

test('a strict service refusal during exhausted-batch cleanup preserves the active execution and saved identity',async t=>{
  const {runBatchOperation}=await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const f=await fixture(t);f.add('book-proposal');let staleTerminal=false;
  const methods={scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',scriptahub_task_claim:'claim'};
  const run=(op,input={})=>runBatchOperation(async(tool,args)=>{
    const result=f.service[methods[tool]](executor,args);
    return tool==='scriptahub_task_batch_snapshot'&&staleTerminal?{...result,items:result.items.map(item=>({...item,state:'cancelled'}))}:result;
  },op,input,{root:f.root});
  const initial=await run('batch-start',{taskType:'add-book'}),claimed=await run('batch-next');
  const stateFile=path.join(f.root,'run-state/task-batch.json'),before=await fs.readFile(stateFile,'utf8');
  staleTerminal=true;
  await assert.rejects(run('batch-start',{taskType:'add-book'}),/Settle the active task/);
  assert.equal(await fs.readFile(stateFile,'utf8'),before);
  assert.equal(f.service.status(executor,{executionId:claimed.task.executionId}).state,'running');
  assert.equal(f.service.snapshot(executor,{batchId:initial.batchId,taskType:'add-book'}).closed,false);
});

test('add-books takes a newly cleared scan once before closing the original batch', async t => {
  const {runBatchOperation} = await import('../../skills/scriptahub-tasks/scripts/task-batch.mjs');
  const {recheckBatchIntake} = await import('../batch-intake.mjs');
  const f = await fixture(t);
  const ready = crypto.randomUUID(), slow = crypto.randomUUID(), late = crypto.randomUUID();
  const scanRoot = path.join(f.root,'security-firewall-input');
  const stageInput = async (id, when) => {
    const dir = path.join(scanRoot,id);
    await fs.mkdir(dir,{recursive:true});
    const manifest = path.join(dir,'input.json');
    await fs.writeFile(manifest,'{}');
    await fs.utimes(manifest,when,when);
  };
  await stageInput(ready,new Date(0));
  await stageInput(slow,new Date(0));
  const methods = {scriptahub_task_batch_snapshot:'snapshot',scriptahub_task_batch_close:'closeBatch',
    scriptahub_task_batch_settle:'settle',scriptahub_task_claim:'claim'};
  let rechecks = 0;
  const inspect = async ({submissionIds}) => {
    rechecks++;
    assert.deepEqual(new Set(submissionIds),new Set([ready,slow]));
    f.store.submit({id:ready,owner:'user:owner',createdAt:new Date().toISOString(),
      metadata:{kind:'manuscript',values:{title:'Ready from firewall'}},files:[]});
  };
  const run = (op,input={}) => runBatchOperation(async (tool,args) => {
    if (args.recheckIntake) return recheckBatchIntake(f.service,executor,args,{inspect,policy:async()=>({})});
    return f.service[methods[tool]](executor,args);
  },op,input,{root:f.root});
  const first = f.add('book-proposal');
  const initial = await run('batch-start',{taskType:'add-book'});
  await stageInput(late,new Date(Date.now()+60_000));
  const arrival = f.add('book-proposal');
  const claimed = await run('batch-next');
  assert.equal(claimed.task.taskId,first.task.id);
  assert.equal(rechecks,0);
  f.service.finish(executor,{executionId:claimed.task.executionId,state:'failed',error:'Terminal test result'});
  const newlyReady = await run('batch-next');
  assert.equal(newlyReady.batchId,initial.batchId);
  assert.equal(newlyReady.task.taskId,ready);
  assert.equal(rechecks,1);
  f.service.finish(executor,{executionId:newlyReady.task.executionId,state:'failed',error:'Terminal test result'});
  const closed = await run('batch-next');
  assert.equal(closed.closed,true);
  assert.equal(rechecks,1);
  assert.deepEqual(f.service.snapshot(executor,{batchId:'later-batch',taskType:'add-book'}).taskIds,[arrival.task.id]);
});

test('batch intake recheck leaves an enrolled proposal available to its private reader', async t => {
  const { recheckBatchIntake } = await import('../batch-intake.mjs');
  const f = await fixture(t);
  const args = { batchId: 'mixed-intake', taskType: 'add-book' };
  const proposal = crypto.randomUUID(), ordinary = crypto.randomUUID();
  assert.deepEqual(f.service.snapshot(executor, args).taskIds, []);
  const result = await recheckBatchIntake(f.service, executor, args, {
    list: async () => [proposal, ordinary],
    policy: async () => ({}),
    inspect: async ({ store }) => {
      const record = id => ({ id, owner: 'user:owner', createdAt: new Date().toISOString(),
        metadata: { kind: 'book-proposal', values: { description: 'Proposal ' + id } }, files: [] });
      const enrollment = { sourceDigest: 'a'.repeat(64), policyId: 'pilot', graphDigest: 'b'.repeat(64) };
      store.db.prepare('INSERT INTO document_reservations VALUES(?,?,?,?)')
        .run(proposal, enrollment.sourceDigest, enrollment.policyId, enrollment.graphDigest);
      store.submit(record(proposal), {}, { id: 'user:owner' }, enrollment);
      store.submit(record(ordinary));
    },
  });
  assert.deepEqual(result.taskIds, [ordinary]);
  assert.equal(f.store.db.prepare('SELECT 1 FROM task_batch_items WHERE task_id=?').get(proposal), undefined);
  assert.equal(f.service.claim(executor, { ...args, taskId: ordinary, runId: 'mixed' }).task.taskId, ordinary);
});
