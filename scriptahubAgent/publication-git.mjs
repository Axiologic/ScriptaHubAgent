import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { publicationError as fail } from './publication-transfer.mjs';
const execute = promisify(execFile);
export const gitObjectId = (type, content) => createHash('sha1')
  .update(Buffer.from(type + ' ' + content.length + '\0')).update(content).digest('hex');

function runLockedGit(args,{cwd,env,lockFd}) {
  return new Promise((resolve,reject) => {
    const child = spawn('git',args,{cwd,env,timeout:120000,stdio:['ignore','pipe','pipe',lockFd]});
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      stdout += chunk;
      if (stdout.length > 8 * 1024 * 1024) child.kill();
    });
    child.stderr.on('data',chunk=>{stderr = (stderr + chunk).slice(-4096);});
    child.once('error',reject);
    child.once('close',code => code === 0 ? resolve({stdout}) : reject(Object.assign(Error('Git failed'),{code,stderr})));
  });
}

export async function publicationGit(directory,{lockFd,indexFile}={}) {
  // The service reads the public repository and constructs the approved commit.
  const env = { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: directory,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'http.followRedirects', GIT_CONFIG_VALUE_1: 'false',
    GIT_CONFIG_KEY_2: 'core.hooksPath', GIT_CONFIG_VALUE_2: '/dev/null',
    ...(indexFile && {GIT_INDEX_FILE:indexFile}) };
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  return async (...args) => {
    try {
      const { stdout } = lockFd === undefined
        ? await execute('git', args, { cwd: directory, env, timeout: 120000, maxBuffer: 8 * 1024 * 1024 })
        : await runLockedGit(args,{cwd:directory,env,lockFd});
      return stdout.trim();
    } catch (error) {
      const detail = String(error.stderr || '').replace(/https:\/\/[^\s/@]+:[^\s/@]+@/g, 'https://[redacted]@').slice(-1500);
      throw Object.assign(new Error(`Publication Git ${args[0]} failed${detail ? ': ' + detail.trim() : ''}`), {
        status: 502,
        gitExitCode: error.code
      });
    }
  };
}
export async function writePackageFile(root, name, bytes) {
  let current = root;
  for (const part of name.split('/').slice(0, -1)) {
    current = path.join(current, part);
    try { await fs.mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!(await fs.lstat(current)).isDirectory()) fail('Publication path contains a symlink or non-directory');
  }
  const filename = path.join(root, name);
  const existing = await fs.lstat(filename).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (existing && !existing.isFile()) fail('Publication file is not a regular file');
  if (existing) await fs.unlink(filename); // Do not follow a baseline hard link.
  await fs.writeFile(filename, bytes, { flag: 'wx', mode: 0o600 });
}
