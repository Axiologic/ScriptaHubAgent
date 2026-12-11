import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';

export async function withFileLock(filename, callback, mode = 0o600) {
  const lock = await fs.open(filename, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, mode);
  try {
    const stat = await lock.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid lock file');
    const acquired = await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/flock', ['--exclusive', '--nonblock', '--conflict-exit-code', '75', '3'],
        { stdio: ['ignore', 'ignore', 'ignore', lock.fd] });
      child.once('error', reject);
      child.once('close', code => code === 0 || code === 75 ? resolve(code === 0) : reject(Error('Could not lock file')));
    });
    return acquired ? await callback(lock.fd) : null;
  } finally { await lock.close(); }
}
