import { discardPendingIntakeReview, queueIntakeNotifications } from './intake-notifications.mjs';
import { findingMessage } from './site/assets/intake-review-reason.js';
import { suppliedTitle, provisionalTitle } from './book-request-title.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sealRecord, verifyRecord } from './record-integrity.mjs';
import { inspectSubmission, removeScanInput, submissionFields } from './securityFirewall-scan.mjs';
import { withFileLock } from './file-lock.mjs';
import { submissionCreditCost } from './points-policy.mjs';
import { resolveSubmissionActor } from './identity.mjs';
import { findingSummaries, reviewFindings } from './submission-review-context.mjs';
import { attachmentPreview } from './submission-review-preview.mjs';
import { isPendingBookRequest } from './site/assets/submission-policy.js';
import { contributionKey } from './approval-cycles.mjs';

export const submissionIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const quarantineFolder = dataDir => path.join(dataDir, 'submission-quarantine');
const queueFor = kind => ['edit','animation'].includes(kind) ? 'edit-book' : 'add-books';
const decisionFile = 'securityFirewall.json';
const previousDecisionFile = 'watchdog.json';
const controlFile = 'receipt.json';
const scanLock = '.scanning';
const editorialReasons = new Set(['sexually_explicit', 'sexual_exploitation', 'graphic_violence', 'violent_extremism', 'hate_or_harassment',
  'self_harm', 'dangerous_activity', 'privacy_or_abuse', 'harmful_advice', 'classification-uncertain', 'visual-review-required']);
const reviewable = findings => findings.length > 0 && findings.every(finding => editorialReasons.has(finding.reason));

const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const missing = error => error.code !== 'ENOENT' ? Promise.reject(error) : null;

async function readDecision(directory) {
  const result = await readJson(path.join(directory, decisionFile)).catch(missing);
  return result ?? readJson(path.join(directory, previousDecisionFile)).catch(missing);
}

async function readRecord(directory) {
  return verifyRecord(await readJson(path.join(directory, 'record.json')));
}

function requestBookId(metadata) {
  return ['edit', 'animation', 'translation'].includes(metadata.kind)
    ? metadata.targetBookId || metadata.bookId : undefined;
}

export async function writeQuarantineControl(directory, record) {
  const bookId = requestBookId(record.metadata);
  const view = sealRecord({ id: record.id, owner: record.owner, createdAt: record.createdAt,
    metadata: { kind: record.metadata.kind, ...(bookId && { targetBookId: bookId }) } });
  await fs.writeFile(path.join(directory, controlFile), JSON.stringify(view), { mode: 0o600, flag: 'wx' });
}

export async function readQuarantineControl(directory) {
  return verifyRecord(await readJson(path.join(directory, controlFile)));
}

async function writeDecision(directory, result) {
  const temp = path.join(directory, randomUUID() + '.tmp');
  try {
    await fs.writeFile(temp, JSON.stringify(result), { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, path.join(directory, decisionFile));
    await fs.rm(path.join(directory, previousDecisionFile), { force: true });
  } finally { await fs.rm(temp, { force: true }); }
}

export function duplicateRequestKey(record) {
  const files = record.metadata.kind === 'fork' ? [] : record.files;
  return contributionKey({ owner: record.owner, metadata: record.metadata, files });
}

export async function writeDuplicateDecision(directory, record, receipt, notify = false) {
  await writeDecision(directory, { state: 'duplicate', duplicateOf: receipt.submissionId, requestKey: duplicateRequestKey(record), notify });
  return { ...receipt, duplicateOf: receipt.submissionId };
}

export async function quarantinedReceipt(directory, record, { reviewer = false, store, requestKey } = {}) {
  const result = await readDecision(directory);
  if (result?.state === 'duplicate') {
    if (requestKey !== undefined && requestKey !== result.requestKey) {
      throw Object.assign(Error('Submission ID already used'), { status: 409 });
    }
    const original = store.db.prepare('SELECT * FROM changes WHERE id=? AND author=?').get(result.duplicateOf, record.owner);
    if (!original) throw Object.assign(Error('The original request is unavailable.'), { status: 404 });
    return { ...store.receipt(original), duplicateOf: original.id };
  }
  const findings = result?.findings ?? [];
  const payload = reviewer && result?.state === 'review' ? await readRecord(directory).catch(missing) : null;
  const verified = payload && payload.proof === result.recordProof;
  return { submissionId: record.id, createdAt: record.createdAt, state: result?.state === 'approved' ? 'waiting_for_security_firewall' : result?.state ?? 'waiting_for_security_firewall',
    findings: verified ? reviewFindings(findings, payload.metadata, payload.files) : findingSummaries(findings),
    ...(verified && { reviewAttachments: [...new Set(findings.map(finding => finding.index).filter(Number.isSafeInteger))]
      .flatMap(index => payload.files[index] ? [{ index, name: payload.files[index].originalName }] : []) }),
    task: null };
}

async function purgeSubmissionPayload(directory) {
  // Keep the record until all other payload files are gone, so an interrupted cleanup is retried.
  const keep = new Set([controlFile, decisionFile, scanLock, 'record.json']);
  for (const name of await fs.readdir(directory)) {
    if (!keep.has(name)) await fs.rm(path.join(directory, name), { recursive: true, force: true });
  }
  await fs.rm(path.join(directory, 'record.json'), { force: true });
}

async function saveIntakeDecision(directory, store, record, decision) {
  // A crash between the filesystem write and the SQLite insert is recoverable on the next scan.
  await writeDecision(directory, { ...decision, notificationPending: true });
  store.transaction(() => queueIntakeNotifications(store.db, record, decision));
  await writeDecision(directory, decision);
}

async function rejectSubmission(directory, findings, files, store, record) {
  const decision = { state: 'rejected', findings: findingSummaries(findings, files) };
  await saveIntakeDecision(directory, store, record, decision);
  await purgeSubmissionPayload(directory);
  return 'rejected';
}

export async function quarantineOverview(dataDir, user, store) {
  const root = quarantineFolder(dataDir);
  const items = await fs.readdir(root).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  const results = [];
  for (const id of items.filter(item => submissionIdPattern.test(item))) {
    const directory = path.join(root, id);
    const record = await readQuarantineControl(directory).catch(missing);
    if (!record) continue;
    const reviewer = user.roles?.includes('admin');
    if (!reviewer && record.owner !== user.id) continue;
    const decision = await readDecision(directory);
    if (decision?.state === 'duplicate') {
      if (decision.notify && record.owner === user.id) {
        const receipt = await quarantinedReceipt(directory, record, { store });
        results.push({ ...receipt, duplicateNoticeId: id, own: true });
      }
      continue;
    }
    const receipt = await quarantinedReceipt(directory, record, { reviewer, store });
    const own = record.owner === user.id;
    const bookId = requestBookId(record.metadata);
    const item = { ...receipt, kind: record.metadata.kind, own, ...(bookId && { bookId }) };
    if (isPendingBookRequest(item)) {
      // Only expose display fields from the verified record. Never send the raw form or files.
      const payload = await readRecord(directory).catch(missing);
      if (!payload || payload.id !== record.id || payload.owner !== record.owner ||
          payload.metadata.kind !== item.kind || (decision?.state === 'review' && decision.recordProof !== payload.proof)) continue;
      const { values } = payload.metadata;
      item.title = suppliedTitle(values) || provisionalTitle(payload);
      if (item.kind === 'manuscript') item.documentCount = payload.files.filter(file => file.role !== 'cover').length;
      if (item.kind === 'book-proposal' && values.bookLanguage) item.bookLanguage = values.bookLanguage;
    } else if (!own && receipt.state !== 'review' && !(reviewer && receipt.state === 'rejected')) continue;
    results.push(item);
  }
  return results;
}

export async function previewQuarantine({ dataDir, user, submissionId, index, unit, field, lock = withFileLock, prepare }) {
  if (!user.roles?.includes('admin')) throw Object.assign(Error('Admin access is required'), { status: 403 });
  if (!submissionIdPattern.test(submissionId || '') || (field === null
    && (![index, unit].every(Number.isSafeInteger) || index < 0 || unit < 0))) return null;
  const directory = path.join(quarantineFolder(dataDir), submissionId);
  const preview = await lock(path.join(directory, scanLock), async () => {
    const verdict = await readDecision(directory);
    if (verdict?.state !== 'review' || !reviewable(verdict.findings)) return;
    const record = await readRecord(directory);
    if (verdict.recordProof !== record.proof) throw Error('Submission changed after verification');
    if (field !== null) {
      if (!verdict.findings.some(finding => finding.field === field)) return;
      const fields = submissionFields(record.metadata);
      return Object.hasOwn(fields, field) ? { text: fields[field] } : undefined;
    }
    if (!verdict.findings.some(finding => finding.index === index)) return;
    return attachmentPreview({ dataDir, directory, record, index, unit, prepare });
  }).catch(missing);
  return preview;
}

async function admit({ directory, dataDir, record, store, policy, resolveActor }) {
  const inbox = path.join(dataDir, 'inbox');
  const destination = path.join(inbox, record.id);
  const previous = store.db.prepare('SELECT * FROM changes WHERE id=? AND author=?').get(record.id, record.owner);
  if (previous) {
    await fs.rm(directory, { recursive: true, force: true });
    return store.receipt(previous);
  }
  const reject = async reason => {
    const staged = await readRecord(destination).catch(missing);
    if (staged?.proof === record.proof) await fs.rm(destination, { recursive: true, force: true });
    return rejectSubmission(directory, [{ reason }], undefined, store, record);
  };
  const reuse = async receipt => {
    const outcome = await writeDuplicateDecision(directory, record, receipt, true);
    await cleanupDuplicate(directory, dataDir, record.id, duplicateRequestKey(record));
    return outcome;
  };
  const duplicate = store.matchingContribution(record);
  if (duplicate) return reuse(duplicate);
  const actor = await resolveActor(record.owner);
  if (!actor) return reject('account-unavailable');
  const cost = submissionCreditCost(record.metadata.kind, policy);
  if (cost !== undefined && (record.metadata.confirmedCost ?? 0) !== cost) {
    return reject('cost-changed');
  }
  try { store.validateSubmission(actor, record.metadata); }
  catch (error) {
    if (![403, 404, 409].includes(error.status)) throw error;
    return reject(error.status === 409 ? 'book-changed' : 'book-unavailable');
  }
  await fs.mkdir(inbox, { recursive: true, mode: 0o700 });
  const existing = await readRecord(destination).catch(missing);
  if (existing && existing.proof !== record.proof) throw Error('Submission ID is already in use');
  if (!existing) {
    const staging = await fs.mkdtemp(path.join(inbox, '.approved-'));
    try {
      for (const name of ['record.json', ...record.files.map(file => file.name)]) {
        if (path.basename(name) !== name) throw Error('Invalid attachment path');
        await fs.link(path.join(directory, name), path.join(staging, name));
      }
      await fs.rename(staging, destination);
    } finally { await fs.rm(staging, { recursive: true, force: true }); }
  }
  let receipt;
  try { receipt = store.submit(record, policy, actor); }
  catch (error) {
    if (![403, 404, 409].includes(error.status)) throw error;
    return reject(error.status === 409 ? 'book-changed' : 'book-unavailable');
  }
  if (receipt.submissionId !== record.id) return reuse(receipt);
  await fs.rm(directory, { recursive: true, force: true });
  return receipt;
}

async function cleanupDuplicate(directory, dataDir, id, requestKey) {
  const inbox = path.join(dataDir, 'inbox', id);
  const staged = await readRecord(inbox).catch(missing);
  if (staged?.id === id && duplicateRequestKey(staged) === requestKey) {
    await fs.rm(inbox, { recursive: true, force: true });
  }
  await removeScanInput(dataDir, id);
  await purgeSubmissionPayload(directory);
}

async function inspectOne(context) {
  const { dataDir, directory, store, inspect, scan } = context;
  const verdict = await readDecision(directory);
  if (verdict?.state === 'duplicate') return cleanupDuplicate(directory, dataDir, path.basename(directory), verdict.requestKey);
  if (verdict?.notificationPending) {
    const { notificationPending, ...decision } = verdict;
    const control = await readQuarantineControl(directory);
    store.transaction(() => queueIntakeNotifications(store.db, control, decision));
    await writeDecision(directory, decision);
  }
  if (verdict) await removeScanInput(dataDir, path.basename(directory));
  if (verdict?.state === 'rejected') {
    await purgeSubmissionPayload(directory);
    if (verdict.notificationPending) return 'rejected';
    return;
  }
  if (verdict?.state === 'review') return 'review';
  const record = await readRecord(directory);
  const duplicate = store.matchingContribution(record);
  if (duplicate) {
    await writeDuplicateDecision(directory, record, duplicate, true);
    return cleanupDuplicate(directory, dataDir, record.id, duplicateRequestKey(record));
  }
  const unsupported = record.files.findIndex(file => path.extname(file.name).toLowerCase() === '.doc');
  if (!verdict && unsupported >= 0) {
    return rejectSubmission(directory, [{ reason: 'unsupported-doc-format', index: unsupported }], record.files, store, record);
  }
  if (verdict?.state === 'approved') {
    discardPendingIntakeReview(store.db, record.id);
    if (verdict.recordProof !== record.proof) throw Error('Submission changed after verification');
    return admit({ ...context, record });
  }
  if (verdict) return;
  const result = inspect ? await scan(directory, record) : null;
  if (result?.state === 'pending') return false;
  const findings = result ? [...result.findings, ...(result.pendingChecks ?? [])] : [];
  if (result?.state === 'rejected' || findings.length && !reviewable(findings)) {
    await rejectSubmission(directory, findings, record.files, store, record);
    await removeScanInput(dataDir, record.id);
    return 'rejected';
  }
  if (result?.state === 'review' || findings.length) {
    if (!findings.length) throw Error('Review has no findings');
    await saveIntakeDecision(directory, store, record, { state: 'review', findings, recordProof: record.proof });
    await removeScanInput(dataDir, record.id);
    return 'review';
  }
  await writeDecision(directory, { state: 'approved', findings: [], recordProof: record.proof,
    ...(result ? { scanDigest: result.digest } : { disabled: true }) });
  await removeScanInput(dataDir, record.id);
  return admit({ ...context, record });
}

export async function decideQuarantine({ dataDir, store, policy, user, submissionId, decision, lock = withFileLock, resolveActor = resolveSubmissionActor }) {
  if (!user.roles?.includes('admin')) throw Object.assign(Error('Admin access is required'), { status: 403 });
  if (!submissionIdPattern.test(submissionId || '') || !['approve', 'reject'].includes(decision)) throw Error('Invalid review decision');
  const directory = path.join(quarantineFolder(dataDir), submissionId);
  const reviewed = await lock(path.join(directory, scanLock), async () => {
    const record = await readQuarantineControl(directory);
    const verdict = await readDecision(directory);
    if (verdict?.state !== 'review') throw Object.assign(Error('This request is not waiting for review.'), { status: 409 });
    if (decision === 'approve') {
      if (!reviewable(verdict.findings)) throw Object.assign(Error('Resubmit a document that can be fully inspected.'), { status: 409 });
      const payload = await readRecord(directory);
      if (verdict.recordProof && verdict.recordProof !== payload.proof) throw Error('Submission changed after verification');
      await writeDecision(directory, { ...verdict, findings: findingSummaries(verdict.findings), state: 'approved', recordProof: payload.proof, reviewer: user.id });
      discardPendingIntakeReview(store.db, record.id);
      const receipt = await admit({ directory, dataDir, record: payload, store, policy, resolveActor });
      return receipt === 'rejected' || !receipt ? quarantinedReceipt(directory, record, { store }) : receipt;
    }
    const payload = await readRecord(directory).catch(missing);
    await rejectSubmission(directory, [...verdict.findings, { reason: 'declined-by-reviewer' }],
      payload && payload.proof === verdict.recordProof ? payload.files : undefined, store, record);
    return quarantinedReceipt(directory, record, { store });
  }).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (!reviewed) throw Object.assign(Error('This request is unavailable for review.'), { status: 409 });
  return reviewed;
}

async function reviewItem(directory, control, decision) {
  if (!['review', 'rejected'].includes(decision?.state)) return null;
  if (decision.state === 'review') {
    const payload = await readRecord(directory).catch(missing);
    if (!payload || payload.proof !== decision.recordProof || payload.id !== control.id || payload.owner !== control.owner) return null;
  }
  const findings = findingSummaries(decision.findings).map((finding, findingsIndex) => {
    const { field, index, page } = finding;
    const score = decision.findings[findingsIndex].score;
    const label = Number.isFinite(score) && score >= 0 && score <= 1 ? ' · MiniLM score ' + score.toFixed(3) : '';
    return { field, index, page, message: findingMessage(finding) + label };
  });
  return { submissionId: control.id, createdAt: control.createdAt, kind: control.metadata.kind, state: decision.state, findings };
}

export async function pendingBookScanIds(dataDir, cutoff) {
  const root = path.join(dataDir, 'security-firewall-input');
  const ids = await fs.readdir(root).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  const pending = [];
  for (const id of ids.filter(id => submissionIdPattern.test(id)).sort()) {
    const input = await fs.stat(path.join(root,id,'input.json')).catch(missing);
    if (input?.isFile() && input.mtimeMs <= cutoff) pending.push(id);
  }
  return pending;
}

export async function processQuarantine({ dataDir, store, policy, queue, inspect, after, submissionIds, scan = inspectSubmission, lock = withFileLock, resolveActor = resolveSubmissionActor }) {
  if (!['add-books', 'edit-book'].includes(queue) || typeof inspect !== 'boolean'
      || (after != null && !submissionIdPattern.test(after))) throw Error('Invalid intake queue');
  const root = quarantineFolder(dataDir);
  const items = submissionIds ?? await fs.readdir(root).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  let deferred = 0;
  let awaitingReview = 0;
  const reviewItems = [];
  for (const id of items.filter(item => submissionIdPattern.test(item)).sort()) {
    if (after && id <= after) continue;
    const directory = path.join(root, id);
    try {
      const record = await readQuarantineControl(directory).catch(missing);
      if (!record || queueFor(record.metadata.kind) !== queue) continue;
      const verdict = await readDecision(directory);
      if (verdict?.state === 'duplicate' && !await fs.stat(path.join(directory, 'record.json')).catch(missing)) continue;
      if (!verdict?.notificationPending && (verdict?.state === 'review' || verdict?.state === 'rejected' && !await fs.stat(path.join(directory, 'record.json')).catch(missing))) {
        await removeScanInput(dataDir, id);
        if (verdict.state === 'review') {
          awaitingReview++;
          const item = await reviewItem(directory, record, verdict);
          if (item) reviewItems.push(item);
          if (after !== undefined) return { state: 'passed', deferred, awaitingReview, reviewItems, cursor: id };
        }
        continue;
      }
      const outcome = await lock(path.join(directory, scanLock), async () => {
        if (submissionIds && !await fs.stat(path.join(dataDir,'security-firewall-input',id,'input.json')).catch(missing)) return;
        return inspectOne({ directory, dataDir, store, policy, inspect, scan, resolveActor });
      });
      if (outcome === 'review' || outcome === 'rejected') {
        if (outcome === 'review') awaitingReview++;
        const item = await reviewItem(directory, record, await readDecision(directory));
        if (item) reviewItems.push(item);
      }
      else if (outcome === null || outcome === false) deferred++;
    } catch (error) {
      const withdrawn = error.code === 'ENOENT'
        && !await fs.stat(path.join(directory, controlFile)).then(() => true, statError => statError.code !== 'ENOENT');
      if (!withdrawn) deferred++;
    }
    if (after !== undefined) return { state: 'passed', deferred, awaitingReview, reviewItems, cursor: id };
  }
  return { state: 'passed', deferred, awaitingReview, reviewItems };
}
