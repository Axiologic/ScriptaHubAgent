import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {Writable} from 'node:stream';
import {runRemoteSkill,runRemoteSequence} from '../scripts/remote-skill.mjs';
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
async function fixture(t) {
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'scripta-remote-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const task=path.join(root,'tasks/a');await fs.mkdir(path.join(task,'run-state'),{recursive:true});await fs.writeFile(path.join(task,'run-state/claimed.json'),JSON.stringify({task:{executionId:'e',taskId:'a'},taskDirectory:'tasks/a'}));await fs.writeFile(path.join(task,'input'),'before');
 const sources=path.join(root,'sources');await fs.mkdir(path.join(sources,'pdf2html'),{recursive:true});await fs.writeFile(path.join(sources,'pdf2html/SKILL.md'),'---\nname: pdf2html\n---\n');
 let prepare,uploads=[],edit=false; const output=Buffer.from('after');
 const call=async(tool,arg)=>{if(tool==='scriptahub_skills_preflight')return {ok:true,skillCommands:{pdf2html:['doctor','prepare','other','check']}};if(tool.endsWith('_prepare')){prepare=arg;return {state:'uploading'};}if(tool.endsWith('_upload')){uploads.push(arg);return {nextOffset:arg.offset+Buffer.from(arg.data,'base64').length};}if(tool.endsWith('_start')){if(edit)await fs.writeFile(path.join(task,'input'),'editor');return {state:'succeeded',exitCode:0,resultDigest:'b'.repeat(64),diagnosticsComplete:true};}if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:[{path:'input',size:output.length,sha256:hash(output)}],nextCursor:null};if(tool.endsWith('_release'))return {jobId:arg.jobId,state:'succeeded',resultDigest:arg.resultDigest,cleanupPending:false,artifactsReleased:true};if(tool.endsWith('_read')){const b=arg.kind==='file'?output:Buffer.alloc(0);return {data:b.toString('base64'),encoding:'base64',size:b.length,sha256:hash(b),offset:0,nextOffset:b.length,eof:true};}throw new Error(tool);};
 const sink=new Writable({write(c,e,done){done();}});return {root,task,sources,call,sink,uploads,get prepare(){return prepare;},set edit(v){edit=v;}};
}
test('a verified result is usable while the service finishes cleanup', async t => {
 const f = await fixture(t);
 const call = (tool, args) => tool.endsWith('_release')
   ? {jobId:args.jobId,resultDigest:args.resultDigest,cleanupPending:true,artifactsReleased:false}
   : f.call(tool,args);
 const input = {executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']};
 assert.equal(await runRemoteSkill(input,call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),0);
 assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'after');
 await assert.rejects(fs.stat(path.join(f.task,'run-state/remote-processing/pending.json')),{code:'ENOENT'});
});

test('only an installed incomplete layout correction is merged with its original exit code', async t => {
  for (const installed of [true,false]) {
    const f = await fixture(t);
    await fs.mkdir(path.join(f.task,'sources'));
    await fs.mkdir(path.join(f.sources,'validate-book'));
    await fs.writeFile(path.join(f.sources,'validate-book/SKILL.md'),'---\nname: validate-book\n---\n');
    const state = {state:'failed',exitCode:3,resultDigest:'b'.repeat(64),diagnosticsComplete:true};
    const call = async (tool,arg) => {
      if (tool.endsWith('_preflight')) return {ok:true,skillCommands:{'validate-book':['complete']}};
      if (tool.endsWith('_start')) return state;
      if (tool.endsWith('_result') || tool.endsWith('_release')) return {...await f.call(tool,arg),...state};
      if (tool.endsWith('_read') && arg.kind === 'stdout') {
        const bytes = Buffer.from(JSON.stringify({scope:'layout_and_structure',status:'completed_with_errors',installed,findings:3}));
        return {data:bytes.toString('base64'),encoding:'base64',size:bytes.length,sha256:hash(bytes),offset:0,nextOffset:bytes.length,eof:true};
      }
      return f.call(tool,arg);
    };
    const code = await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'validate-book',args:['complete','tasks/a/sources']},
      call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink});
    assert.equal(code,3);
    assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),installed ? 'after' : 'before');
  }
});

test('help reads the service contract without creating a job, journal or uploads',async t=>{
 const f=await fixture(t),calls=[];let output='';
 const stdout=new Writable({write(chunk,encoding,done){output+=chunk;done();}});
 const result=await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['--help']},async(tool,arg)=>{calls.push(tool);return f.call(tool,arg);},{root:f.root,sourceRoot:f.sources,stdout,stderr:f.sink});
 assert.equal(result,0);assert.deepEqual(calls,['scriptahub_skills_preflight']);
 assert.deepEqual(JSON.parse(output).commands,['doctor','prepare','other','check']);
 await assert.rejects(fs.stat(path.join(f.task,'run-state/remote-processing/pending.json')),{code:'ENOENT'});
 assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'before');assert.equal(f.uploads.length,0);
});
test('unsupported fresh commands are rejected before snapshot or pending journal creation',async t=>{
 const f=await fixture(t);
 await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['unknown']},f.call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/Supported commands: doctor, prepare, other, check/);
 assert.equal(f.prepare,undefined);assert.equal(f.uploads.length,0);
 await assert.rejects(fs.stat(path.join(f.task,'run-state/remote-processing/pending.json')),{code:'ENOENT'});
});
test('a fresh explicit admission rejection is archived and does not block the next valid command',async t=>{
 const f=await fixture(t),input={executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},options={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};
 const call=async(tool,arg)=>{if(tool.endsWith('_prepare'))throw Object.assign(Error('Invalid skill command'),{status:400,code:'invalid',admissionRejected:true});return f.call(tool,arg);};
 await assert.rejects(runRemoteSkill(input,call,options),/Invalid skill command/);
 const control=path.join(f.task,'run-state/remote-processing'),files=await fs.readdir(control);
 assert.equal(files.includes('pending.json'),false);assert.equal(files.filter(name=>name.endsWith('.rejected.json')).length,1);
 assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'before');
 assert.equal(await runRemoteSkill(input,f.call,options),0);
});
test('an uncertain admission keeps the journal and resumes with the same job identity',async t=>{
 const f=await fixture(t),input={executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},options={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};
 const call=async(tool,arg)=>{if(tool.endsWith('_prepare'))throw Error('Connection timed out');return f.call(tool,arg);};
 await assert.rejects(runRemoteSkill(input,call,options),/Connection timed out/);
 const pending=JSON.parse(await fs.readFile(path.join(f.task,'run-state/remote-processing/pending.json'),'utf8'));
 await assert.rejects(runRemoteSkill({...input,args:['other']},f.call,options),/Reconcile the pending/);
 assert.equal(await runRemoteSkill(input,f.call,options),0);assert.equal(f.prepare.jobId,pending.jobId);
});
test('remote execution binds the task, uploads manifest, and merges verified outputs',async t=>{const f=await fixture(t);const result=await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},f.call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink});assert.equal(result,0);assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'after');assert.equal(f.prepare.virtualCwd,await fs.realpath(f.root));assert.ok(f.uploads.some(x=>x.kind==='manifest'));assert.ok(f.uploads.some(x=>x.kind==='file'&&x.path==='input'));});
test('local edits detected before merge remain intact and leave the job pending',async t=>{const f=await fixture(t);f.edit=true;await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},f.call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/conflicts/);assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'editor');await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['other']},f.call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/pending/);});

import {mergeRemoteOutput,guardRemoteBackups} from '../scripts/remote-skill.mjs';
async function mergeFixture(t,{deletion=false,empty=false}={}) {
 const f=await fixture(t),control=path.join(f.task,'run-state/remote-processing'),job=path.join(control,'job1');await fs.mkdir(job,{recursive:true});
 const original=Buffer.from('before'),result=Buffer.from(empty?'':'after');
 await fs.writeFile(path.join(job,hash('input')),result);
 const journal={command:{executionId:'e'},files:[{path:'input',size:original.length,sha256:hash(original)}],output:deletion?[]:[{path:'input',size:result.length,sha256:hash(result)}]};
 const journalPath=path.join(control,'pending.json');await fs.writeFile(journalPath,JSON.stringify(journal));
 return {...f,job,journal,journalPath,result,run:hook=>mergeRemoteOutput({taskRoot:f.task,jobDir:job,journalPath,journal,hook})};
}
test('edit between precheck and move remains in retained original',async t=>{const f=await mergeFixture(t);await assert.rejects(f.run(async stage=>{if(stage==='before-move')await fs.writeFile(path.join(f.task,'input'),'editor');}),/Captured original changed/);const backup=path.join(f.job,f.journal.items[0].backup);assert.equal(await fs.readFile(backup,'utf8'),'editor');assert.equal(await fs.readFile(path.join(f.job,hash('input')),'utf8'),'after');});
test('old descriptor writes remain reachable and block later processing',async t=>{const f=await mergeFixture(t);const fd=await fs.open(path.join(f.task,'input'),'r+');await f.run();await fs.rm(f.journalPath);await fd.write('editor',0,'utf8');await fd.close();await assert.rejects(guardRemoteBackups(f.root,'e'),/Retained original changed/);assert.equal(await fs.readFile(path.join(f.job,f.journal.items[0].backup),'utf8'),'editor');assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'after');});
test('recreated canonical path is never overwritten',async t=>{const f=await mergeFixture(t);await assert.rejects(f.run(async stage=>{if(stage==='captured')await fs.writeFile(path.join(f.task,'input'),'new edit');}),/conflicts/);assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'new edit');assert.equal(await fs.readFile(path.join(f.job,f.journal.items[0].backup),'utf8'),'before');});
test('remote deletion retains original and empty output installs',async t=>{const d=await mergeFixture(t,{deletion:true});await d.run();await assert.rejects(fs.stat(path.join(d.task,'input')),{code:'ENOENT'});assert.equal(await fs.readFile(path.join(d.job,d.journal.items[0].backup),'utf8'),'before');const e=await mergeFixture(t,{empty:true});await e.run();assert.equal((await fs.stat(path.join(e.task,'input'))).size,0);});
for(const boundary of ['intent','moved','captured','before-install','installed','unlinked-temp','progress']) test('recovers interruption at '+boundary,async t=>{const f=await mergeFixture(t);await assert.rejects(f.run(async stage=>{if(stage===boundary)throw new Error('crash');}),/crash/);const persisted=JSON.parse(await fs.readFile(f.journalPath,'utf8'));await mergeRemoteOutput({taskRoot:f.task,jobDir:f.job,journalPath:f.journalPath,journal:persisted});assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'after');assert.equal(await fs.readFile(path.join(f.job,persisted.items[0].backup),'utf8'),'before');});
test('partial multi-file merge resumes without discarding either original',async t=>{const f=await mergeFixture(t);await fs.writeFile(path.join(f.task,'second'),'old two');await fs.writeFile(path.join(f.job,hash('second')),'new two');f.journal.files.push({path:'second',size:7,sha256:hash('old two')});f.journal.output.push({path:'second',size:7,sha256:hash('new two')});await assert.rejects(f.run(async(stage,item)=>{if(stage==='progress'&&item.name==='input')throw new Error('crash');}),/crash/);const persisted=JSON.parse(await fs.readFile(f.journalPath,'utf8'));await mergeRemoteOutput({taskRoot:f.task,jobDir:f.job,journalPath:f.journalPath,journal:persisted});assert.equal(await fs.readFile(path.join(f.task,'second'),'utf8'),'new two');for(const item of persisted.items)assert.equal(await fs.readFile(path.join(f.job,item.backup),'utf8'),item.name==='input'?'before':'old two');});
test('pending and modified backups block package verification and new submission',async t=>{const f=await mergeFixture(t);const {verifyPackage}=await import('../scripts/workflow-checks.mjs');const {publishPackage}=await import('../scripts/run.mjs');const previous=process.cwd();process.chdir(f.root);try {await assert.rejects(verifyPackage({executionId:'e'}),/Pending remote/);await assert.rejects(publishPackage(()=>{throw new Error('called');},{executionId:'e'}),/Pending remote/);await f.run();await fs.rm(f.journalPath);await fs.writeFile(path.join(f.job,f.journal.items[0].backup),'late');await assert.rejects(verifyPackage({executionId:'e'}),/Retained original changed/);await assert.rejects(publishPackage(()=>{throw new Error('called');},{executionId:'e'}),/Retained original changed/);}finally{process.chdir(previous);}});
for(const [label,files] of [
 ['one file over 512 MiB',[{path:'huge',size:512*1024*1024+1,sha256:'a'.repeat(64)}]],
 ['total over 4 GiB',Array.from({length:9},(_,i)=>({path:'file'+i,size:512*1024*1024,sha256:'a'.repeat(64)}))],
 ['more than 10000 files',Array.from({length:10001},(_,i)=>({path:'file'+i,size:0,sha256:'a'.repeat(64)}))],
]) test('rejects result inventory with '+label+' before download',async t=>{const f=await fixture(t);let reads=0;const call=async(tool,arg)=>{if(tool.endsWith('_result')){const cursor=arg.cursor||0;return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:files.slice(cursor,cursor+100),nextCursor:cursor+100<files.length?cursor+100:null};}if(tool.endsWith('_read'))reads++;return f.call(tool,arg);};await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/inventory exceeds/);assert.equal(reads,0);});
test('publication retry reports local conflict and reconciles only the registered package',async t=>{const f=await mergeFixture(t);const {retryPublication}=await import('../scripts/run.mjs');const calls=[];let warning='';const stderr=new Writable({write(chunk,encoding,done){warning+=chunk;done();}});const receipt=await retryPublication(async(tool,input)=>{calls.push({tool,input});return {receipt:'confirmed'};},{executionId:'e',inventory:'ignored'}, {root:f.root,stderr});assert.deepEqual(receipt,{receipt:'confirmed'});assert.deepEqual(calls,[{tool:'scriptahub_task_publish',input:{executionId:'e',action:'confirm'}}]);assert.match(warning,/Pending remote processing/);});
for(const phase of ['inventory-directory','before-upload']) test('directory swap during '+phase+' cannot read outside files',async t=>{const f=await fixture(t),dir=path.join(f.task,'data'),outside=path.join(f.root,'outside');await fs.mkdir(dir);await fs.mkdir(outside);await fs.writeFile(path.join(dir,'input'),'public');await fs.writeFile(path.join(outside,'input'),'secret');let switched=false;const hook=async(stage,name)=>{if(!switched&&stage===phase&&(phase==='inventory-directory'?name==='data':name==='data/input')){switched=true;await fs.rename(dir,dir+'-old');await fs.symlink(outside,dir);}};await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},f.call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink,hook}));assert.equal(switched,true);assert.equal(await fs.readFile(path.join(outside,'input'),'utf8'),'secret');assert.ok(!f.uploads.some(x=>x.kind==='file'&&Buffer.from(x.data,'base64').includes('secret')));});
for(const phase of ['before-move','before-install']) test('directory swap during '+phase+' cannot mutate outside files',async t=>{const f=await mergeFixture(t),dir=path.join(f.task,'data'),outside=path.join(f.root,'outside');await fs.mkdir(dir);await fs.mkdir(outside);await fs.rename(path.join(f.task,'input'),path.join(dir,'input'));await fs.writeFile(path.join(outside,'input'),'secret');await fs.rename(path.join(f.job,hash('input')),path.join(f.job,hash('data/input')));f.journal.files[0].path='data/input';f.journal.output[0].path='data/input';await assert.rejects(f.run(async stage=>{if(stage===phase){await fs.rename(dir,dir+'-old');await fs.symlink(outside,dir);}}));assert.equal(await fs.readFile(path.join(outside,'input'),'utf8'),'secret');});
test('one owner persists job identity across lost admission and concurrent attempts',async t=>{const f=await fixture(t);let release,entered;const seen=new Promise(r=>entered=r),gate=new Promise(r=>release=r),jobs=[];let first=true;const call=async(tool,arg)=>{if(tool.endsWith('_prepare')){jobs.push(arg.jobId);if(first){first=false;entered();await gate;throw new Error('lost response');}}return f.call(tool,arg);};const input={executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},opts={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};const pending=runRemoteSkill(input,call,opts);await seen;const second=runRemoteSkill(input,call,opts);assert.equal(jobs.length,1);release();await assert.rejects(pending,/lost response/);assert.equal(await second,0);assert.equal(jobs.length,2);assert.equal(jobs[0],jobs[1]);});
test('lock remains held throughout merge and blocks a second command',async t=>{const f=await fixture(t);let entered,release;const seen=new Promise(r=>entered=r),gate=new Promise(r=>release=r);const input={executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},opts={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};const first=runRemoteSkill(input,f.call,{...opts,hook:async stage=>{if(stage==='before-install'){entered();await gate;}}});await seen;const second=runRemoteSkill(input,f.call,opts);release();assert.equal(await first,0);assert.equal(await second,0);});
for(const which of ['inventory','claimed','pending']) test('FIFO without writer in '+which+' fails before job admission or uploads',async t=>{const {execFileSync,spawnSync}=await import('node:child_process');const f=await fixture(t);let fifo;if(which==='inventory')fifo=path.join(f.task,'fifo');else if(which==='claimed'){fifo=path.join(f.task,'run-state/claimed.json');await fs.unlink(fifo);}else{const control=path.join(f.task,'run-state/remote-processing');await fs.mkdir(control);fifo=path.join(control,'pending.json');}execFileSync('/usr/bin/mkfifo',[fifo]);const moduleUrl=new URL('../scripts/remote-skill.mjs',import.meta.url).href;const script=`import {runRemoteSkill,runRemoteSequence} from ${JSON.stringify(moduleUrl)};let calls=0;try{await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},async(tool)=>{if(tool==='scriptahub_skills_preflight')return {ok:true,skillCommands:{pdf2html:['prepare']}};calls++;throw Error('unexpected service call')},{root:process.argv[1],sourceRoot:process.argv[2]});console.log('unexpected success')}catch(e){console.log('rejected',calls,e.message)}`;const child=spawnSync(process.execPath,['--input-type=module','-e',script,f.root,f.sources],{encoding:'utf8',timeout:3000});assert.equal(child.error,undefined,child.error?.message);assert.equal(child.status,0,child.stderr);assert.match(child.stdout,/rejected 0 /);});
for(const operation of ['verify','publish']) test(operation+' holds processing lock from guard until completion',async t=>{const f=await fixture(t),{verifyPackage}=await import('../scripts/workflow-checks.mjs'),{publishPackage}=await import('../scripts/run.mjs');let entered,release;const seen=new Promise(r=>entered=r),gate=new Promise(r=>release=r),previous=process.cwd();process.chdir(f.root);try{const hook=async()=>{entered();await gate;};const operationPromise=operation==='verify'?verifyPackage({executionId:'e',packageRoot:'missing'},{hook}):publishPackage(async()=>{throw Error('unexpected');},{executionId:'e',inventory:'missing'},{hook});await seen;const waiting=runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},f.call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink});release();await assert.rejects(operationPromise);assert.equal(await waiting,0);}finally{release?.();process.chdir(previous);}});
for(const operation of ['verify','publish']) test(operation+' waits while remote merge owns processing lock',async t=>{const f=await fixture(t),{verifyPackage}=await import('../scripts/workflow-checks.mjs'),{publishPackage}=await import('../scripts/run.mjs');let entered,release;const seen=new Promise(r=>entered=r),gate=new Promise(r=>release=r),previous=process.cwd();process.chdir(f.root);try{const pending=runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},f.call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink,hook:async stage=>{if(stage==='before-install'){entered();await gate;}}});await seen;const verification=assert.rejects(operation==='verify'?verifyPackage({executionId:'e'}):publishPackage(async()=>{throw Error('unexpected');},{executionId:'e'}),/relative/);release();assert.equal(await pending,0);await verification;}finally{release?.();process.chdir(previous);}});
for(const outcome of ['succeeded','failed','cancelled','interrupted']) test('lost release reply resumes '+outcome+' without reading deleted service artifacts',async t=>{const f=await fixture(t),calls=[],code=outcome==='succeeded'?0:outcome==='failed'?7:1,digest='c'.repeat(64);let released=false,lose=true;const call=async(tool,arg)=>{calls.push({tool,arg});if(tool.endsWith('_release')){released=true;if(lose){lose=false;throw new Error('lost release response');}return {jobId:arg.jobId,state:outcome,resultDigest:digest,cleanupPending:false,artifactsReleased:true};}if(released)throw new Error('service bytes were already deleted');if(tool.endsWith('_start'))return {state:outcome,exitCode:code,resultDigest:digest,diagnosticsComplete:true};if(tool.endsWith('_result'))return {state:outcome,resultDigest:digest,diagnosticsComplete:true,files:[{path:'input',size:5,sha256:hash('after')}],nextCursor:null};return f.call(tool,arg);};const input={executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},opts={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};await assert.rejects(runRemoteSkill(input,call,opts),/lost release response/);const pending=JSON.parse(await fs.readFile(path.join(f.task,'run-state/remote-processing/pending.json'),'utf8'));assert.equal(pending.phase,'release_pending');assert.equal(pending.release.resultDigest,digest);assert.equal(pending.release.exitCode,code);assert.equal((await fs.readFile(path.join(f.task,'input'),'utf8')),outcome==='succeeded'?'after':'before');const checkpoint=calls.length;assert.equal(await runRemoteSkill(input,call,opts),code);assert.deepEqual(calls.slice(checkpoint).map(x=>x.tool),['scriptahub_skill_job_release']);assert.deepEqual(calls.at(-1).arg,{executionId:'e',jobId:pending.jobId,resultDigest:digest});await assert.rejects(fs.stat(path.join(f.task,'run-state/remote-processing/pending.json')),{code:'ENOENT'});const receipt=JSON.parse(await fs.readFile(path.join(f.task,'run-state/remote-processing',pending.jobId,'result.json'),'utf8'));assert.equal(receipt.state,outcome);assert.equal(receipt.files[0].sha256,hash('after'));});
test('failed diagnostics with unavailable coverage remain local and remote without release',async t=>{const f=await fixture(t);let released=false;const call=async(tool,arg)=>{if(tool.endsWith('_release')){released=true;throw Error('unexpected release');}if(tool.endsWith('_start'))return {state:'failed',exitCode:4,resultDigest:'b'.repeat(64),diagnosticsComplete:false};if(tool.endsWith('_result'))return {state:'failed',resultDigest:'b'.repeat(64),diagnosticsComplete:false,files:[],nextCursor:null};return f.call(tool,arg);};await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/diagnostics are incomplete/);assert.equal(released,false);const pending=JSON.parse(await fs.readFile(path.join(f.task,'run-state/remote-processing/pending.json'),'utf8'));assert.notEqual(pending.phase,'release_pending');assert.equal(JSON.parse(await fs.readFile(path.join(f.task,'run-state/remote-processing',pending.jobId,'result.json'),'utf8')).diagnosticsComplete,false);});
test('failed output download and merge conflict never release server evidence',async t=>{for(const mode of ['read-failure','conflict']){const f=await fixture(t);let released=false;if(mode==='conflict')f.edit=true;const call=async(tool,arg)=>{if(tool.endsWith('_release')){released=true;throw Error('unexpected release');}if(mode==='read-failure'&&tool.endsWith('_read')&&arg.kind==='file')throw Error('download failed');return f.call(tool,arg);};await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),mode==='conflict'?/conflicts/:/download failed/);assert.equal(released,false);assert.notEqual(JSON.parse(await fs.readFile(path.join(f.task,'run-state/remote-processing/pending.json'),'utf8')).phase,'release_pending');}});
test('failed job retains verified nonempty logs, output and original exit before release',async t=>{const f=await fixture(t);let stdout='',stderr='',acked=false;const streams={stdout:new Writable({write(c,e,done){stdout+=c;done();}}),stderr:new Writable({write(c,e,done){stderr+=c;done();}})};const call=async(tool,arg)=>{if(tool.endsWith('_start'))return {state:'failed',exitCode:9,resultDigest:'d'.repeat(64),diagnosticsComplete:true,reason:'worker failed'};if(tool.endsWith('_result'))return {state:'failed',resultDigest:'d'.repeat(64),diagnosticsComplete:true,files:[{path:'input',size:5,sha256:hash('after')}],nextCursor:null};if(tool.endsWith('_read')&&arg.kind!=='file'){const bytes=Buffer.from(arg.kind==='stdout'?'worker output':'worker error');return {data:bytes.toString('base64'),encoding:'base64',size:bytes.length,sha256:hash(bytes),offset:0,nextOffset:bytes.length,eof:true};}if(tool.endsWith('_release')){acked=true;const dir=path.join(f.task,'run-state/remote-processing',arg.jobId);assert.equal(await fs.readFile(path.join(dir,'stdout'),'utf8'),'worker output');assert.equal(await fs.readFile(path.join(dir,'stderr'),'utf8'),'worker error');assert.equal(await fs.readFile(path.join(dir,hash('input')),'utf8'),'after');const receipt=JSON.parse(await fs.readFile(path.join(dir,'result.json'),'utf8'));assert.equal(receipt.exitCode,9);assert.equal(receipt.logs.stderr.sha256,hash('worker error'));return {jobId:arg.jobId,state:'failed',resultDigest:arg.resultDigest,cleanupPending:false,artifactsReleased:true};}return f.call(tool,arg);};assert.equal(await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,...streams}),9);assert.equal(acked,true);assert.equal(stdout,'worker output');assert.equal(stderr,'worker error');assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'before');});

import {releaseIncompleteRemote} from '../scripts/remote-skill.mjs';
async function incompleteFixture(t,{complete=false}={}) {
 const f=await fixture(t),calls=[];let finished=false,statusReleased=false,released=false,loseRelease=false,failLogs=null,failResult=null;
 const base=async(tool,arg)=>{calls.push(tool.replace('scriptahub_skill_job_',''));
  if(tool.endsWith('_start'))return {state:'failed',exitCode:4,resultDigest:'b'.repeat(64),diagnosticsComplete:false};
  if(tool.endsWith('_status'))return {state:'failed',exitCode:4,reason:'Supervisor restarted',resultDigest:'b'.repeat(64),diagnosticsComplete:finished&&complete,...(finished&&statusReleased?{artifactsReleased:true}:{})};
  const absentReply=()=>({absent:true,jobId:arg.jobId,state:'failed',resultDigest:'b'.repeat(64),diagnosticsComplete:false,...(failResult==='unretrievable'?{outputsUnretrievable:true}:{})});
  if(tool.endsWith('_result')&&finished&&failResult){if(failResult==='absent'||failResult==='unretrievable')return absentReply();throw failResult;}
  if(tool.endsWith('_result'))return {state:'failed',resultDigest:'b'.repeat(64),diagnosticsComplete:finished&&complete,files:[{path:'input',size:5,sha256:hash('after')}],nextCursor:null};
  if(tool.endsWith('_read')&&arg.kind!=='file'){if(finished&&failLogs){if(failLogs==='absent')return absentReply();throw failLogs;}const b=Buffer.from(arg.kind==='stdout'?'partial output':'');return {data:b.toString('base64'),encoding:'base64',size:b.length,sha256:hash(b),offset:0,nextOffset:b.length,eof:true};}
  if(tool.endsWith('_release')){
   const dir=path.join(f.task,'run-state/remote-processing',arg.jobId);
   assert.equal(arg.resultDigest,'b'.repeat(64));assert.equal(JSON.parse(await fs.readFile(path.join(dir,'result.json'),'utf8')).diagnosticsComplete,false);assert.equal(await fs.readFile(path.join(dir,hash('input')),'utf8'),'after');
   released=true;if(loseRelease){loseRelease=false;throw new Error('lost release response');}
   return {jobId:arg.jobId,state:'failed',resultDigest:arg.resultDigest,cleanupPending:false,artifactsReleased:true};}
  return f.call(tool,arg);};
 await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},base,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/diagnostics are incomplete/);
 calls.length=0;finished=true;
 return {...f,base,calls,run:()=>releaseIncompleteRemote({executionId:'e',taskDirectory:'tasks/a'},base,{root:f.root}),get released(){return released;},set loseRelease(v){loseRelease=v;},set failLogs(v){failLogs=v;},set failResult(v){failResult=v;},set statusReleased(v){statusReleased=v;},pending:()=>path.join(f.task,'run-state/remote-processing/pending.json')};
}
test('release-incomplete retains verified evidence, then releases with the stored digest and clears the journal',async t=>{
 const f=await incompleteFixture(t);assert.equal(await f.run(),4);assert.equal(f.released,true);
 await assert.rejects(fs.stat(f.pending()),{code:'ENOENT'});assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'before');
 assert.ok(f.calls.indexOf('read')<f.calls.indexOf('release'));
});
test('release-incomplete resumes a lost release reply and refuses complete diagnostics or an unreleasable journal',async t=>{
 const f=await incompleteFixture(t);f.loseRelease=true;await assert.rejects(f.run(),/lost release/);
 assert.equal(JSON.parse(await fs.readFile(f.pending(),'utf8')).phase,'release_pending');
 f.calls.length=0;assert.equal(await f.run(),4);assert.deepEqual(f.calls,['release']);await assert.rejects(fs.stat(f.pending()),{code:'ENOENT'});
 const g=await incompleteFixture(t,{complete:true});await assert.rejects(g.run(),/diagnostics are complete/);assert.equal(g.released,false);assert.ok(await fs.stat(g.pending()));
 await assert.rejects(releaseIncompleteRemote({executionId:'e',taskDirectory:'tasks/b'},g.base,{root:g.root}),/No pending|ENOENT/);
});
const transientError=()=>new Error('Processing log is unavailable');
const remoteDir=f=>path.join(f.task,'run-state/remote-processing');
const jobName=async f=>(await fs.readdir(remoteDir(f),{withFileTypes:true})).find(e=>e.isDirectory()).name;
test('release-incomplete keeps verified local logs and records them when the service reports them absent',async t=>{
 const f=await incompleteFixture(t);f.failLogs='absent';assert.equal(await f.run(),4);
 const dir=path.join(remoteDir(f),await jobName(f));assert.equal(f.released,true);await assert.rejects(fs.stat(f.pending()),{code:'ENOENT'});
 assert.equal(await fs.readFile(path.join(dir,'stdout'),'utf8'),'partial output');
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'result.json'),'utf8')).logs.stdout,{size:14,sha256:hash('partial output')});
});
test('release-incomplete fails closed on a transient log error and leaves local evidence and the journal intact',async t=>{
 const f=await incompleteFixture(t);const before=await fs.readFile(f.pending(),'utf8');f.failLogs=transientError();
 await assert.rejects(f.run(),/unavailable/);assert.equal(f.released,false);assert.equal(await fs.readFile(f.pending(),'utf8'),before);
 const dir=path.join(remoteDir(f),await jobName(f));assert.equal(await fs.readFile(path.join(dir,'stdout'),'utf8'),'partial output');
 assert.deepEqual((await fs.readdir(dir)).filter(n=>n.endsWith('.tmp')),[]);
 f.failLogs=null;assert.equal(await f.run(),4);assert.equal(f.released,true);
});
test('release-incomplete fails closed on a transient inventory error and releases when the inventory is explicitly absent',async t=>{
 const f=await incompleteFixture(t);const before=await fs.readFile(f.pending(),'utf8'),dir=path.join(remoteDir(f),await jobName(f)),receipt=await fs.readFile(path.join(dir,'result.json'),'utf8');
 f.failResult=transientError();await assert.rejects(f.run(),/unavailable/);assert.equal(f.released,false);assert.equal(await fs.readFile(f.pending(),'utf8'),before);assert.equal(await fs.readFile(path.join(dir,'result.json'),'utf8'),receipt);
 f.failResult=Object.assign(new Error('plain'),{});await assert.rejects(f.run(),/plain/);assert.equal(f.released,false);
 f.failResult='absent';assert.equal(await f.run(),4);assert.equal(f.released,true);
 // The earlier verified output list is kept rather than replaced by an empty one.
 const kept=JSON.parse(await fs.readFile(path.join(dir,'result.json'),'utf8'));assert.equal(kept.inventoryUnavailable,true);assert.equal(kept.files.length,1);
});
test('a failed replacement download never removes an existing local output file',async t=>{
 const f=await incompleteFixture(t);const dir=path.join(remoteDir(f),await jobName(f)),file=path.join(dir,hash('input'));
 await fs.writeFile(file,'stale');
 const call=async(tool,arg)=>{if(tool.endsWith('_read')&&arg.kind==='file')throw transientError();return f.base(tool,arg);};
 await assert.rejects(releaseIncompleteRemote({executionId:'e',taskDirectory:'tasks/a'},call,{root:f.root}),/unavailable/);
 assert.equal(f.released,false);assert.equal(await fs.readFile(file,'utf8'),'stale');assert.deepEqual((await fs.readdir(dir)).filter(n=>n.endsWith('.tmp')),[]);
 assert.equal(await f.run(),4);assert.equal(await fs.readFile(file,'utf8'),'after');
});
test('an absent reply must carry the job digest and incomplete diagnostics',async t=>{
 const f=await incompleteFixture(t);const dir=path.join(remoteDir(f),await jobName(f));
 for(const forged of [{resultDigest:'c'.repeat(64)},{diagnosticsComplete:true},{state:'succeeded'}]) {
  const call=async(tool,arg)=>tool.endsWith('_read')&&arg.kind==='stdout'?{absent:true,state:'failed',resultDigest:'b'.repeat(64),diagnosticsComplete:false,...forged}:f.base(tool,arg);
  await assert.rejects(releaseIncompleteRemote({executionId:'e',taskDirectory:'tasks/a'},call,{root:f.root}),/absent/);
 }
 assert.equal(f.released,false);assert.equal(await fs.readFile(path.join(dir,'stdout'),'utf8'),'partial output');
});

test('release-incomplete records outputsUnretrievable from an explicit service flag',async t=>{
 const f=await incompleteFixture(t);const dir=path.join(remoteDir(f),await jobName(f));
 f.failResult='unretrievable';assert.equal(await f.run(),4);assert.equal(f.released,true);
 const receipt=JSON.parse(await fs.readFile(path.join(dir,'result.json'),'utf8'));assert.equal(receipt.outputsUnretrievable,true);assert.equal(receipt.inventoryUnavailable,true);
});
test('release-incomplete clears the journal of a job the service already released without fetching or releasing again',async t=>{
 const f=await incompleteFixture(t);const dir=path.join(remoteDir(f),await jobName(f));f.statusReleased=true;f.calls.length=0;
 assert.equal(await f.run(),4);assert.deepEqual(f.calls,['status']);assert.equal(f.released,false);await assert.rejects(fs.stat(f.pending()),{code:'ENOENT'});
 const receipt=JSON.parse(await fs.readFile(path.join(dir,'result.json'),'utf8'));assert.equal(receipt.artifactsReleased,true);assert.equal(receipt.files.length,1);assert.equal(await fs.readFile(path.join(dir,'stdout'),'utf8'),'partial output');
});
// End to end through the real tool wrapper and supervisor IPC. Ploinky turns a non-zero tool exit into an error carrying
// only a message and a zero exit into text content, so the call below reproduces exactly that mapping.
import {spawn} from 'node:child_process';
import {unwrap} from '../scripts/run.mjs';
test('tool errors retain their real message and admission status',()=>{
 const payload={error:'Invalid skill command',status:400,code:'invalid',admissionRejected:true};
 for(const response of [{content:[{type:'text',text:JSON.stringify(payload)}]},{isError:true,content:[{type:'text',text:JSON.stringify(payload)}]}]) {
  assert.throws(()=>unwrap(response),error=>error.message===payload.error&&error.status===400&&error.code==='invalid'&&error.admissionRejected===true);
 }
 assert.throws(()=>unwrap({isError:true,message:'Access denied'}),/Access denied/);
 assert.throws(()=>unwrap({content:[]}),/Invalid ScriptaHub response/);
 assert.deepEqual(unwrap({ok:true,message:'Display text'}),{ok:true,message:'Display text'});
});
import {ProcessingService} from '../../../scriptahubAgent/processing-service.mjs';
import {runtimeFixture} from '../../../scriptahubAgent/tests/runtime-fixture.mjs';
test('absence and transient errors cross the real tool wrapper and supervisor correctly',async t=>{
 const f=await fixture(t),data=path.join(f.root,'servicedata'),stubRoot=path.join(f.root,'ploinky'),source=await runtimeFixture();t.after(source.remove);
 await fs.mkdir(path.join(stubRoot,'lib'),{recursive:true});await fs.writeFile(path.join(stubRoot,'lib/invocation-auth.mjs'),'export const authInfoFromInvocation=invocation=>({invocation});');
 const agent='agent:test/worker',service=new ProcessingService(data,{...source.options,launch:({jobDirectory})=>({command:process.execPath,args:['-e','process.exit(0)',jobDirectory]})});
 t.mock.method(service,'available',()=>16*1024**3);
 t.after(()=>service.drain());
 const db=service.store.db,now=new Date().toISOString();
 db.prepare('INSERT INTO books(id,owner,title,origin,created_at) VALUES(?,?,?,?,?)').run('book','owner','Book','test',now);
 db.prepare('INSERT INTO changes(id,book_id,author,kind,state,base_revision,payload,created_at) VALUES(?,?,?,?,?,?,?,?)').run('change','book','owner','manuscript','accepted',0,'{}',now);
 db.prepare('INSERT INTO tasks(id,change_id,kind,state,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('task','change','manuscript','running',now,now);
 db.prepare('INSERT INTO task_executions(id,task_id,executor_agent_id,run_id,created_at) VALUES(?,?,?,?,?)').run('e',  'task',agent,'run',now);
 const {view,...receipt}=await service.runtime(),manifest=Buffer.from('[]');
 service.receipt={ok:true,...receipt,checks:[{status:'passed',name:'installed-runtime'}],checkedAt:new Date().toISOString()};
 await service.prepare(agent,{executionId:'e',jobId:'job',virtualCwd:'/workspace/run',skill:'pdf2html',args:['doctor'],input:'',sourceDigest:receipt.sourceDigests.pdf2html,manifestSha256:hash(manifest),manifestSize:2});
 service.upload(agent,{executionId:'e',jobId:'job',kind:'manifest',offset:0,data:manifest.toString('base64')});
 service.terminal=()=>{throw new Error('injected terminal failure');};
 await service.start(agent,{executionId:'e',jobId:'job'});
 for(let i=0;i<200&&['starting','running','stopping'].includes(service.jobs.row(agent,'e','job').state);i++)await new Promise(r=>setTimeout(r,20));
 assert.equal(service.jobs.row(agent,'e','job').diagnostics_complete,0);
 await service.listen();
 const wrapper=path.resolve(import.meta.dirname,'../../../scriptahubAgent/tools/processing-tool.mjs');
 const call=(tool,input)=>new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[wrapper],{env:{PATH:process.env.PATH,TOOL_NAME:tool,SCRIPTA_DATA_DIR:data,PLOINKY_AGENT_RUNTIME_ROOT:stubRoot,SCRIPTA_EXECUTOR_AGENT_IDS:agent},stdio:['pipe','pipe','pipe']});
  let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);child.once('error',reject);
  child.once('close',code=>{if(code!==0)return reject(new Error(out||err||'tool failed'));try{resolve(unwrap({content:[{type:'text',text:out}]}));}catch(e){reject(e);}});
  child.stdin.end(JSON.stringify({metadata:{invocation:{tool,subject:agent,caller:{kind:'agent',id:agent},actor:{kind:'agent',id:agent}}},input}));});
 let helpOutput='';const helpStream=new Writable({write(chunk,encoding,done){helpOutput+=chunk;done();}});
 const beforeHelp=db.prepare('SELECT COUNT(*) AS count FROM task_processing_jobs').get().count;
 assert.equal(await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['--help']},call,{root:f.root,sourceRoot:f.sources,stdout:helpStream,stderr:f.sink}),0);
 assert.deepEqual(JSON.parse(helpOutput).commands,['doctor','convert','check','decorations','fonts']);
 assert.equal(db.prepare('SELECT COUNT(*) AS count FROM task_processing_jobs').get().count,beforeHelp);
 await assert.rejects(call('scriptahub_skill_job_prepare',{executionId:'e',jobId:'rejected-help',virtualCwd:'/workspace/run',skill:'pdf2html',args:['--help'],input:'',sourceDigest:receipt.sourceDigests.pdf2html,manifestSha256:hash(manifest),manifestSize:2}),error=>error.status===400&&error.admissionRejected===true&&error.message==='Invalid skill command');
 const row=service.jobs.row(agent,'e','job'),directory=service.directory(row),pending=path.join(f.task,'run-state/remote-processing/pending.json');
 await fs.mkdir(path.dirname(pending),{recursive:true});
 await fs.writeFile(pending,JSON.stringify({command:{executionId:'e',taskDirectory:'tasks/a'},jobId:'job',phase:'uploading'}));
 const run=()=>releaseIncompleteRemote({executionId:'e',taskDirectory:'tasks/a'},call,{root:f.root});
 // Warm the supervisor's log metadata cache, as an earlier exec read would.
 await call('scriptahub_skill_job_read',{executionId:'e',jobId:'job',kind:'stdout',offset:0,length:10});
 // Transient: a log that cannot be read is an error, so nothing is released.
 await fs.rm(path.join(directory,'stdout'));await fs.mkdir(path.join(directory,'stdout'));
 await assert.rejects(run());assert.equal(service.jobs.row(agent,'e','job').cleanup_requested,0);assert.equal(JSON.parse(await fs.readFile(pending,'utf8')).phase,'uploading');
 // Explicitly absent: reported as a successful payload, so the release completes.
 await fs.rmdir(path.join(directory,'stdout'));
 assert.equal(await run(),1);
 assert.ok(service.jobs.row(agent,'e','job').released_at);await assert.rejects(fs.stat(pending),{code:'ENOENT'});
});


test('large remote uploads fit the callback envelope and resume the same pending job after interruption',async t=>{
 const f=await fixture(t),original=crypto.randomBytes(150000);
 await fs.writeFile(path.join(f.task,'input'),original);
 let interrupt=true;const jobs=new Set(),accepted=new Map();
 const call=async(tool,args)=>{
   assert.ok(Buffer.byteLength(JSON.stringify({agent:'scriptahubAgent',tool,payload:args}))<=65536,'request including base64 and routing must fit 64 KiB');
   if(tool.endsWith('_prepare'))jobs.add(args.jobId);
   if(tool.endsWith('_upload')&&args.path==='input'){
     if(interrupt&&args.offset>0){interrupt=false;throw Error('Lost callback');}
     const bytes=Buffer.from(args.data,'base64');
     if(accepted.has(args.offset))assert.deepEqual(bytes,accepted.get(args.offset));
     accepted.set(args.offset,bytes);
   }
   return f.call(tool,args);
 };
 const run=()=>runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink});
 await assert.rejects(run(),/Lost callback/);
 const pending=path.join(f.task,'run-state/remote-processing/pending.json');
 assert.equal(JSON.parse(await fs.readFile(pending,'utf8')).phase,'uploading');
 assert.equal(await run(),0);
 assert.equal(jobs.size,1,'resume must keep the same job identity');
 assert.deepEqual(Buffer.concat([...accepted].sort((a,b)=>a[0]-b[0]).map(entry=>entry[1])),original);
 await assert.rejects(fs.stat(pending),{code:'ENOENT'});
});

test('successful jobs reuse unchanged task files without downloading or replacing their inodes',async t=>{
 const f=await fixture(t),stable=crypto.randomBytes(150000);
 await fs.writeFile(path.join(f.task,'book.pdf'),stable);
 const before=await fs.stat(path.join(f.task,'book.pdf')),reads=[];
 const unchanged={path:'book.pdf',size:stable.length,sha256:hash(stable)};
 const call=async(tool,arg)=>{
   if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:[unchanged,{path:'input',size:5,sha256:hash('after')}],nextCursor:null};
   if(tool.endsWith('_read')&&arg.kind==='file'){reads.push(arg.path);assert.notEqual(arg.path,'book.pdf','unchanged bytes must not cross the callback');}
   return f.call(tool,arg);
 };
 assert.equal(await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),0);
 assert.deepEqual(reads,['input']);
 assert.equal((await fs.stat(path.join(f.task,'book.pdf'))).ino,before.ino);
 assert.deepEqual(await fs.readFile(path.join(f.task,'book.pdf')),stable);
 assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'after');
 const dir=path.join(remoteDir(f),await jobName(f)),receipt=JSON.parse(await fs.readFile(path.join(dir,'result.json'),'utf8'));
 assert.deepEqual(receipt.reusedFiles,['book.pdf']);
 assert.equal(receipt.files.length,2);
 await assert.rejects(fs.stat(path.join(dir,hash('book.pdf'))),{code:'ENOENT'});
});

test('an interrupted result download retries the same job and still skips verified unchanged files',async t=>{
 const f=await fixture(t),stable=Buffer.from('unchanged book');
 await fs.writeFile(path.join(f.task,'book.html'),stable);
 const jobs=new Set();let lose=true,unchangedReads=0;
 const call=async(tool,arg)=>{
   if(tool.endsWith('_prepare'))jobs.add(arg.jobId);
   if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:[{path:'book.html',size:stable.length,sha256:hash(stable)},{path:'input',size:5,sha256:hash('after')}],nextCursor:null};
   if(tool.endsWith('_read')&&arg.kind==='file'){
     if(arg.path==='book.html')unchangedReads++;
     if(arg.path==='input'&&lose){lose=false;throw Error('Download interrupted');}
   }
   return f.call(tool,arg);
 };
 const run=()=>runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink});
 await assert.rejects(run(),/Download interrupted/);
 assert.ok(await fs.stat(path.join(remoteDir(f),'pending.json')));
 assert.equal(await run(),0);assert.equal(jobs.size,1);assert.equal(unchangedReads,0);
});

for(const mutation of ['edit','delete','symlink'])test('reused results refuse a local '+mutation+' before merge and retain remote evidence',async t=>{
 const f=await fixture(t),name='book.html',stable='original book';
 await fs.writeFile(path.join(f.task,name),stable);
 let released=false,changed=false;
 const call=async(tool,arg)=>{
   if(tool.endsWith('_release'))released=true;
   if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:[{path:name,size:stable.length,sha256:hash(stable)},{path:'input',size:5,sha256:hash('after')}],nextCursor:null};
   return f.call(tool,arg);
 };
 const hook=async stage=>{
   if(stage!=='reused-output'||changed)return;changed=true;
   if(mutation==='edit')await fs.writeFile(path.join(f.task,name),'editor changes');
   else {await fs.unlink(path.join(f.task,name));if(mutation==='symlink'){await fs.writeFile(path.join(f.root,'outside'),'private');await fs.symlink(path.join(f.root,'outside'),path.join(f.task,name));}}
 };
 await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink,hook}),/conflicts|ELOOP|symbolic link/);
 assert.equal(released,false);assert.ok(await fs.stat(path.join(remoteDir(f),'pending.json')));
 if(mutation==='edit')assert.equal(await fs.readFile(path.join(f.task,name),'utf8'),'editor changes');
 if(mutation==='symlink')assert.equal(await fs.readFile(path.join(f.root,'outside'),'utf8'),'private');
});

test('server-confirmed inputs skip upload but are still checked against the immutable local snapshot',async t=>{
 const f=await fixture(t),book=crypto.randomBytes(150000);await fs.writeFile(path.join(f.task,'book.pdf'),book);
 let index,bookUploads=0;
 const call=async(tool,arg)=>{
   if(tool.endsWith('_upload')&&arg.kind==='manifest'){
     const entries=JSON.parse(Buffer.from(arg.data,'base64').toString());index=entries.findIndex(e=>e.path==='book.pdf');
     return {nextOffset:arg.offset+Buffer.from(arg.data,'base64').length,availableFiles:[index]};
   }
   if(tool.endsWith('_upload')&&arg.path==='book.pdf')bookUploads++;
   return f.call(tool,arg);
 };
 const run=hook=>runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink,hook});
 const hook=async(stage,name)=>{if(stage==='before-upload'&&name==='book.pdf')await fs.writeFile(path.join(f.task,'book.pdf'),Buffer.alloc(book.length));};
 await assert.rejects(run(hook),/Workspace changed during upload/);assert.equal(bookUploads,0);
 await fs.writeFile(path.join(f.task,'book.pdf'),book);
 assert.equal(await run(),0);assert.equal(bookUploads,0);
});

test('runtime doctor with no arguments sends no book files and preserves the local task',async t=>{
 const f=await fixture(t),book=Buffer.from('book content');await fs.writeFile(path.join(f.task,'book.html'),book);
 let uploads=0;
 const call=async(tool,arg)=>{
   if(tool.endsWith('_upload')&&arg.kind==='file')uploads++;
   if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:[],nextCursor:null};
   return f.call(tool,arg);
 };
 assert.equal(await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['doctor']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),0);
 assert.equal(uploads,0);
 assert.deepEqual(await fs.readFile(path.join(f.task,'book.html')),book);
 assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'before');
});

test('workflow handoffs may change during a skill job without becoming inputs or being deleted by merge',async t=>{
 const f=await fixture(t),handoff=path.join(f.task,'run-state/handoff.json');await fs.writeFile(handoff,'original coordinator state');
 const call=async(tool,arg)=>{
   if(tool.endsWith('_upload')&&arg.kind==='manifest')assert.equal(JSON.parse(Buffer.from(arg.data,'base64')).some(e=>['run-state/handoff.json','run-state/claimed.json'].includes(e.path)),false);
   if(tool.endsWith('_upload')&&arg.path==='run-state/handoff.json')assert.fail('handoff must not be uploaded');
   return f.call(tool,arg);
 };
 const hook=async(stage,name)=>{if(stage==='before-upload'&&name==='input')await fs.writeFile(handoff,'new pending-job coordinator state');};
 assert.equal(await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink,hook}),0);
 assert.equal(await fs.readFile(handoff,'utf8'),'new pending-job coordinator state');
});

test('processing never uploads other package books and sparse output cannot delete their local files',async t=>{
 const f=await fixture(t),root=path.join(f.task,'package/books');
 await fs.mkdir(path.join(root,'current'),{recursive:true});await fs.mkdir(path.join(root,'other'));
 await fs.writeFile(path.join(root,'current','book.json'),JSON.stringify({id:'book-one'}));
 await fs.writeFile(path.join(root,'current','full.html'),'<p>Current book</p>');
 await fs.writeFile(path.join(root,'other','book.json'),JSON.stringify({id:'book-other'}));
 await fs.writeFile(path.join(root,'other','full.html'),'OTHER PRIVATE CONTENT');
 await fs.writeFile(path.join(f.task,'package/collection.json'),'catalogue');
 const claimed=JSON.parse(await fs.readFile(path.join(f.task,'run-state/claimed.json')));claimed.task.bookId='book-one';await fs.writeFile(path.join(f.task,'run-state/claimed.json'),JSON.stringify(claimed));
 let files=[];const call=async(tool,arg)=>{
   if(tool.endsWith('_upload')&&arg.kind==='manifest')files=JSON.parse(Buffer.from(arg.data,'base64'));
   if(tool.endsWith('_upload')&&arg.kind==='file')assert.ok(!arg.path.startsWith('package/books/other')&&arg.path!=='package/collection.json');
   if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files,nextCursor:null};
   if(tool.endsWith('_read')&&arg.kind==='file')assert.fail('unchanged scoped inputs need no download');
   return f.call(tool,arg);
 };
 assert.equal(await runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['check','tasks/a/package/books/current/full.html']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),0);
 assert.ok(files.some(e=>e.path==='package/books/current/full.html'));
 assert.equal(files.some(e=>e.path.startsWith('package/books/other')),false);
 assert.equal(await fs.readFile(path.join(root,'other','full.html'),'utf8'),'OTHER PRIVATE CONTENT');
 assert.equal(await fs.readFile(path.join(f.task,'package/collection.json'),'utf8'),'catalogue');
});

test('checkouts outside the publication package cannot become processing inputs',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.task,'sources/checkout/.git'),{recursive:true});
 await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},(tool,arg)=>tool==='scriptahub_skills_preflight'?f.call(tool,arg):assert.fail('No job admission or upload expected'),{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/Repository checkouts are not skill inputs/);
});

test('invalid automatic validation source overrides are rejected before job admission',async t=>{
 const f=await fixture(t);
 await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'validate-book',args:['prepare','tasks/a/sources/book','--pdf','tasks/a/sources/book.pdf','--english','tasks/a/sources/book.html','--auto-correct']},()=>assert.fail('No service call expected'),{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/overrides are audit-only/);
});

test('a pending snapshot outside the current scope is rejected without migration or service calls',async t=>{
 const f=await fixture(t);
 const command={executionId:'e',taskDirectory:'tasks/a',virtualCwd:await fs.realpath(f.root),skill:'pdf2html',args:['prepare'],input:''};
 const control=path.join(f.task,'run-state/remote-processing');await fs.mkdir(control);
 for(const name of ['package/books/other/full.html','run-state/handoff.json']){
  const files=[{path:name,size:3,sha256:hash('old')}],manifest=Buffer.from(JSON.stringify(files));
  const pending=JSON.stringify({commandHash:hash(JSON.stringify(command)),command,jobId:'pending-job',phase:'uploading',files,sourceDigest:'a'.repeat(64),manifest:manifest.toString('base64')});
  await fs.writeFile(path.join(control,'pending.json'),pending);
  await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},()=>assert.fail('No service call or automatic migration expected'),{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/outside the current input scope/);
  assert.equal(await fs.readFile(path.join(control,'pending.json'),'utf8'),pending);
 }
});

test('out-of-scope result entries are rejected even when unchanged',async t=>{
 const f=await fixture(t);
 const outside={path:'package/books/other/full.html',size:3,sha256:hash('old')};
 const call=async(tool,arg)=>{
  if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:[outside],nextCursor:null};
  if(tool.endsWith('_release'))assert.fail('Invalid outputs must not be released');
  return f.call(tool,arg);
 };
 await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'pdf2html',args:['prepare']},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),/out-of-scope book resource/);
});

for(const skill of ['short-description','translate-html']) {
  for(const mutation of ['sibling','sibling-output','source','own-output','own-analysis','foreign-output']) {
    test(`${skill} parallel snapshot handles ${mutation} writes`,async t=>{
      const f=await fixture(t);
      await fs.mkdir(path.join(f.sources,skill));await fs.writeFile(path.join(f.sources,skill,'SKILL.md'),'---\nname: '+skill+'\n---\n');
      const job=skill==='translate-html'?'translation-jobs/ro/full':'editorial-jobs/short-description';
      const sibling=skill==='translate-html'?'translation-jobs/es/full/analyses/batch.json':'editorial-jobs/marketing-summary/analyses/batch.json';
      const ownOutput='outputs/'+skill+'.html',siblingOutput=skill==='translate-html'?'translations/es/full.html':'editorial/marketing-summary.html';
      const write=async(name,text)=>{await fs.mkdir(path.dirname(path.join(f.task,name)),{recursive:true});await fs.writeFile(path.join(f.task,name),text);};
      await write('sources/book.html','<main>Immutable source</main>');
      await write(job+'/job.json',JSON.stringify({source:path.join(f.task,'sources/book.html'),output:path.join(f.task,ownOutput)}));
      await write(ownOutput,'own output');await write(siblingOutput,'sibling output');
      await write(job+'/analyses/batch.json','own analysis');await write(sibling,'old sibling');
      let files;
      const call=async(tool,arg)=>{
        if(tool==='scriptahub_skills_preflight')return {ok:true,skillCommands:{[skill]:['status']}};
        if(tool.endsWith('_upload')&&arg.kind==='manifest')files=JSON.parse(Buffer.from(arg.data,'base64'));
        if(tool.endsWith('_start')) {
          assert.equal(files.some(entry=>entry.path===sibling),false);
          assert.equal(files.some(entry=>entry.path===siblingOutput),false);
          const target=mutation==='source'?'sources/book.html':mutation==='own-analysis'?job+'/analyses/batch.json':mutation==='own-output'?ownOutput:mutation==='sibling-output'?siblingOutput:sibling;
          await write(target,'concurrent writer');
          return {state:'succeeded',exitCode:0,resultDigest:'b'.repeat(64),diagnosticsComplete:true};
        }
        if(tool.endsWith('_result'))return {state:'succeeded',resultDigest:'b'.repeat(64),diagnosticsComplete:true,files:mutation==='foreign-output'?[...files,{path:sibling,size:1,sha256:hash('x')}]:files,nextCursor:null};
        return f.call(tool,arg);
      };
      const run=()=>runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill,args:['status','tasks/a/'+job]},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink});
      if(mutation==='sibling'||mutation==='sibling-output') {
        assert.equal(await run(),0);
        assert.equal(await fs.readFile(path.join(f.task,mutation==='sibling'?sibling:siblingOutput),'utf8'),'concurrent writer');
      } else await assert.rejects(run(),/conflicts|out-of-scope/);
    });
  }
}

test('a speech request is refused with the reason from the service and leaves no pending job',async t=>{
  const reason='Speech generation is not supported.',skillCommands={'theatrical-audio':['providers','validate']};
  for(const [unsupportedReasons,expected] of [[{'theatrical-audio':reason},reason+' Supported commands: providers, validate.'],[undefined,'Supported commands: providers, validate.']]) {
    const f=await fixture(t),tools=[];
    const call=async tool=>{tools.push(tool);return {ok:true,skillCommands,...(unsupportedReasons&&{unsupportedReasons})};};
    for(const args of [['say','Hello'],['say','Hello','--engine','piper'],['setup','piper','--download']]) {
      await assert.rejects(runRemoteSkill({executionId:'e',taskDirectory:'tasks/a',skill:'theatrical-audio',args},call,{root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink}),
        {message:`Unsupported theatrical-audio command: ${args[0]}. ${expected}`});
    }
    assert.deepEqual(new Set(tools),new Set(['scriptahub_skills_preflight']));
    await assert.rejects(fs.stat(path.join(f.task,'run-state/remote-processing/pending.json')),{code:'ENOENT'});
  }
});

test('processing source digest includes the shared module from a separately mounted helper skill',async t=>{
  const f=await fixture(t),skill='short-description';
  const selected=path.join(f.sources,'roboteam-skill-1'),helper=path.join(f.sources,'roboteam-skill-0');
  await fs.mkdir(selected);await fs.writeFile(path.join(selected,'SKILL.md'),'---\nname: short-description\n---\n');
  await fs.writeFile(path.join(selected,'skill.json'),JSON.stringify({sourceDependencies:['scriptahub-tasks/shared']}));
  await fs.mkdir(path.join(helper,'shared'),{recursive:true});await fs.writeFile(path.join(helper,'SKILL.md'),'---\nname: scriptahub-tasks\n---\n');
  await fs.writeFile(path.join(helper,'shared/batch-io.mjs'),'shared batch bytes');
  await fs.mkdir(path.join(f.task,'sources'));await fs.writeFile(path.join(f.task,'sources/book.html'),'<html lang="en"><body>Book</body></html>');
  let prepared;
  const call=async(tool,arg)=>{
    if(tool==='scriptahub_skills_preflight')return {ok:true,skillCommands:{[skill]:['validate']}};
    if(tool.endsWith('_prepare')){prepared=arg;throw Object.assign(Error('test admission complete'),{admissionRejected:true});}
    return f.call(tool,arg);
  };
  const input={executionId:'e',taskDirectory:'tasks/a',skill,args:['validate','tasks/a/sources/book.html','--html','tasks/a/sources/book.html']};
  const options={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};
  await assert.rejects(runRemoteSkill(input,call,options),/test admission complete/);
  const entries={
    'scriptahub-tasks/shared/batch-io.mjs':hash('shared batch bytes'),
    'short-description/SKILL.md':hash(await fs.readFile(path.join(selected,'SKILL.md'))),
    'short-description/skill.json':hash(await fs.readFile(path.join(selected,'skill.json'))),
  };
  assert.equal(prepared.sourceDigest,hash(JSON.stringify(entries)));
  const before=prepared.sourceDigest;
  await fs.writeFile(path.join(helper,'shared/batch-io.mjs'),'updated shared bytes');
  await assert.rejects(runRemoteSkill(input,call,options),/test admission complete/);
  assert.notEqual(prepared.sourceDigest,before);
  await fs.rm(path.join(helper,'shared'),{recursive:true});
  await assert.rejects(runRemoteSkill(input,call,options),/ENOENT/);
});

test('native sequence owns the execution through every merge and release',async t=>{
 const f=await fixture(t);
 const identity={executionId:'e',taskDirectory:'tasks/a'};
 const commands=[{skill:'pdf2html',args:['prepare']},{skill:'pdf2html',args:['check']}];
 const options={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};
 const events=[];let waiting;
 const call=async(tool,args)=>{
   if(tool.endsWith('_prepare'))events.push(args.args[0]);
   if(tool.endsWith('_release')){
     events.push('release');
     // Queue a standalone call during the sequence and check where it starts.
     waiting ??= runRemoteSkill({...identity,...commands[1]},async (tool,input)=>{
       if(tool.endsWith('_prepare'))events.push('standalone');
       return f.call(tool,input);
     },options);
     assert.equal(await fs.readFile(path.join(f.task,'input'),'utf8'),'after');
   }
   return f.call(tool,args);
 };
 assert.equal(await runRemoteSequence({...identity,commands},call,options),0);
 assert.equal(await waiting,0);
 assert.deepEqual(events,['prepare','release','check','release','standalone']);
});

test('native sequence stops before the next command when the current journal is unresolved',async t=>{
 const f=await fixture(t),identity={executionId:'e',taskDirectory:'tasks/a'};
 const options={root:f.root,sourceRoot:f.sources,stdout:f.sink,stderr:f.sink};
 const commands=[{skill:'pdf2html',args:['prepare']},{skill:'pdf2html',args:['check']}];
 const attempted=[];
 await assert.rejects(runRemoteSequence({...identity,commands},async(tool,args)=>{
   if(tool.endsWith('_prepare')){attempted.push(args.args[0]);throw Error('Lost admission reply');}
   return f.call(tool,args);
 },options),/Lost admission reply/);
 assert.deepEqual(attempted,['prepare']);
 await assert.rejects(runRemoteSkill({...identity,...commands[1]},f.call,options),/Reconcile the pending remote job/);
 assert.equal(await runRemoteSkill({...identity,...commands[0]},f.call,options),0);
});
