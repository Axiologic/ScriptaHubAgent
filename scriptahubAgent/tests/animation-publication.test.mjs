import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {DashboardStore} from '../dashboard-store.mjs';
import {TaskExecution} from '../task-execution.mjs';
import {PublicationTransfer,sha256} from '../publication-transfer.mjs';
import {checkPublicationPackage,publicationTarget} from '../publication-policy.mjs';
import {normalizeContentBook} from '../content-v2.mjs';
import {prepareAnimation} from '../../skills/scriptahub-tasks/scripts/animation-package.mjs';
import {publishPackage} from '../../skills/scriptahub-tasks/scripts/run.mjs';
import {completeCreateBookPhase} from '../../skills/scriptahub-tasks/scripts/create-book-completion.mjs';

test('animation on the current edition is validated, staged and published without changing the revision', {skip:process.platform!=='linux' && 'Remote transfer requires Linux flock'}, async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'scripta-animation-')), prior=process.cwd();
  process.chdir(root);
  t.after(async()=>{process.chdir(prior); await fs.rm(root,{recursive:true,force:true});});
  const store=new DashboardStore(root,{manageApprovals:true}), api=new TaskExecution(store,root);
  t.after(()=>store.close());
  const admin={id:'user:owner',email:'owner@example.test',roles:['admin'],installationAdministratorId:'user:owner'};
  const bookId='bk-abc', id=randomUUID(), executor='agent:test/processor';
  store.remember(admin,[{id:bookId,title:'A book'}]);
  store.submit({id,owner:admin.id,createdAt:new Date().toISOString(),files:[],
    metadata:{kind:'animation',language:'en',bookId,submissionId:id,values:{feedback:'Animate a book'}}},{animationCost:0},admin);
  const catalogue='https://raw.githubusercontent.com/example/books/main/collection.json';
  const config={repositories:[catalogue]};
  const {task}=api.claim(executor,{runId:'film',taskType:'edit'});
  task.repositories=config.repositories;
  const {executionId,taskId,runId}=task;
  const directory='tasks/'+taskId, state=directory+'/run-state', working=directory+'/working';
  await fs.mkdir(state,{recursive:true});
  await fs.writeFile(state+'/claimed.json',JSON.stringify({task,taskDirectory:directory}));
  const destination={catalogue,branch:'main',schemaVersion:2,baseCommit:'a'.repeat(40),contentRoot:''};
  const context={executionId,taskId,runId,bookId,destination,processingMode:'process'};
  const handoff=step=>fs.writeFile(state+'/handoff.json',JSON.stringify({step,context}));
  await handoff('claim-edit');
  const status=async()=>api.status(executor,{executionId});
  await completeCreateBookPhase({directory,step:'claim-edit'},status);
  assert.equal(JSON.parse(await fs.readFile(state+'/completed/claim-edit.json')).nextEdgeId,'claim-to-animation');
  await handoff('prepare-animation');
  const original={schemaVersion:2,id:bookId,contentDirectory:'books/demo',metadata:{id:bookId,
    editions:{en:{book:'en/book.html',fullContent:'en/read.html',pdf:'en/book.pdf'}}},
    resources:{'en/read.html':'books/demo/read.html','en/book.pdf':'books/demo/book.pdf'},
    history:{bookId,currentEdition:'edition-2',editions:[{id:'edition-2'}]}};
  const bookPath='books/demo/book.json';
  const collection={schemaVersion:2,bookCount:1,books:[{id:bookId,path:bookPath,sha256:sha256(JSON.stringify(original))}]};
  const skill=fileURLToPath(new URL('../../skills/shf-presentation-creator/',import.meta.url));
  const shf=(...args)=>execFileSync(process.execPath,[skill+'scripts/shf.mjs',...args]);
  shf('compile',skill+'examples/minimal.direction.json',working);
  const input={executionId,directory,film:working+'/first-scene.shf'};
  assert.throws(()=>shf('validate',input.film,'--language=ro'),/Film language en does not match/);
  const stage=await prepareAnimation(input,status,{
    get:async url=>Response.json(url.endsWith(bookPath)?original:collection),
    validate:async ({args})=>{assert.equal(JSON.parse(shf(...args)).valid,true);return 0;}
  });
  const transfer=new PublicationTransfer(api);
  const call=async(tool,args)=>tool==='scriptahub_task_package_prepare'?transfer.prepare(executor,args,config):transfer.upload(executor,args);
  await assert.rejects(publishPackage(call,stage,{stageOnly:true}),/Validate the exact SHF/);
  const film=await fs.readFile(input.film);
  const request={skill:'shf-presentation-creator',args:['validate',working+'/animation.shf','--language=en'],
    manifestSha256:sha256(JSON.stringify([{path:'working/animation.shf',size:film.length,sha256:sha256(film)}]))};
  store.db.prepare("INSERT INTO task_processing_jobs(execution_id,job_id,executor_agent_id,request,digest,state,reserved_bytes,runtime_id,created_at,updated_at,exit_code) VALUES (?,?,?,?,?,'succeeded',0,'test','now','now',0)")
    .run(executionId,'validation',executor,JSON.stringify(request),'digest');
  await publishPackage(call,stage,{stageOnly:true});
  await completeCreateBookPhase({directory,step:'prepare-animation'},status);
  const manifest=JSON.parse(transfer.row(executionId).manifest);
  const bytes=new Map();
  for(const file of manifest.files)bytes.set(file.path,await fs.readFile(stage.packageRoot+'/'+file.path));
  const check=()=>checkPublicationPackage(manifest,publicationTarget(catalogue,'main'),bytes,collection,original);
  check();
  const result=JSON.parse(bytes.get(bookPath));
  assert.equal(normalizeContentBook(result).animation.page,'books/'+bookId+'/Animation/index.html');
  assert.deepEqual(bytes.get(result.resources[result.metadata.animation.shf]),film);
  result.metadata.animation.language='ro';
  bytes.set(bookPath,Buffer.from(JSON.stringify(result)));
  assert.throws(check,/Animation language/);
  result.metadata.animation.language='en';
  result.history.currentEdition='edition-3';
  bytes.set(bookPath,Buffer.from(JSON.stringify(result)));
  assert.throws(check,/only attach/);
  store.db.prepare("UPDATE task_publications SET receipt='{}' WHERE execution_id=?").run(executionId);
  api.finish(executor,{executionId,state:'completed',result:'Published'},{publication:true});
  assert.equal(store.book(bookId).revision,0);
});
