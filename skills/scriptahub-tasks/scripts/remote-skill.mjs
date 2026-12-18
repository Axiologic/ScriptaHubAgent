import {bookInputScope} from './book-input-scope.mjs';
import {jobInputScope,operationAllows} from './job-input-scope.mjs';
import {uploadBlockSize} from './callback-budget.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {constants, createReadStream} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {openRoot,openDir,withParent,executionLock,at} from './anchored-files.mjs';

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const validPath = value => typeof value === 'string' && value && !value.startsWith('/') && !/[\\\0]/.test(value) && value.split('/').every(p => p && p !== '.' && p !== '..');
const localControlPath=name=>['run-state/handoff.json','run-state/claimed.json','run-state/editorial'].includes(name) || name.startsWith('run-state/editorial/');
const excluded = new Set(['.git','.apikeys','credentials','credential','node_modules']);
const protectedPath = name => name.split('/').some(part=>excluded.has(part)||part==='.env'||part.startsWith('.env.')) || name === 'run-state/remote-processing' || name.startsWith('run-state/remote-processing/');
const sourceExcluded = new Set(['node_modules','.cache','.venv','__pycache__','.pytest_cache','target','output','cache','.theatrical-audio','hf-cache','.DS_Store','.idea','.git','.apikeys','audio.config.json']);
const sourceSkip = name => { const part=name.split('/').at(-1); return part === '.env' || part.startsWith('.env.') && part !== '.env.example' || sourceExcluded.has(part) || part.endsWith('.pyc') || part.endsWith('.actual.html') || /\/external\/(?:browser|tools|docling-source)(?:\/|$)/.test('/'+name) || /\/external\/native\/(?:licenses|models|linux-[^/]+|darwin-[^/]+|win32-[^/]+)(?:\/|$)/.test('/'+name) || name.endsWith('.zip') || /theatrical-audio\/(?:models|runtime\/(?:qwen|kokoro|piper))(?:\/|$)/.test(name) || /theatrical-audio\/runtime\/(?:qwen|kokoro|piper)(?:\.resolved\.txt|\.json)$/.test(name); };
async function inventory(root,{source=false,skill='',hook=async()=>{},scope}={}) {
  const result=[];let bytes=0;
  async function visit(dir,relative='') {
    const children=await fs.readdir(at(dir,'.'),{withFileTypes:true});
    if(!source&&!(relative==='package'||relative.startsWith('package/'))&&children.some(entry=>entry.name==='.git'))throw Error('Repository checkouts are not skill inputs; stage only the current book.');
    for(const entry of children) {
      const name=relative?relative+'/'+entry.name:entry.name;
      if(!source&&scope&&!(entry.isDirectory()?scope.traverse(name):scope.allows(name)))continue;
      if(source?sourceSkip(skill+'/'+name):protectedPath(name)||localControlPath(name))continue;
      if(!validPath(name))throw new Error('Invalid workspace path');
      if(entry.isDirectory()){await hook('inventory-directory',name);const child=await openDir(dir,entry.name);try{await visit(child,name);}finally{await child.close();}}
      else {const handle=await fs.open(at(dir,entry.name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1)throw new Error('Unsupported workspace entry: '+name);bytes+=stat.size;if(stat.size>512*1024*1024||bytes>4*1024*1024*1024||result.length>=10000)throw new Error('Workspace limit exceeded');const h=crypto.createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))h.update(chunk);result.push({path:name,size:stat.size,sha256:h.digest('hex')});}finally{await handle.close();}}
    }
  }
  await visit(root);return result.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
async function findSkill(root,skill) {
  const base=await openRoot(path.resolve(root));
  try {
    const entries=await fs.readdir(at(base,'.'),{withFileTypes:true});
    for(const name of [skill,...entries.filter(e=>e.isDirectory()&&/^roboteam-skill-\d+$/.test(e.name)).map(e=>e.name)]) {
      let directory;try {directory=await openDir(base,name);}catch(e){if(e.code==='ENOENT')continue;throw e;}
      try {let text;try{const h=await fs.open(at(directory,'SKILL.md'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const st=await h.stat();if(!st.isFile()||st.nlink!==1||st.size>1024*1024)throw new Error('Unsafe skill source');text=await h.readFile('utf8');}finally{await h.close();}}catch(e){if(e.code==='ENOENT'){await directory.close();continue;}throw e;}
        if((/^name:\s*(\S+)\s*$/m.exec(text)?.[1]||(name===skill?skill:''))===skill)return directory;
      }catch(e){await directory.close();throw e;}
      await directory.close();
    }
    throw new Error('Selected skill source is unavailable: '+skill);
  } finally {await base.close();}
}
async function atomic(root,name,value,{exclusive=false}={}) {const temp=name+'.'+crypto.randomUUID()+'.tmp';try{await fs.writeFile(at(root,temp),JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});if(exclusive)await fs.link(at(root,temp),at(root,name));else await fs.rename(at(root,temp),at(root,name));}finally{await fs.rm(at(root,temp),{force:true});}}
async function current(root,name,{allowLinked=false}={}) {try{return await withParent(root,name,async filename=>{const handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const st=await handle.stat();if(!st.isFile()||st.size>512*1024*1024||(!allowLinked&&st.nlink!==1))throw new Error('Unsafe local artifact: '+name);const h=crypto.createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))h.update(chunk);return {size:st.size,sha256:h.digest('hex')};}finally{await handle.close();}});}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function readJson(root,name) {const handle=await fs.open(at(root,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const st=await handle.stat();if(!st.isFile()||st.nlink!==1||st.size>24*1024*1024)throw new Error('Invalid processing journal');return JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}}
const equal=(a,b)=>a===null&&b===null || !!a&&!!b&&a.size===b.size&&a.sha256===b.sha256;
// Completed jobs retain original inodes. A later write through an editor's old
// descriptor is detected before the next mutation or publication check.
export async function guardRemoteBackups(root,executionId,{ignorePending}={}) {
  const base=typeof root==='string'?await openRoot(root):root,owned=typeof root==='string';let tasks;
  try {try{tasks=await openDir(base,'tasks');}catch(e){if(e.code==='ENOENT')return;throw e;}
    for(const entry of await fs.readdir(at(tasks,'.'),{withFileTypes:true})) {
      if(!entry.isDirectory()||!id(entry.name))continue;let control;
      try {control=await openDir(tasks,entry.name+'/run-state/remote-processing');} catch(e){if(e.code==='ENOENT')continue;throw e;}
      try {
        const entries=await fs.readdir(at(control,'.'),{withFileTypes:true});
        if(entries.some(e=>e.name==='pending.json') && entry.name!==ignorePending) {const pending=await readJson(control,'pending.json');if(pending.command?.executionId===executionId)throw new Error('Pending remote processing requires reconciliation');}
        for(const entry of entries) {if(!entry.isDirectory()||!id(entry.name))continue;const job=await openDir(control,entry.name);try {let ledger;try{ledger=await readJson(job,'retained.json');}catch(e){if(e.code==='ENOENT')continue;throw e;}if(ledger.executionId!==executionId)continue;for(const item of ledger.items)if(item.old&&!equal(await current(job,item.backup),item.old))throw new Error('Retained original changed: '+item.name);}finally{await job.close();}}
      }finally{await control.close();}
    }
  } finally {await tasks?.close();if(owned)await base.close();}
}

// Each move and installation is recoverable from the journal and on-disk names.
// The backup is never deleted; a writer holding the old inode can still reach it.
export async function mergeRemoteOutput({taskRoot,jobDir,journalPath,controlDir,journal,hook=async()=>{}}) {
  const ownedTask=typeof taskRoot==='string',ownedJob=typeof jobDir==='string';
  const task=ownedTask?await openRoot(taskRoot):taskRoot, job=ownedJob?await openRoot(jobDir):jobDir;
  const control=controlDir || await openRoot(path.dirname(journalPath));const journalName=path.basename(journalPath);
  try {
    const save=()=>atomic(control,journalName,journal);
    const inScope=name=>!localControlPath(name)&&operationAllows(journal.inputScope?.operation,name)&&(!journal.inputScope||!name.startsWith('package/')||!!journal.inputScope.bookRoot&&(name===journal.inputScope.bookRoot||name.startsWith(journal.inputScope.bookRoot+'/'))||journal.inputScope.assets.includes(name));
    if([...journal.files,...journal.output].some(e=>!inScope(e.path)))throw new Error('Processing snapshot contains resources outside the current input scope');
    const before=new Map(journal.files.map(e=>[e.path,e])),after=new Map(journal.output.map(e=>[e.path,e]));
    if(journal.items?.some(item=>localControlPath(item.name)))throw new Error('An orchestration handoff merge already started; reconcile its retained originals first');
    const verifyUnchanged=async()=>{for(const [name,next] of after)if(equal(before.get(name)||null,next)&&!equal(await current(task,name),next))throw new Error('Local edit conflicts with unchanged remote result: '+name);};
    await verifyUnchanged();
    journal.items ||= [...new Set([...before.keys(),...after.keys()])].sort().filter(name=>!equal(before.get(name)||null,after.get(name)||null)).map(name=>({name,old:before.get(name)||null,next:after.get(name)||null,backup:'backup-'+crypto.randomUUID(),temp:'install-'+crypto.randomUUID(),stage:'new'}));
    await save();
    for(const item of journal.items) {
      const {name,old,next,backup,temp}=item;
      if(item.stage==='done') {if(old&&!equal(await current(job,backup),old))throw new Error('Retained original changed: '+name);if(!equal(await current(task,name),next))throw new Error('Local edit conflicts with remote result: '+name);continue;}
      if(item.stage==='new') {if(!equal(await current(task,name),old))throw new Error('Local edit conflicts with remote result: '+name);item.stage='intent';await save();await hook('intent',item);}
      if(item.stage==='intent') {
        const captured=await current(job,backup);
        if(old&&!captured) await withParent(task,name,async canonical=>{await hook('before-move',item);await fs.rename(canonical,at(job,backup));await hook('moved',item);});
        if(old&&!equal(await current(job,backup),old))throw new Error('Captured original changed: '+name);
        item.stage='captured';await save();await hook('captured',item);
      }
      if(item.stage==='captured') {
        if(old&&!equal(await current(job,backup),old))throw new Error('Retained original changed: '+name);
        await withParent(task,name,async canonical=>{
          if(next) {
            const canonicalState=await current(task,name,{allowLinked:true}),tempState=await current(job,temp,{allowLinked:true});
            if(canonicalState!==null) {
              const a=await fs.lstat(canonical);if(!item.installInode||a.dev!==item.installInode.dev||a.ino!==item.installInode.ino||!equal(canonicalState,next))throw new Error('Local edit conflicts with remote result: '+name);
            } else {
              if(tempState===null)await fs.copyFile(at(job,digest(name)),at(job,temp),constants.COPYFILE_EXCL);else if(!equal(tempState,next))throw new Error('Invalid staged result: '+name);
              const staged=await fs.lstat(at(job,temp));item.installInode={dev:staged.dev,ino:staged.ino};await save();await hook('before-install',item);
              try{await fs.link(at(job,temp),canonical);}catch(e){if(e.code==='EEXIST')throw new Error('Local edit conflicts with remote result: '+name);throw e;}await hook('installed',item);
            }
            await fs.unlink(at(job,temp)).catch(e=>{if(e.code!=='ENOENT')throw e;});await hook('unlinked-temp',item);
          } else if(await current(task,name)!==null)throw new Error('Local edit conflicts with remote deletion: '+name);
        },{create:true});
        item.stage='done';await save();await hook('progress',item);
      }
      if(old&&!equal(await current(job,backup),old))throw new Error('Retained original changed: '+name);
      if(!equal(await current(task,name),next))throw new Error('Local edit conflicts with remote result: '+name);
    }
    await verifyUnchanged();
    await atomic(job,'retained.json',{executionId:journal.command?.executionId,items:journal.items.map(({name,old,backup})=>({name,old,backup}))});
    for(const item of journal.items) {if(item.old&&!equal(await current(job,item.backup),item.old))throw new Error('Retained original changed: '+item.name);if(!equal(await current(task,item.name),item.next))throw new Error('Local edit conflicts with remote result: '+item.name);}
  } finally {if(!controlDir)await control.close();if(ownedTask)await task.close();if(ownedJob)await job.close();}
}
async function download(call,executionId,jobId,kind,name,target,expected) {
  const handle=await fs.open(target,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600); const hash=crypto.createHash('sha256'); let offset=0, size, sha;
  try { do { const c=await call('scriptahub_skill_job_read',{executionId,jobId,kind,...(name?{path:name}:{}),offset,length:196608});
      if(c.absent===true)throw Object.assign(new Error('Processing evidence is absent'),{absent:true,reply:c});
      if(c.encoding!=='base64'||typeof c.data!=='string'||!Number.isSafeInteger(c.size)||c.size<0||!/^[a-f0-9]{64}$/.test(c.sha256||'')||c.offset!==offset) throw new Error('Invalid result chunk');
      const b=Buffer.from(c.data,'base64'); if(b.toString('base64')!==c.data||b.length>196608||c.nextOffset!==offset+b.length||c.nextOffset>c.size||c.eof!==(c.nextOffset===c.size)||(!b.length&&!c.eof)||size!==undefined&&(size!==c.size||sha!==c.sha256)) throw new Error('Invalid result chunk');
      size=c.size;sha=c.sha256; await handle.writeFile(b);hash.update(b);offset=c.nextOffset;
    } while(offset<size);
    if(hash.digest('hex')!==sha||expected&&!equal({size,sha256:sha},expected)) throw new Error('Result checksum mismatch'); await handle.sync(); return {size,sha256:sha};
  } finally {await handle.close();}
}
async function releaseJournal(call,executionId,journal,journalPath) {
  const release=journal.release;
  if(!release||!/^[a-f0-9]{64}$/.test(release.resultDigest||'')||!Number.isInteger(release.exitCode)||release.exitCode<0||release.exitCode>255||!release.evidence)throw new Error('Invalid pending release journal');
  const result=await call('scriptahub_skill_job_release',{executionId,jobId:journal.jobId,resultDigest:release.resultDigest});
  const released = result.artifactsReleased === true && result.cleanupPending === false;
  const accepted = result.artifactsReleased === false && result.cleanupPending === true;
  // The service persists cleanup intent before replying. Its cleanup worker owns
  // removal and storage accounting, while this journal protects the local merge.
  if(result.jobId!==journal.jobId||result.resultDigest!==release.resultDigest||(!released&&!accepted)) {
    throw new Error('Processing artifact release was not confirmed');
  }
  await fs.rm(journalPath);return release.exitCode;
}
const terminalStates=['succeeded','failed','cancelled','interrupted'];
// Downloads and verifies the inventory, logs and files of a terminal job into the retained job directory.
// An explicit incomplete-diagnostics release tolerates only evidence the service reports as explicitly absent: a successful
// reply with absent:true that carries the job's own digest and diagnosticsComplete=false (failed tool calls lose their
// details in transit, so they can never mean absence). Any other error aborts. Verified local copies are replaced only
// by a verified download and are never removed first.
const absentReply=(reply,status)=>reply?.absent===true&&reply.resultDigest===status.resultDigest&&reply.diagnosticsComplete===false&&reply.state===status.state;
const isAbsent=error=>error?.absent===true;
async function fetchInto(jobDir,name,download) {
  const temp=name+'.'+crypto.randomUUID()+'.tmp';
  try {const result=await download(at(jobDir,temp));await fs.rename(at(jobDir,temp),at(jobDir,name));return result;}
  finally {await fs.rm(at(jobDir,temp),{force:true});}
}
async function retainEvidence(call,executionId,jobId,status,control,{stdout,stderr,incomplete=false,reuse,scope,hook=async()=>{}}={}) {
  let cursor, output=[], inventoryUnavailable=false, outputsUnretrievable=false, prior=null;
  if(incomplete) {try {const earlier=await openDir(control,jobId);try {prior=await readJson(earlier,'result.json');} finally {await earlier.close();}} catch(e) {if(e.code!=='ENOENT')throw e;}
    if(prior&&prior.resultDigest!==status.resultDigest)prior=null;}
  do {const page=await call('scriptahub_skill_job_result',{executionId,jobId,...(cursor===undefined?{}:{cursor}),limit:100});
    if(page.absent===true) {if(!incomplete||!absentReply(page,status))throw new Error('Invalid result inventory');output=Array.isArray(prior?.files)?prior.files:[];inventoryUnavailable=true;outputsUnretrievable=page.outputsUnretrievable===true;break;}
    if(page.resultDigest!==status.resultDigest||page.diagnosticsComplete!==status.diagnosticsComplete||page.state!==status.state||!Array.isArray(page.files)||page.files.length>100 || page.nextCursor!==null && (!Number.isSafeInteger(page.nextCursor) || page.nextCursor <= (cursor??0)))throw new Error('Invalid result inventory');output.push(...page.files);if(output.length>10000)throw new Error('Result inventory exceeds file limit');cursor=page.nextCursor;} while(cursor!==null);
  if(output.length>10000) throw new Error('Result inventory exceeds file limit');
  let outputBytes=0; const names=new Set();for(const e of output) {if(!validPath(e.path)||protectedPath(e.path)||names.has(e.path)||!Number.isSafeInteger(e.size)||e.size<0||!/^[a-f0-9]{64}$/.test(e.sha256||''))throw new Error('Invalid result inventory');if(e.size>512*1024*1024 || (outputBytes+=e.size)>4*1024*1024*1024)throw new Error('Result inventory exceeds size limit');names.add(e.path);}
  for(const name of names) {const parts=name.split('/');for(let i=1;i<parts.length;i++)if(names.has(parts.slice(0,i).join('/')))throw new Error('Overlapping result paths');}
  const jobDir=await openDir(control,jobId,{create:true});
  try {
  const logs={};for(const kind of ['stdout','stderr']) {const target=at(jobDir,kind);
    try {logs[kind]=await fetchInto(jobDir,kind,temp=>download(call,executionId,jobId,kind,null,temp));} catch(error) {if(!incomplete||!isAbsent(error)||!absentReply(error.reply,status))throw error;logs[kind]=await current(jobDir,kind);continue;}
    if(stream(kind,stdout,stderr))for await(const chunk of createReadStream(target))stream(kind,stdout,stderr).write(chunk);}
  const reusedFiles=[],before=new Map((reuse?.files||[]).map(e=>[e.path,e]));
  for(const e of output) {
    if(!incomplete&&scope&&!scope.allows(e.path))throw new Error('Remote output contains an out-of-scope book resource: '+e.path);
    if(!incomplete&&localControlPath(e.path))throw new Error('Remote output contains workflow coordinator state: '+e.path);
    if(reuse && !incomplete && status.state==='succeeded' && status.diagnosticsComplete && equal(before.get(e.path)||null,e)) {
      if(!equal(await current(reuse.taskRoot,e.path),e))throw new Error('Local edit conflicts with unchanged remote result: '+e.path);
      reusedFiles.push(e.path);await hook('reused-output',e);continue;
    }
    if(!equal(await current(jobDir,digest(e.path)),e)) await fetchInto(jobDir,digest(e.path),temp=>download(call,executionId,jobId,'file',e.path,temp,e));
  }
  const exitCode=status.state==='succeeded'?0:Number.isInteger(status.exitCode)&&status.exitCode>0&&status.exitCode<=255?status.exitCode:1;
  await atomic(jobDir,'result.json',{state:status.state,exitCode:status.exitCode,reason:status.reason??null,resultDigest:status.resultDigest,diagnosticsComplete:status.diagnosticsComplete,files:output,logs,...(reusedFiles.length?{reusedFiles}:{}),...(inventoryUnavailable?{inventoryUnavailable:true}:{}),...(outputsUnretrievable?{outputsUnretrievable:true}:{})});
  return {jobDir,output,exitCode};
  } catch(error) {await jobDir.close();throw error;}
}
const stream=(kind,stdout,stderr)=>kind==='stdout'?stdout:stderr;
async function installedLayoutCandidate(jobDir) {
  let result;
  try { result = await readJson(jobDir, 'stdout'); }
  catch (error) { if (error instanceof SyntaxError) return false; throw error; }
  return result?.scope === 'layout_and_structure' && result.status === 'completed_with_errors'
    && result.installed === true && Number.isSafeInteger(result.findings) && result.findings > 0;
}

// Deliberately releases a job whose diagnostics are incomplete: the local evidence copy is verified first, then the
// service artifacts are freed with the stored result digest. It never merges output into the task directory.
export async function releaseIncompleteRemote(input,call,{root=process.cwd()}={}) {
  const {executionId,taskDirectory}=input;
  if(!id(executionId)||!/^tasks\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskDirectory||''))throw new Error('Invalid release-incomplete command');
  root=await fs.realpath(root); const base=await openRoot(root);let taskRoot,control,lock,evidence;
  try {
  lock=await executionLock(base,executionId);
  taskRoot=await openDir(base,taskDirectory);
  try {control=await openDir(taskRoot,'run-state/remote-processing');} catch(e) {if(e.code==='ENOENT')throw new Error('No pending remote job for this task');throw e;}
  const journalPath=at(control,'pending.json');let journal;
  try {journal=await readJson(control,'pending.json');} catch(e) {if(e.code==='ENOENT')throw new Error('No pending remote job for this task');throw e;}
  if(journal.command?.executionId!==executionId||journal.command?.taskDirectory!==taskDirectory||!id(journal.jobId))throw new Error('Pending remote job does not belong to this task');
  if(journal.phase==='release_pending')return await releaseJournal(call,executionId,journal,journalPath);
  if(journal.phase==='merging')throw new Error('Remote output merge is in progress; repeat the original command instead');
  const status=await call('scriptahub_skill_job_status',{executionId,jobId:journal.jobId});
  if(!terminalStates.includes(status.state)||!/^[a-f0-9]{64}$/.test(status.resultDigest||'')||typeof status.diagnosticsComplete!=='boolean')throw new Error('Processing job is not terminal');
  if(status.diagnosticsComplete)throw new Error('Processing diagnostics are complete; repeat the original command to merge and release');
  if(status.artifactsReleased===true) {
    // The service already freed this job (for example a stale interrupted upload): keep a local receipt and clear the journal.
    const exitCode=Number.isInteger(status.exitCode)&&status.exitCode>0&&status.exitCode<=255?status.exitCode:1;
    const jobDir=await openDir(control,journal.jobId,{create:true});
    try {let prior=null;try {prior=await readJson(jobDir,'result.json');} catch(e) {if(e.code!=='ENOENT')throw e;}
      if(prior&&prior.resultDigest!==status.resultDigest)prior=null;
      await atomic(jobDir,'result.json',{...(prior||{files:[],logs:{stdout:null,stderr:null}}),state:status.state,exitCode:status.exitCode,reason:status.reason??null,resultDigest:status.resultDigest,diagnosticsComplete:false,artifactsReleased:true});
    } finally {await jobDir.close();}
    await fs.rm(journalPath);return exitCode;
  }
  evidence=await retainEvidence(call,executionId,journal.jobId,status,control,{incomplete:true});
  journal.phase='release_pending';journal.release={resultDigest:status.resultDigest,exitCode:evidence.exitCode,incomplete:true,evidence:{directory:journal.jobId,receipt:'result.json',stdout:'stdout',stderr:'stderr'}};
  await atomic(control,'pending.json',journal);
  return await releaseJournal(call,executionId,journal,journalPath);
  } finally {await evidence?.jobDir.close();await lock?.close();await control?.close();await taskRoot?.close();await base.close();}
}
// Stop only the current translation job, retain verified diagnostics and release without merging partial output.
export async function discardTranslationJob(input,call,{root=process.cwd(),pollMs=250,waitMs=30000}={}) {
  const {executionId,taskDirectory}=input;
  if(!id(executionId)||!/^tasks\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskDirectory||''))throw Error('Invalid translation cleanup identity');
  const base=await openRoot(await fs.realpath(root));let taskRoot,control,lock,evidence;
  try {
    lock=await executionLock(base,executionId);taskRoot=await openDir(base,taskDirectory);
    try {control=await openDir(taskRoot,'run-state/remote-processing');} catch(error){if(error.code==='ENOENT')return {discarded:false};throw error;}
    let journal;try {journal=await readJson(control,'pending.json');} catch(error){if(error.code==='ENOENT')return {discarded:false};throw error;}
    if(journal.command?.executionId!==executionId||journal.command?.taskDirectory!==taskDirectory||journal.command?.skill!=='translate-html'||!id(journal.jobId))throw Error('Cleanup is restricted to this execution’s pending translate-html job');
    const journalPath=at(control,'pending.json');
    if(journal.phase==='merging')throw Error('Reconcile the pending merge before translation cleanup');
    if(journal.phase==='release_pending')return {discarded:true,originalExitCode:await releaseJournal(call,executionId,journal,journalPath)};
    let status=await call('scriptahub_skill_job_status',{executionId,jobId:journal.jobId});
    if(!terminalStates.includes(status.state))status=await call('scriptahub_skill_job_cancel',{executionId,jobId:journal.jobId});
    const deadline=Date.now()+waitMs;
    while(!terminalStates.includes(status.state)) {
      if(Date.now()>=deadline)throw Error('Translation cancellation is not yet confirmed; retain its pending journal');
      await new Promise(resolve=>setTimeout(resolve,pollMs));status=await call('scriptahub_skill_job_status',{executionId,jobId:journal.jobId});
    }
    if(!/^[a-f0-9]{64}$/.test(status.resultDigest||'')||typeof status.diagnosticsComplete!=='boolean')throw Error('Invalid terminal translation cleanup receipt');
    if(status.artifactsReleased===true){
      await atomic(control,journal.jobId+'.discarded.json',{executionId,jobId:journal.jobId,state:status.state,resultDigest:status.resultDigest,artifactsReleased:true});
      await fs.unlink(journalPath);return {discarded:true};
    }
    evidence=await retainEvidence(call,executionId,journal.jobId,status,control,{incomplete:!status.diagnosticsComplete});
    journal.phase='release_pending';journal.release={resultDigest:status.resultDigest,exitCode:evidence.exitCode,incomplete:!status.diagnosticsComplete,evidence:{directory:journal.jobId,receipt:'result.json',stdout:'stdout',stderr:'stderr'}};
    await atomic(control,'pending.json',journal);
    const originalExitCode=await releaseJournal(call,executionId,journal,journalPath);
    return {discarded:true,originalExitCode};
  } finally {await evidence?.jobDir.close();await lock?.close();await control?.close();await taskRoot?.close();await base.close();}
}
export function runRemoteSkill(input,call,options) {
  return runCommands(input.executionId,[input],call,options);
}

// One coordinator owns the execution from the first snapshot through the last
// release. Each command sees the files merged by its predecessor.
export function runRemoteSequence({executionId,taskDirectory,commands},call,options) {
  if(!Array.isArray(commands)||commands.length<1||commands.length>16)throw new Error('Provide 1 to 16 native commands');
  return runCommands(executionId,commands.map(command=>{
    if(!command||typeof command!=='object'||Array.isArray(command))throw new Error('Invalid native sequence entry');
    return {...command,executionId,taskDirectory};
  }),call,options);
}

async function runCommands(executionId,commands,call,{root=process.cwd(),sourceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),stdout=process.stdout,stderr=process.stderr,pollMs=1000,hook=async()=>{}}={}) {
  for(const command of commands)validateRemoteCommand(command);
  root=await fs.realpath(root);
  const base=await openRoot(root);
  let lock;
  try {
    lock=await executionLock(base,executionId);
    for(const command of commands) {
      const code=await runLockedCommand(command,call,{root,base,sourceRoot,stdout,stderr,pollMs,hook});
      if(code!==0)return code;
    }
    return 0;
  } finally {await lock?.close();await base.close();}
}

function validateRemoteCommand(input) {
  const {executionId,taskDirectory,skill,args=[],input:stdin=''}=input;
  if(!id(executionId)||!/^tasks\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskDirectory||'')||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill||'')||!Array.isArray(args)||args.length>256||args.some(a=>typeof a!=='string'||a.includes('\0'))||Buffer.byteLength(JSON.stringify(args))>60000||typeof stdin!=='string'||Buffer.byteLength(stdin)>65536) throw new Error('Invalid remote skill command');
}

export function nativeCommandHash(root, {executionId,taskDirectory,skill,args=[],input=''}) {
  return digest(JSON.stringify({executionId,taskDirectory,virtualCwd:root,skill,args,input}));
}

async function runLockedCommand(input,call,{root,base,sourceRoot,stdout,stderr,pollMs,hook}) {
  const {executionId,taskDirectory,skill,args=[],input:stdin=''}=input;
  let taskRoot,control,jobDir;
  try {
  taskRoot=await openDir(base,taskDirectory);
  control=await openDir(taskRoot,'run-state/remote-processing',{create:true});
  const journalPath=at(control,'pending.json');let journal;
  try {journal=await readJson(control,'pending.json');}catch(e){if(e.code!=='ENOENT')throw e;}
  const command={executionId,taskDirectory,virtualCwd:root,skill,args,input:stdin};
  const commandHash=nativeCommandHash(root,input);
  if(journal&&journal.commandHash!==commandHash)throw new Error('Reconcile the pending remote job before another command');
  if(journal?.phase==='release_pending')return await releaseJournal(call,executionId,journal,journalPath);
  const claimed=JSON.parse(await withParent(taskRoot,'run-state/claimed.json',async p=>{const h=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const st=await h.stat();if(!st.isFile()||st.nlink!==1||st.size>1024*1024)throw new Error('Invalid claimed task');return await h.readFile('utf8');}finally{await h.close();}}));
  if(claimed.task?.executionId!==executionId || claimed.task?.taskId!==taskDirectory.slice(6) || claimed.taskDirectory!==taskDirectory)throw new Error('Task directory does not belong to this execution');
  let savedScope;try{savedScope=await readJson(control,'book-scope.json');}catch(error){if(error.code!=='ENOENT')throw error;}
  if(savedScope&&(savedScope.executionId!==executionId||savedScope.bookId!==claimed.task.bookId))throw Error('Saved book scope belongs to another execution');
  const bookScope=await bookInputScope(taskRoot,{args,taskDirectory,virtualCwd:root,bookId:claimed.task.bookId,bookRootHint:savedScope?.bookRoot});
  const operation=await jobInputScope(taskRoot,{skill,args,taskDirectory,virtualCwd:root,savedScope:journal?.inputScope?.operation});
  const scope={...bookScope,
    allows:name=>bookScope.allows(name)&&(!operation||operation.allows(name)),
    traverse:name=>bookScope.traverse(name)&&(!operation||operation.traverse(name))};
  const inputScope={bookRoot:scope.bookRoot,assets:scope.assets,...(operation?{operation:{files:operation.files,trees:operation.trees}}:{})};
  if(scope.bookRoot&&!savedScope)await atomic(control,'book-scope.json',{executionId,bookId:claimed.task.bookId,bookRoot:scope.bookRoot});
  if(journal){
    if(journal.files.some(entry=>localControlPath(entry.path)||!scope.allows(entry.path)))throw Error('Pending snapshot contains resources outside the current input scope');
    journal.inputScope=inputScope;
  }
  await guardRemoteBackups(base,executionId,{ignorePending:journal?taskDirectory.slice(6):undefined});
  let freshJournal=false;
  if(!journal) {
    if(skill==='validate-book'&&(args[0]==='complete'||args.includes('--auto-correct'))&&args.some(arg=>arg==='--pdf'||arg.startsWith('--pdf=')||arg==='--english'||arg.startsWith('--english=')))throw Error('Source overrides are audit-only: use prepare without --auto-correct, or complete with sources declared inside the current book.');
    const receipt=await call('scriptahub_skills_preflight',{});
    const supported=receipt?.ok===true && receipt.skillCommands && Object.hasOwn(receipt.skillCommands,skill) ? receipt.skillCommands[skill] : null;
    if(!Array.isArray(supported)||!supported.length||supported.some(command=>typeof command!=='string'||!/^[a-z][a-z0-9-]*$/.test(command)))throw Error('The service must advertise its skill command contract before processing. Update the service and helper together.');
    if(args.includes('--help')) {stdout.write(JSON.stringify({skill,commands:supported,usage:'Read this skill’s SKILL.md for command arguments.'})+'\n');return 0;}
    const reason=receipt.unsupportedReasons&&Object.hasOwn(receipt.unsupportedReasons,skill)?receipt.unsupportedReasons[skill]:null;
    if(!supported.includes(args[0]))throw Error(`Unsupported ${skill} command: ${args[0] || '(missing)'}. ${typeof reason==='string'?reason+' ':''}Supported commands: ${supported.join(', ')}.`);
    const skillDir=await findSkill(sourceRoot,skill);let source,dependencies=[];
    try {
      source=await inventory(skillDir,{source:true,skill});
      try {const descriptor=await readJson(skillDir,'skill.json');dependencies=descriptor.sourceDependencies||[];}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }finally{await skillDir.close();}
    if(!Array.isArray(dependencies)||dependencies.some(prefix=>prefix!=='scriptahub-tasks/shared'
        && !(skill==='book-pdf'&&prefix==='validate-book/src')))throw Error('Invalid skill source dependencies');
    const entries=source.map(e=>[skill+'/'+e.path,e.sha256]);if(!source.length)throw new Error('Selected skill source is empty');
    for(const prefix of new Set(dependencies)) {
      const [ownerSkill,folder]=prefix.split('/');
      const required=folder==='src'?'browser.mjs':'batch-io.mjs';
      const owner=await findSkill(sourceRoot,ownerSkill);let shared;
      try {shared=await openDir(owner,folder);const files=await inventory(shared,{source:true,skill:ownerSkill});if(!files.some(file=>file.path===required))throw Error('Shared skill source is unavailable: '+prefix);entries.push(...files.map(e=>[prefix+'/'+e.path,e.sha256]));}
      finally {await shared?.close();await owner.close();}
    }
    const sourceMap=Object.fromEntries(entries.sort(([a],[b])=>a<b?-1:a>b?1:0));
    const files=args.length===1&&args[0]==='doctor'&&!stdin?[]:await inventory(taskRoot,{hook,scope}),manifest=Buffer.from(JSON.stringify(files));if(manifest.length>8*1024*1024)throw new Error('Manifest too large');
    journal={commandHash,command,jobId:crypto.randomUUID(),sourceDigest:digest(JSON.stringify(sourceMap)),inputScope,files,manifest:manifest.toString('base64'),phase:'uploading'};await atomic(control,'pending.json',journal,{exclusive:true});freshJournal=true;
  }
  const {jobId,files}=journal, manifest=Buffer.from(journal.manifest,'base64');
  let status;
  try {status=await call('scriptahub_skill_job_prepare',{executionId,jobId,virtualCwd:root,skill,args,input:stdin,sourceDigest:journal.sourceDigest,manifestSha256:digest(manifest),manifestSize:manifest.length});}
  catch(error) {
    if(freshJournal && error.admissionRejected===true) {
      await atomic(control,jobId+'.rejected.json',{jobId,command,rejectedAt:new Date().toISOString(),error:error.message,status:error.status});
      await fs.unlink(journalPath);
    }
    throw error;
  }
  if (status.state === 'uploading') {
  if(files.some(entry=>!scope.allows(entry.path)))throw Error('Pending job contains other books or catalogue files. Cancel this unstarted upload through the helper before retrying with the current-book scope.');
  async function upload(kind,name,buffer) {let last;for(let offset=0;offset<buffer.length;) {const data=buffer.subarray(offset,offset+uploadBlockSize('scriptahub_skill_job_upload',{executionId,jobId,kind,...(name?{path:name}:{}),offset},buffer.length-offset)); const reply=await call('scriptahub_skill_job_upload',{executionId,jobId,kind,...(name?{path:name}:{}),offset,data:data.toString('base64')}); if(reply.nextOffset!==offset+data.length)throw new Error('Invalid upload acknowledgement');offset=reply.nextOffset;last=reply;}return last;}
  const manifestReply=await upload('manifest',null,manifest);
  const available=manifestReply?.availableFiles ?? [];
  if(!Array.isArray(available)||available.length>files.length||new Set(available).size!==available.length||available.some(index=>!Number.isSafeInteger(index)||index<0||index>=files.length))throw new Error('Invalid reusable input inventory');
  const present=new Set(available);
  for(const [index,entry] of files.entries()) {await hook('before-upload',entry.path);await withParent(taskRoot,entry.path,async filename=>{const handle=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const hash=crypto.createHash('sha256');try {const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1||stat.size!==entry.size)throw new Error('Workspace changed during upload: '+entry.path);for(let offset=0;offset<entry.size;) {const data=Buffer.alloc(uploadBlockSize('scriptahub_skill_job_upload',{executionId,jobId,kind:'file',path:entry.path,offset},entry.size-offset));const {bytesRead}=await handle.read(data,0,data.length,offset);if(bytesRead!==data.length)throw new Error('Workspace changed during upload: '+entry.path);hash.update(data);if(!present.has(index)){const reply=await call('scriptahub_skill_job_upload',{executionId,jobId,kind:'file',path:entry.path,offset,data:data.toString('base64')});if(reply.nextOffset!==offset+bytesRead)throw new Error('Invalid upload acknowledgement');}offset+=bytesRead;}if(hash.digest('hex')!==entry.sha256)throw new Error('Workspace changed during upload: '+entry.path);}finally{await handle.close();}});}
  status=await call('scriptahub_skill_job_start',{executionId,jobId});
  }
  while(['uploading','starting','running','stopping'].includes(status.state)) {await new Promise(resolve=>setTimeout(resolve,pollMs));status=await call('scriptahub_skill_job_status',{executionId,jobId});}
  if(!['succeeded','failed','cancelled','interrupted'].includes(status.state)||!/^[a-f0-9]{64}$/.test(status.resultDigest||'')||typeof status.diagnosticsComplete!=='boolean')throw new Error('Invalid terminal processing receipt');
  const evidence=await retainEvidence(call,executionId,jobId,status,control,{stdout,stderr,reuse:{taskRoot,files},scope,hook});jobDir=evidence.jobDir;const {output,exitCode}=evidence;
  if(!status.diagnosticsComplete)throw new Error('Processing diagnostics are incomplete; server artifacts remain retained');
  const installedCandidate = skill === 'validate-book' && args[0] === 'complete'
    && status.state === 'failed' && status.exitCode === 3 && await installedLayoutCandidate(jobDir);
  const merge = status.state === 'succeeded' || installedCandidate;
  if(merge) {
    if(status.state==='succeeded' && status.exitCode!==0)throw new Error('Invalid successful processing exit code');
    journal.output=output;journal.phase='merging';journal.applied ||= [];await atomic(control,'pending.json',journal);
    await guardRemoteBackups(base,executionId,{ignorePending:taskDirectory.slice(6)});
    await mergeRemoteOutput({taskRoot,jobDir,journalPath,controlDir:control,journal,hook});
  }
  journal.phase='release_pending';journal.release={resultDigest:status.resultDigest,exitCode,evidence:{directory:jobId,receipt:'result.json',stdout:'stdout',stderr:'stderr',...(merge?{retained:'retained.json'}:{})}};
  await atomic(control,'pending.json',journal);
  return await releaseJournal(call,executionId,journal,journalPath);
  } finally {await jobDir?.close();await control?.close();await taskRoot?.close();}
}
