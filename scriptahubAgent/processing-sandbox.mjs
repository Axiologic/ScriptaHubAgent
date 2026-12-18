import path from 'node:path';
import { parseArgs } from 'node:util';

const commands = Object.freeze({
  'book-pdf':['export','moderation-render','render-html'],
  'comprehensive-summary':['doctor','batch-contract','submit-batch','prepare','status','build','validate'],
  doc2pdf:['doctor','convert','validate','structure'], html2doc:['doctor','convert','validate'],
  'humanise-html':['doctor','prepare','status','build','validate','repair'],
  'marketing-summary':['doctor','batch-contract','submit-batch','prepare','status','build','validate'],
  pdf2html:['doctor','convert','check','decorations','fonts'], 'relevant-keywords':['doctor','batch-contract','submit-batch','analyze','status','build'],
  'short-description':['doctor','batch-contract','submit-batch','prepare','status','build','validate'],
  'translate-html':['doctor','batch-contract','submit-batch','prepare','status','build','validate','repair'],
  'validate-book':['doctor','prepare','status','report','complete','complete-plan','complete-status','apply-annotations','compare-edition'],
  'theatrical-audio':['providers','validate','draft','verify','preview'],
  'shf-presentation-creator':['install-player','analyze','compile','validate','voice-tasks','attach-voice','catalog','music','captions'],
});
export function skillCommandContract(skills = Object.keys(commands)) {
  return Object.fromEntries(skills.filter(skill => Object.hasOwn(commands, skill)).map(skill => [skill, [...commands[skill]]]));
}
// The theatrical-audio commands above need no speech engine. Every other one (say, render, plan, voices, doctor, setup) does:
// ScriptaHub installs none and calls no cloud voice service, so they are all refused with this reason.
export const SPEECH_UNSUPPORTED = 'Speech generation is not supported on ScriptaHub: no speech engine is installed and no cloud voice service is used. Existing audio can still be verified, previewed and attached.';
// Why a skill's other commands are missing from its contract; the preflight receipt carries it to the task helper.
export const unsupportedReasons = skills => skills.includes('theatrical-audio') ? {'theatrical-audio':SPEECH_UNSUPPORTED} : {};
const fail = message => { throw Object.assign(new Error(message),{status:400}); };
const fixedRoots = ['/usr','/bin','/sbin','/lib','/lib64','/opt','/proc','/dev','/tmp','/etc','/run','/var'];
export const editionClaimPath = 'run-state/claimed.json';
export const usesEditionClaim = (skill,args) => skill === 'validate-book' && args[0] === 'apply-annotations';

export function validateEditionClaimArgument(args, taskDirectory, virtualCwd) {
  const {tokens} = parseArgs({args,strict:false,allowPositionals:true,tokens:true,options:{claim:{type:'string'}}});
  const claims=tokens.filter(token=>token.kind==='option'&&token.name==='claim');
  const expected=taskDirectory+'/'+editionClaimPath;
  if(claims.length!==1||![expected,virtualCwd+'/'+expected].includes(claims[0].value)) {
    fail('Annotations must use the reserved claim');
  }
}

export function validateVirtualCwd(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value === '/' || value.length > 1024
    || /[\0\r\n\\]/.test(value) || path.posix.normalize(value) !== value
    || value.split('/').slice(1).some(part => !part || part === '.' || part === '..')
    || fixedRoots.some(root => value === root || value.startsWith(root+'/') || root.startsWith(value+'/'))) fail('Invalid virtual working directory');
  return value;
}

export function validateSkillCommand(skill,args,input) {
  if (skill === 'theatrical-audio' && Array.isArray(args) && !commands[skill].includes(args[0])) fail(SPEECH_UNSUPPORTED);
  if (!Object.hasOwn(commands,skill) || !Array.isArray(args) || args.length > 256
    || args.some(value => typeof value !== 'string' || value.includes('\0'))
    || Buffer.byteLength(JSON.stringify(args)) > 60000 || typeof input !== 'string' || Buffer.byteLength(input) > 65536
    || !commands[skill].includes(args[0])) fail('Invalid skill command');
  const options = args.filter(arg=>arg.startsWith('--')).map(arg=>arg.split('=')[0]);
  if (skill === 'validate-book' && options.some(option => ['--chromium','--pdftotext','--pdffonts','--pdfimages','--pdftohtml','--pdf2html'].includes(option))) fail('Executable overrides are not supported');
  if (skill === 'theatrical-audio' && options.some(option => ['--engine','--python','--config','--credentials-file','--workspace-root','--settings'].includes(option))) fail('Audio engine, runtime or credential overrides are not supported');
}

const RUNTIME='/opt/scriptahub/runtime';
const safeAbsolute=value=>typeof value==='string'&&value.startsWith('/')&&value!=='/'&&!/[\0\r\n\\]/.test(value)&&path.posix.normalize(value)===value;
// The view is the service-owned source snapshot plus image dependency paths; each dependency keeps its image path in the sandbox.
// The baked image tree is never bound, so the sandbox runs exactly the captured source.
function runtimeBinds(view,imageRoot) {
  const invalid=()=>{throw Object.assign(new Error('Processing runtime view is required'),{status:503});};
  if(!safeAbsolute(imageRoot)||!view||typeof view!=='object'||!safeAbsolute(view.snapshot)||!Array.isArray(view.binds)
    ||[imageRoot,RUNTIME].some(root=>view.snapshot===root||view.snapshot.startsWith(root+'/')||root.startsWith(view.snapshot+'/')))invalid();
  return view.binds.flatMap(bind=>{
    if(!bind||typeof bind!=='object'||!safeAbsolute(bind.source)||!bind.source.startsWith(imageRoot+'/'))invalid();
    const relative=bind.source.slice(imageRoot.length+1);
    if(!relative.startsWith('skills/')||relative.split('/').some(part=>!part||part==='.'||part==='..')||bind.destination!==RUNTIME+'/'+relative)invalid();
    return ['--ro-bind',bind.source,bind.destination];
  });
}

// jobDirectory is service-generated and never derived from virtualCwd.
export function sandboxCommand({virtualCwd,taskId,jobDirectory,skill,args,input,view},{imageRoot=RUNTIME}={}) {
  validateVirtualCwd(virtualCwd); validateSkillCommand(skill,args,input);
  const binds=runtimeBinds(view,imageRoot);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(taskId || '') || !path.isAbsolute(jobDirectory)) fail('Invalid processing task');
  const parents=[]; let current='';
  for (const part of virtualCwd.slice(1).split('/')) { current += '/'+part; parents.push('--dir',current); }
  const destination=virtualCwd+'/tasks/'+taskId;
  if(usesEditionClaim(skill,args))validateEditionClaimArgument(args,'tasks/'+taskId,virtualCwd);
  const claimBind=usesEditionClaim(skill,args)
    ? ['--ro-bind',path.join(jobDirectory,editionClaimPath),destination+'/'+editionClaimPath] : [];
  const bwrap=['--die-with-parent','--new-session','--unshare-all','--cap-drop','ALL','--clearenv',
    '--ro-bind','/usr','/usr','--symlink','usr/bin','/bin','--symlink','usr/sbin','/sbin',
    '--symlink','usr/lib','/lib','--symlink','usr/lib64','/lib64',
    '--dir','/opt','--dir','/opt/scriptahub','--ro-bind',view.snapshot,RUNTIME,...binds,
    '--dir','/etc','--ro-bind','/etc/fonts','/etc/fonts','--ro-bind','/etc/chromium.d','/etc/chromium.d','--ro-bind','/etc/libreoffice','/etc/libreoffice',
    '--proc','/proc','--dev','/dev','--size','67108864','--tmpfs','/dev/shm',
    '--size','1073741824','--tmpfs','/tmp','--dir','/tmp/home','--dir','/tmp/cache',
    ...parents,'--dir',virtualCwd+'/tasks','--bind',jobDirectory,destination,...claimBind,'--remount-ro','/dev','--remount-ro','/proc','--remount-ro','/','--chdir',virtualCwd,
    '--setenv','PATH','/usr/local/bin:/usr/bin:/bin','--setenv','HOME','/tmp/home',
    '--setenv','TMPDIR','/tmp','--setenv','XDG_CACHE_HOME','/tmp/cache',
    '--setenv','HF_HUB_OFFLINE','1','--setenv','TRANSFORMERS_OFFLINE','1',
    '--','/usr/local/bin/node','/opt/scriptahub/runtime/run-skill.mjs',skill,...args];
  return {command:'/usr/bin/python3',args:[path.join(import.meta.dirname,'deployment/processing-launch.py'),String(process.pid),...bwrap],input};
}
