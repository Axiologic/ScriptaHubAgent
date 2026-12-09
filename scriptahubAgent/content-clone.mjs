import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {publicationError as fail} from './publication-transfer.mjs';

export function contentClonePath(repository) {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\.git$/i.exec(repository);
  if (!match || match.slice(1).some(part => part === '.' || part === '..')) throw Error('Invalid content repository');
  return path.join('content-repositories', ...match.slice(1).map(part => part.toLowerCase()));
}

async function ensureDirectory(directory) {
  await fs.mkdir(directory,{mode:0o755}).catch(error => {if (error.code !== 'EEXIST') throw error;});
  if (!(await fs.lstat(directory)).isDirectory()) throw Error('Invalid content repository directory');
}

export async function withContentClone(workspace,repository,gitFactory,callback) {
  if (!workspace) throw Error('The Ploinky workspace mount is unavailable');
  const relative = contentClonePath(repository);
  let directory = await fs.realpath(workspace);
  for (const component of relative.split(path.sep)) {
    directory = path.join(directory,component);
    await ensureDirectory(directory);
  }
  const lock = await fs.open(path.join(directory,'publication.lock'),constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o644);
  try {
    const stat = await lock.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid content repository lock');
    const acquired = await new Promise((resolve,reject) => {
      const child = spawn('/usr/bin/flock',['--exclusive','--nonblock','--conflict-exit-code','75','3'],
        {stdio:['ignore','ignore','ignore',lock.fd]});
      child.once('error',reject);
      child.once('close',code => code === 0 || code === 75 ? resolve(code === 0) : reject(Error('Content repository lock failed')));
    });
    if (!acquired) return null;
    const git = await gitFactory(directory,{lockFd:lock.fd});
    if (!(await fs.lstat(path.join(directory,'HEAD')).catch(error => {if (error.code !== 'ENOENT') throw error;}))) {
      await git('init','--bare');
    }
    const remotes = (await git('remote')).split('\n').filter(Boolean);
    if (!remotes.includes('origin')) await git('remote','add','origin',repository);
    if ((await git('config','--local','--get','remote.origin.url')).toLowerCase() !== repository.toLowerCase()) {
      throw Error('Content repository origin differs from the configured destination');
    }
    const writePublicationRef = async (executionId,commit) => {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(executionId)) throw Error('Invalid publication execution ID');
      const namespace = ['refs','scriptahub','publications'];
      const ref = [...namespace,executionId].join('/');
      let parent = directory;
      for (const component of namespace) {
        parent = path.join(parent,component);
        const info = await fs.lstat(parent).catch(error => {if (error.code !== 'ENOENT') throw error;});
        if (!info) break;
        if (!info.isDirectory()) throw Error('Invalid publication reference directory');
      }
      // The clone lock outlives the Git subprocess. A lock on this owned ref
      // can only remain here after an interrupted write.
      const refLock = path.join(directory,ref+'.lock');
      const info = await fs.lstat(refLock).catch(error => {if (error.code !== 'ENOENT') throw error;});
      if (info) {
        if (!info.isFile() || info.nlink !== 1) throw Error('Invalid publication reference lock');
        await fs.unlink(refLock);
      }
      await git('update-ref','--no-deref',...(commit ? [ref,commit] : ['-d',ref]));
    };
    return await callback({git,directory,relative,writePublicationRef,
      indexedGit:indexFile => gitFactory(directory,{lockFd:lock.fd,indexFile})});
  } finally { await lock.close(); }
}

export async function stageContentTree({indexedGit},bytes,editable,parent,author,executionId,retained) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(),'scriptahub-index-'));
  const scratch = path.join(temporary,'publication-content');
  try {
    const git = await indexedGit(path.join(temporary,'index'));
    await git('read-tree',...(parent ? [parent] : ['--empty']));
    for (const [name,value] of bytes) {
      await fs.writeFile(scratch,value,{mode:0o600,flag:'wx'});
      const blob = await git('hash-object','-w','--no-filters',scratch);
      let unchanged = false;
      if (parent) {
        const existing = await git('--literal-pathspecs','ls-tree',parent,'--',name);
        const match = /^100(?:644|755) blob ([a-f0-9]{40})\t/.exec(existing);
        unchanged = blob === match?.[1];
        if (existing && (!match || (!editable.has(name) && !unchanged))) {
          fail('Publication would overwrite an existing resource: ' + name,409);
        }
      }
      if (!unchanged) await git('update-index','--add','--cacheinfo','100644',blob,name);
      await fs.unlink(scratch);
    }
    const tree = await git('write-tree');
    if (parent && tree === await git('rev-parse',parent+'^{tree}')) return null;
    if (retained) {
      const object = Buffer.from(retained.object,'base64');
      if (!object.toString('utf8').startsWith('tree '+tree+'\n')) throw Error('Retained commit differs from the verified tree');
      await fs.writeFile(scratch,object,{mode:0o600,flag:'wx'});
      const commit = await git('hash-object','-t','commit','-w',scratch);
      if (commit !== retained.commit) throw Error('Retained commit identity changed');
      return {tree,commit};
    }
    const commit = await git('-c','user.name='+author.name,'-c','user.email='+author.email,'commit-tree',tree,
      ...(parent ? ['-p',parent] : []),'-m','Publish ScriptaHub book','-m','ScriptaHub execution: '+executionId);
    return {tree,commit};
  } finally { await fs.rm(temporary,{recursive:true,force:true}); }
}
