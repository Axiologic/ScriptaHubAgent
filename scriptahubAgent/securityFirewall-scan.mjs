import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { annotations } from './annotations.mjs';
import { callAgent } from './identity.mjs';

const scanInputRoot = dataDir => path.join(dataDir, 'security-firewall-input');
const scanCall = input => callAgent('securityFirewallAgent', 'securityFirewall_inspect_input', input);

export function submissionFields(metadata) {
  const fields = Object.fromEntries(Object.entries(metadata.values).filter(([field]) => field !== 'annotations'));
  for (const [index, item] of (annotations(metadata) || []).entries()) {
    for (const [name, value] of Object.entries(item)) if (typeof value === 'string') fields['annotations.' + index + '.' + name] = value;
  }
  return fields;
}

export async function removeScanInput(dataDir, id) {
  await fs.rm(path.join(scanInputRoot(dataDir), id), { recursive: true, force: true });
}

export async function inspectSubmission(directory, record, call = scanCall) {
  const { metadata } = record;
  const fields = submissionFields(metadata);
  const sources = record.files.filter(file => file.originalName !== 'source-edition.html' || metadata.kind !== 'fork');
  const files = [];
  for (const file of sources) {
    if (path.basename(file.name) !== file.name) throw Error('Invalid attachment path');
    files.push({ format: path.extname(file.name).slice(1), sha256: file.sha256, size: (await fs.stat(path.join(directory, file.name))).size });
  }
  const manifest = JSON.stringify({ fields, files });
  const digest = createHash('sha256').update(manifest).digest('hex');
  const root = scanInputRoot(path.dirname(path.dirname(directory)));
  const destination = path.join(root, record.id);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const existing = await fs.readFile(path.join(destination, 'input.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing === null) {
    const staging = await fs.mkdtemp(path.join(root, '.staging-'));
    try {
      for (const [index, file] of sources.entries()) {
        await fs.link(path.join(directory, file.name), path.join(staging, String(index)));
      }
      await fs.writeFile(path.join(staging, 'input.json'), manifest, { mode: 0o600, flag: 'wx' });
      await fs.rename(staging, destination);
    } finally { await fs.rm(staging, { recursive: true, force: true }); }
  } else if (existing !== manifest) throw Error('Submission scan inputs changed');
  const result = await call({ action: 'scan', id: record.id, digest });
  if (result.digest !== digest) throw Error('securityFirewall is unavailable');
  if (result.state === 'pending') return result;
  if (!['passed', 'review', 'rejected'].includes(result.state) || !Array.isArray(result.findings)) {
    throw Error('securityFirewall is unavailable');
  }
  return result;
}
