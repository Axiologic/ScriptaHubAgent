import {execFile,spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';

const execute = promisify(execFile);
const commitId = /^[a-f0-9]{40}$/;
const tool = 'scriptahub_task_publish';

async function gitAuthor(executeGit) {
  const identity = await executeGit('git',['var','GIT_AUTHOR_IDENT'],{encoding:'utf8'}).then(({stdout}) =>
    /^(.*?) <([^<>]+)> \d+ [+-]\d{4}$/.exec(stdout.trim())).catch(() => null);
  if (!identity) throw Error('Configure the robot Git name and email in RoboTeam');
  return {name:identity[1],email:identity[2]};
}

export async function queuePublication(call,executionId,{executeGit=execute}={}) {
  return call(tool,{action:'enqueue',executionId,author:await gitAuthor(executeGit).catch(() => undefined)});
}

async function visibleCheckout(push) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\.git$/i.exec(push.repository);
  if (!match || match.slice(1).some(part => part === '.' || part === '..')) throw Error('Invalid publication destination');
  const relative = path.join('content-repositories', ...match.slice(1).map(part => part.toLowerCase()));
  if (push.relativeCheckout !== relative || !path.isAbsolute(push.checkout) || !push.checkout.endsWith('/'+relative)) {
    throw Error('Invalid publication checkout');
  }
  const directory = await fs.realpath(push.checkout).catch(() => null);
  if (directory !== push.checkout || !(await fs.lstat(path.join(directory,'HEAD')).catch(() => null))?.isFile()) {
    throw Error('The publication clone is unavailable in the RoboTeam workspace');
  }
  return directory;
}

async function withReadLock(directory,callback) {
  const handle = await fs.open(path.join(directory,'publication.lock'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid content repository lock');
    const acquired = await new Promise((resolve,reject) => {
      const child = spawn('/usr/bin/flock',['--exclusive','--nonblock','--conflict-exit-code','75','3'],
        {stdio:['ignore','ignore','ignore',handle.fd]});
      child.once('error',reject);
      child.once('close',code => code === 0 || code === 75 ? resolve(code === 0) : reject(Error('Content repository lock failed')));
    });
    if (acquired) return await callback(handle.fd);
  } finally { await handle.close(); }
}

function pushFromReadOnlyClone(args,env,lockFd) {
  // The Git subprocess inherits the lock so it stays held if the caller exits.
  return new Promise((resolve,reject) => {
    const child = spawn('git',args,{env,timeout:120000,stdio:['ignore','ignore','pipe',lockFd]});
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',data => {stderr = (stderr + data).slice(-4096);});
    child.once('error',reject);
    child.once('close',code => code === 0 ? resolve() : reject(Object.assign(Error('Git push failed'),{stderr})));
  });
}

export async function publishQueuedBooks(call,{pushGit=pushFromReadOnlyClone,executeGit=execute}={}) {
  const {executions} = await call(tool,{action:'list'});
  const results = [];
  if (!executions.length) return {results};
  const author = await gitAuthor(executeGit).catch(() => undefined);
  for (const executionId of executions) {
    const operation = (action,input={}) => call(tool,{executionId,action,...input});
    try {
      const ready = await operation('ready',{author});
      const push = ready.push;
      if (!push) {
        results.push(ready);
        continue;
      }
      if (!commitId.test(push.commit) || typeof push.branch !== 'string' || !push.branch) throw Error('Invalid staged commit');
      const directory = await visibleCheckout(push);
      let pushError;
      const attempted = await withReadLock(directory,async lockFd => {
        const approval = await operation('begin',{tree:push.commit});
        if (approval.authorizedCommit !== push.commit) return false;
        const env = {...process.env,GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https',GIT_OPTIONAL_LOCKS:'0'};
        const args = ['-c','safe.directory='+directory,'-c','core.hooksPath=/dev/null','-c','http.followRedirects=false',
          '--git-dir='+directory,'push','--porcelain','--no-force','--no-mirror','--no-follow-tags',
          '--recurse-submodules=no','--',push.repository,push.commit+':refs/heads/'+push.branch];
        const current = await operation('start-push',{tree:push.commit});
        if (current.authorizedCommit !== push.commit) return false;
        try {
          await pushGit(args,env,lockFd);
        } catch (error) {
          const rejected = /authentication|access denied|permission denied|403|401/i.test(error.stderr ?? '');
          if (rejected && !current.wasAttempting) await operation('rejected',{tree:push.commit});
          pushError = rejected
            ? 'GitHub rejected the publishing robot credential. Check its write access in RoboTeam.'
            : 'Git push did not confirm success. The queued edition will be retried.';
        }
        return true;
      });
      const result = attempted ? await operation('reconcile') : await operation('confirm');
      results.push({...result,...(pushError && result.state !== 'completed' && {error:pushError})});
    } catch (error) {
      results.push({executionId,state:'pending',error:error.message});
    }
  }
  return {results};
}
