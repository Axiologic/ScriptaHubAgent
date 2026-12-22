import { describeScanPolicy, createScanIdentity, verifyScanResult } from './scan-contract.mjs';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { annotations } from './annotations.mjs';
import { callAgent } from './identity.mjs';

export function configuredScanPolicy() {
  const current = process.env.INPUT_GUARD_ANALYSIS_ID;
  const legacy = process.env.SECURITY_FIREWALL_ANALYSIS_ID;
  if (current !== undefined && legacy !== undefined && current !== legacy) throw Error('Conflicting scanner analysis IDs');
  const analysisId = current ?? legacy;
  if (analysisId === undefined) return null;
  return describeScanPolicy({revision:'technical-editorial-v1',analysisId});
}

const scanInputRoot = dataDir => path.join(dataDir, 'input-guard-input');
const scanCall = input => callAgent('inputGuardAgent', 'inputGuard_inspect_input', input);

export async function confirmedScanPolicy(binding, call = scanCall) {
  try {
    const policy = configuredScanPolicy();
    if (!binding) return policy === null;
    if (!policy || binding.analysisId !== policy.analysisId || binding.policyId !== policy.policyId) return false;
    const remote = await call({ action: 'describe', contractVersion: 2 });
    return isDeepStrictEqual(policy, remote) && isDeepStrictEqual(policy, configuredScanPolicy());
  } catch { return false; }
}

export function submissionFields(metadata) {
  const fields = Object.fromEntries(Object.entries(metadata.values).filter(([field]) => field !== 'annotations'));
  for (const [index, item] of (annotations(metadata) || []).entries()) {
    for (const [name, value] of Object.entries(item)) if (typeof value === 'string') fields['annotations.' + index + '.' + name] = value;
  }
  return fields;
}

export async function removeScanInput(dataDir, id) {
  await fs.rm(path.join(scanInputRoot(dataDir), id), { recursive: true, force: true });
  await fs.rm(path.join(dataDir, 'security-firewall-input', id), { recursive: true, force: true });
}

export function scanSources(record) {
  return record.files.map((file, index) => ({ file, index }))
    .filter(({file}) => file.originalName !== 'source-edition.html' || record.metadata.kind !== 'fork');
}

// Keep the scanner manifest in a stable ordered byte representation.
export function scanFile(file, size) {
  return { format: path.extname(file.name).slice(1), sha256: file.sha256, size };
}

export function scanManifest(fields, files) {
  const manifest = JSON.stringify({ fields, files });
  return { manifest, digest: createHash('sha256').update(manifest).digest('hex') };
}

async function scanDetails(directory, record) {
  const fields = submissionFields(record.metadata);
  const sources = scanSources(record);
  const files = [];
  for (const {file} of sources) {
    if (path.basename(file.name) !== file.name) throw Error('Invalid attachment path');
    files.push(scanFile(file, (await fs.stat(path.join(directory, file.name))).size));
  }
  const destination = path.join(scanInputRoot(path.dirname(path.dirname(directory))), record.id);
  return { fields, sources, files, destination, ...scanManifest(fields, files) };
}

// Scans and retries must name the same version 2 job.
async function scanIdentity(record, { fields, sources, files }, policy, call) {
  const { metadata } = record;
  const descriptor = await call({action:'describe',contractVersion:2});
  if (!isDeepStrictEqual(descriptor,policy)) throw Error('Scanner policy mismatch');
  const queue = ['edit','animation'].includes(metadata.kind) ? 'edit-book' : 'add-books';
  if (sources.some(({file}) => file.role !== undefined && !['manuscript','cover'].includes(file.role))) throw Error('Unsupported source role');
  const context = {owner:record.owner,workflow:queue,queue,kind:metadata.kind,
    originalIndexes:sources.map(({index})=>index),
    sources:[...Object.keys(fields).map((field,index)=>({id:`field-${index}`,field,role:field.startsWith('annotations.')?'annotation':queue === 'edit-book'?'edit_instruction':'brief'})),
      ...sources.map(({file,index})=>({id:`file-${index}`,originalIndex:index,role:file.role === 'cover'?'cover':'manuscript'}))]};
  return { context, identity: createScanIdentity({id:record.id,fields,files,policy,...context}) };
}

const readManifest = destination => fs.readFile(path.join(destination, 'input.json'), 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});

export async function inspectSubmission(directory, record, call = scanCall) {
  const details = await scanDetails(directory, record);
  const { sources, manifest, digest, destination } = details;
  const root = path.dirname(destination);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const existing = await readManifest(destination);
  if (existing === null) {
    const staging = await fs.mkdtemp(path.join(root, '.staging-'));
    try {
      for (const [index, {file}] of sources.entries()) {
        await fs.link(path.join(directory, file.name), path.join(staging, String(index)));
      }
      await fs.writeFile(path.join(staging, 'input.json'), manifest, { mode: 0o600, flag: 'wx' });
      await fs.rename(staging, destination);
    } finally { await fs.rm(staging, { recursive: true, force: true }); }
  } else if (existing !== manifest) throw Error('Submission scan inputs changed');
  const policy = configuredScanPolicy();
  if (policy) {
    const { context, identity } = await scanIdentity(record, details, policy, call);
    const response = await call({action:'scan',id:record.id,digest,contractVersion:2,identity,context});
    const result = verifyScanResult(identity,response);
    if (!isDeepStrictEqual(configuredScanPolicy(),policy)) throw Error('Scanner policy changed');
    return {...result, scanBinding:{contractVersion:2,contextDigest:identity.contextDigest,policyId:identity.policyId,analysisId:identity.analysisId,resultDigest:response.resultDigest}};
  }
  const result = await call({ action: 'scan', id: record.id, digest });
  if (result?.digest !== digest) return { state: 'unavailable' };
  return result;
}

// The stored scan input must still be the one derived from the signed record.
export async function scanInputMatches(directory, record) {
  const { destination, manifest } = await scanDetails(directory, record);
  return await readManifest(destination) === manifest;
}

// True after a reset, false while the scanner is busy or already has a result.
export async function retryScan(directory, record, call = scanCall) {
  const details = await scanDetails(directory, record);
  const policy = configuredScanPolicy();
  const reply = await call(policy
    ? { action: 'retry', contractVersion: 2, id: record.id, identity: (await scanIdentity(record, details, policy, call)).identity }
    : { action: 'retry', id: record.id, digest: details.digest });
  for (const ok of [true, false]) if (isDeepStrictEqual(reply, { ok })) return ok;
  throw Error('Unexpected scanner answer');
}
