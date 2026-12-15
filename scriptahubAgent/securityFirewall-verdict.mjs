import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { intakeReviewDetail } from './site/assets/intake-review-reason.js';
import { submissionFields, scanSources, configuredScanPolicy } from './securityFirewall-scan.mjs';

const editorialReasons = new Set(['sexually_explicit', 'sexual_exploitation', 'graphic_violence', 'violent_extremism', 'hate_or_harassment',
  'self_harm', 'dangerous_activity', 'privacy_or_abuse', 'harmful_advice', 'classification-uncertain', 'visual-review-required']);
const rejectedFiles = new Set(['malware', 'macros', 'password-protected', 'format-mismatch', 'active-office', 'active-pdf']);
const unusableFiles = new Set(['invalid-pdf', 'invalid-word-document', 'embedded-content', 'inspection-incomplete']);
const version = 'submission-v1';
const invalid = () => ({ state: 'operational_hold', holdReason: 'invalid-result' });

function findingForSource(finding, fields, sources) {
  if (!finding || typeof finding !== 'object') return null;
  const { field, index, state, reason, page, range } = finding;
  const isField = typeof field === 'string' && Object.hasOwn(fields, field) && typeof fields[field] === 'string';
  const attachment = Number.isSafeInteger(index) && index >= 0 ? sources[index] : null;
  if (isField ? index !== undefined : field !== undefined || !attachment) return null;
  const format = attachment && path.extname(attachment.file.name);
  if (page !== undefined && (format !== '.pdf' || !Number.isSafeInteger(page) || page < 1)) return null;
  const editorial = editorialReasons.has(reason);
  if (editorial) {
    if (state !== 'review' || (isField && reason === 'visual-review-required')) return null;
    if (range !== undefined && (!range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end)
      || range.start < 0 || range.end <= range.start || (isField && range.end > fields[field].length))) return null;
  } else {
    if (isField ? reason !== 'control-characters' : !rejectedFiles.has(reason) && !unusableFiles.has(reason)) return null;
    if (state !== (unusableFiles.has(reason) ? 'review' : 'rejected') || range !== undefined || page !== undefined) return null;
    if (['active-pdf', 'invalid-pdf'].includes(reason) && format !== '.pdf') return null;
    if (['active-office', 'invalid-word-document'].includes(reason) && format !== '.docx') return null;
    if (reason === 'embedded-content' && !['.pdf', '.docx'].includes(format)) return null;
  }
  // Keep the scanner's bounded review evidence private. Public receipts and notifications
  // use the separate summary projection, which removes scores, ranges and excerpts.
  const { detail, category, score, excerpt } = finding;
  const uncertain = ['uncertain-text-score','uncertain-image-score'].includes(detail);
  const passage = attachment && editorial && range && typeof excerpt === 'string'
    && excerpt.length <= 800 && excerpt.length === range.end - range.start;
  return { reason, state, ...(isField ? { field } : { index: attachment.index }),
    ...(typeof detail === 'string' && intakeReviewDetail(detail) && { detail }),
    ...(uncertain && editorialReasons.has(category) && { category }),
    ...(editorial && Number.isFinite(score) && score >= 0 && score <= 1 && { score }),
    ...(passage && { excerpt }), ...(page && { page }), ...(range && { range: { start: range.start, end: range.end } }) };
}

// Only a known, internally consistent v1 refusal can authorize removal of a submission.
export function assessSubmission(result, record) {
  if (!result || (result.contractVersion !== undefined && result.contractVersion !== 1)
      || (result.id !== undefined && result.id !== record.id)
      || (result.pendingChecks !== undefined && (!Array.isArray(result.pendingChecks) || result.pendingChecks.length))) return invalid();
  const { state, findings } = result;
  if (state === 'unavailable') return { state: 'operational_hold', holdReason: 'unavailable' };
  if (state === 'pending') return findings === undefined || (Array.isArray(findings) && !findings.length) ? { state } : invalid();
  if (!Array.isArray(findings)) return invalid();
  if (state === 'passed') return findings.length ? invalid() : { state, findings: [] };
  if (!findings.length || !['review', 'rejected'].includes(state)) return invalid();
  const fields = submissionFields(record.metadata);
  const sources = scanSources(record);
  const verified = findings.map(item => findingForSource(item, fields, sources));
  if (verified.some(item => !item) || (state === 'rejected') !== verified.some(item => item.state === 'rejected')) return invalid();
  return { state: verified.every(item => editorialReasons.has(item.reason)) ? 'review' : 'rejected', findings: verified };
}

function decisionDigest(record, decision) {
  return createHash('sha256').update(JSON.stringify([version, record.owner, record.id, record.proof,
    decision.state, decision.generation, decision.scanDigest, decision.findings, decision.disabled,
    decision.reviewer, decision.decidedAt, ...(decision.scanBinding ? [decision.scanBinding] : []),
    ...(decision.reservation ? [decision.reservation] : [])])).digest('hex');
}

export function createReview(record, findings, scanDigest, scanBinding) {
  const decision = { state: 'review', findings, recordProof: record.proof, generation: randomUUID(), scanDigest, ...(scanBinding && {scanBinding}) };
  return { ...decision, reviewId: decisionDigest(record, decision) };
}

function currentBinding(decision) {
  try {
    const policy = configuredScanPolicy();
    if (!policy) return !decision.scanBinding;
    const b = decision.scanBinding;
    return b?.contractVersion === 2 && b.policyId === policy.policyId && b.analysisId === policy.analysisId
      && [b.contextDigest,b.resultDigest].every(value => /^[a-f0-9]{64}$/.test(value || ''));
  } catch { return false; }
}

export function validReview(record, decision) {
  return decision?.state === 'review' && currentBinding(decision) && decision.recordProof === record.proof && typeof decision.generation === 'string'
    && Array.isArray(decision.findings) && decision.findings.length > 0
    && decision.findings.every(item => item?.state === 'review' && editorialReasons.has(item.reason))
    && decision.reviewId === decisionDigest(record, decision);
}

// A pilot restriction is separate from editorial findings. Only a current rejection is actionable.
export function createPilotHold(record, reservation, evidence) {
  const hold = { state: 'pilot_hold', generation: randomUUID(), recordProof: record.proof, findings: [],
    reservation, scanDigest: evidence.scanDigest, ...(evidence.scanBinding && {scanBinding:evidence.scanBinding}) };
  return { ...hold, reviewId: decisionDigest(record, hold) };
}

export function validPilotHold(record, decision, reservation) {
  return Boolean(reservation && decision?.state === 'pilot_hold' && currentBinding(decision)
    && decision.recordProof === record.proof && typeof decision.generation === 'string'
    && JSON.stringify(reservation) === JSON.stringify(decision.reservation)
    && Array.isArray(decision.findings) && decision.findings.length === 0
    && decision.reviewId === decisionDigest(record, decision));
}

export function createApproval(record, evidence) {
  const approval = { ...evidence, state: 'approved', recordProof: record.proof };
  return { ...approval, approvalId: decisionDigest(record, approval) };
}

export function validApproval(record, decision, inspect) {
  return decision?.state === 'approved' && currentBinding(decision) && decision.recordProof === record.proof
    && !(inspect && decision.disabled) && decision.approvalId === decisionDigest(record, decision);
}

// The signed record binds the expected hashes. Verify the files again after a review delay.
export async function attachmentsMatch(directory, record) {
  for (const { name, sha256 } of record.files) {
    if (path.basename(name) !== name) return false;
    const handle = await fs.open(path.join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await handle.stat()).isFile()) return false;
      const digest = createHash('sha256');
      for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
      if (digest.digest('hex') !== sha256) return false;
    } finally { await handle.close(); }
  }
  return true;
}
