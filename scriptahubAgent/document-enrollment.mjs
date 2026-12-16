import { loadDocumentConfig, manuscriptGraphDigest, manuscriptLimits } from './document-wire.mjs';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createPublicKey } from 'node:crypto';
import { scanFile, scanManifest, submissionFields } from './securityFirewall-scan.mjs';
import { validApproval } from './securityFirewall-verdict.mjs';
import { coverImageBytes, documentExtensions, uploadLimits } from './site/assets/submission-policy.js';

export function eligibleProposal(record) {
  const fields = submissionFields(record.metadata);
  return record.metadata.kind === 'book-proposal' && !record.metadata.targetBookId && !record.metadata.bookId
    && !record.source && Array.isArray(record.files) && !record.files.length && !record.metadata.values?.annotations
    && Object.values(fields).every(value => typeof value === 'string')
    && Buffer.byteLength(JSON.stringify({fields, files: []})) <= 65536;
}

export function eligibleManuscript({ metadata, files, source }) {
  if (metadata.kind !== 'manuscript' || metadata.targetBookId || metadata.bookId || source
    || metadata.values.annotations !== undefined || !Array.isArray(files)
    || Object.values(metadata.values).some(value => typeof value !== 'string')
    || Buffer.byteLength(JSON.stringify(metadata.values)) > manuscriptLimits.fields) return false;
  const cover = files.at(-1)?.role === 'cover';
  const count = files.length - Number(cover);
  if (cover !== (metadata.values.coverMode === 'upload') || count < 1 || count > uploadLimits.count) return false;
  return files.every((file, index) => {
    if (typeof file?.name !== 'string' || path.basename(file.name) !== file.name
      || !/^[a-f0-9]{64}$/.test(file.sha256)) return false;
    const extension = path.extname(file.name);
    if (index === count) return ['.png', '.jpg', '.webp'].includes(extension);
    return (file.role === undefined || file.role === 'manuscript') && documentExtensions.includes(extension);
  });
}

export function eligibleDocument(record, graphDigest) {
  return graphDigest === manuscriptGraphDigest ? eligibleManuscript(record) : eligibleProposal(record);
}

async function attachmentSize(directory, file) {
  // Only the upload handler has in-memory buffers. Never use a size declared by the submitter.
  if (directory === undefined && Buffer.isBuffer(file.bytes)) return file.bytes.length;
  const handle = await fs.open(path.join(directory, file.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw Error('Invalid manuscript attachment');
    return stat.size;
  } finally { await handle.close(); }
}

export async function manuscriptSource(record, directory) {
  if (!eligibleManuscript(record)) throw Error('Invalid manuscript source');
  const fields = submissionFields(record.metadata);
  const files = [];
  let total = 0;
  for (const file of record.files) {
    const size = await attachmentSize(directory, file);
    const cover = file.role === 'cover';
    if (!cover) total += size;
    if (size < 1 || size > (cover ? coverImageBytes : uploadLimits.fileBytes) || total > uploadLimits.totalBytes) {
      throw Error('Invalid manuscript size');
    }
    files.push(scanFile(file, size));
  }
  return { fields, files, digest: scanManifest(fields, files).digest };
}

export function reservationFor(store, id) {
  return store?.db.prepare('SELECT * FROM document_reservations WHERE submission_id=?').get(id);
}

// This configuration is service-private. Missing configuration leaves the pilot disabled.
export async function enrollmentForAdmission(dataDir, record, decision, store, reserve = false) {
  const config = await loadDocumentConfig(path.join(dataDir, 'server-state', 'document-reader.json'));
  const pinned = reservationFor(store, record.id);
  if (!config) { if (pinned) throw Error('Document enrollment configuration unavailable'); return null; }
  if (!config || config.version !== 1 || typeof config.policyId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(config.policyId)
    || !/^[a-f0-9]{64}$/.test(config.graphDigest || '') || (config.submissionIds !== undefined && !Array.isArray(config.submissionIds))
    || (config.submissionIds || []).some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
    throw Error('Invalid document enrollment configuration');
  }
  if (!(config.submissionIds || []).includes(record.id)) { if (pinned) throw Error('Document enrollment withdrawn'); return null; }
  try {
    const key = createPublicKey(config.controllerKey);
    if (key.asymmetricKeyType !== 'ed25519' || !config.controllerKey.startsWith('-----BEGIN PUBLIC KEY-----')) throw Error();
    const channel = Buffer.from(config.channelKey, 'base64');
    if (channel.length !== 32 || channel.toString('base64') !== config.channelKey) throw Error();
  } catch { throw Error('Invalid document enrollment configuration'); }
  const manuscript = config.graphDigest === manuscriptGraphDigest && eligibleManuscript(record);
  const uploading = reserve && record.files?.every(file => Buffer.isBuffer(file.bytes));
  const { digest } = manuscript
    ? await manuscriptSource(record, uploading ? undefined : path.join(dataDir, 'submission-quarantine', record.id))
    : scanManifest(submissionFields(record.metadata), []);
  if (pinned && (pinned.source_digest !== digest || pinned.policy_id !== config.policyId || pinned.graph_digest !== config.graphDigest)) throw Error('Document enrollment changed');
  if (reserve) {
    store.db.prepare('INSERT OR IGNORE INTO document_reservations VALUES(?,?,?,?)').run(record.id,digest,config.policyId,config.graphDigest);
    const saved = store.db.prepare('SELECT * FROM document_reservations WHERE submission_id=?').get(record.id);
    if (saved.source_digest !== digest || saved.policy_id !== config.policyId || saved.graph_digest !== config.graphDigest) throw Error('Document enrollment changed');
    return null;
  }
  if (!eligibleDocument(record, config.graphDigest) || !validApproval(record, decision, true) || decision.disabled || decision.reviewer
    || !Array.isArray(decision.findings) || decision.findings.length || decision.scanDigest !== digest) {
    throw Error('Document enrollment requires an eligible inspected submission');
  }
  return { sourceDigest: digest, policyId: config.policyId, graphDigest: config.graphDigest };
}
