import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { manuscriptLimits } from './document-wire.mjs';
import { uploadLimits } from './site/assets/submission-policy.js';

const parser = fileURLToPath(new URL('./manuscript-extract.py', import.meta.url));
const denied = () => Error('Manuscript extraction unavailable');

// The parser sees one verified file over stdin. Never mount the submission directory.
export async function extractManuscript(bytes, format, { timeout = 20000 } = {}) {
  if (process.platform !== 'linux' || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > uploadLimits.fileBytes
    || !['pdf', 'docx'].includes(format) || !Number.isSafeInteger(timeout) || timeout <= 0) throw denied();
  const args = [
    '--die-with-parent', '--new-session', '--unshare-all', '--cap-drop', 'ALL', '--clearenv',
    '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64',
    '--dir', '/dev', '--dev-bind', '/dev/null', '/dev/null', '--ro-bind', parser, '/extract.py',
    '--size', '67108864', '--tmpfs', '/tmp', '--remount-ro', '/',
    '--chdir', '/tmp', '--', '/usr/bin/python3', '-I', '/extract.py', format,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/bwrap', args, { env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let length = 0, failed = false;
    const stop = () => { failed = true; child.kill('SIGKILL'); };
    const timer = setTimeout(stop, timeout);
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > manuscriptLimits.text) return stop();
      chunks.push(chunk);
    });
    child.stdin.on('error', stop);
    child.stdout.on('error', stop);
    child.on('error', () => { failed = true; });
    child.on('close', code => {
      clearTimeout(timer);
      if (failed || code !== 0) return reject(denied());
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        if (!text.trim()) throw denied();
        resolve(text);
      } catch { reject(denied()); }
    });
    child.stdin.end(bytes);
  });
}
