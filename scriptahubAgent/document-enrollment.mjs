import { loadDocumentConfig } from './document-wire.mjs';
import path from 'node:path';
import { createHash, createPublicKey } from 'node:crypto';
import { submissionFields } from './securityFirewall-scan.mjs';
import { validApproval } from './securityFirewall-verdict.mjs';

export function eligibleProposal(record) {
  const fields = submissionFields(record.metadata);
  return record.metadata.kind === 'book-proposal' && !record.metadata.targetBookId && !record.metadata.bookId
    && !record.source && Array.isArray(record.files) && !record.files.length && !record.metadata.values?.annotations
    && Object.values(fields).every(value => typeof value === 'string')
    && Buffer.byteLength(JSON.stringify({fields, files: []})) <= 65536;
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
  const fields = submissionFields(record.metadata);
  const manifest = JSON.stringify({fields, files: []});
  const digest = createHash('sha256').update(manifest).digest('hex');
  if (pinned && (pinned.source_digest !== digest || pinned.policy_id !== config.policyId || pinned.graph_digest !== config.graphDigest)) throw Error('Document enrollment changed');
  if (reserve) {
    store.db.prepare('INSERT OR IGNORE INTO document_reservations VALUES(?,?,?,?)').run(record.id,digest,config.policyId,config.graphDigest);
    const saved = store.db.prepare('SELECT * FROM document_reservations WHERE submission_id=?').get(record.id);
    if (saved.source_digest !== digest || saved.policy_id !== config.policyId || saved.graph_digest !== config.graphDigest) throw Error('Document enrollment changed');
    return null;
  }
  if (!eligibleProposal(record) || !validApproval(record, decision, true) || decision.disabled || decision.reviewer
    || !Array.isArray(decision.findings) || decision.findings.length || decision.scanDigest !== digest) {
    throw Error('Document enrollment requires an eligible inspected submission');
  }
  return { sourceDigest: digest, policyId: config.policyId, graphDigest: config.graphDigest };
}
