import { discardPendingIntakeReview, queueIntakeNotifications } from './intake-notifications.mjs';
import { findingMessage } from './site/assets/intake-review-reason.js';
import { suppliedTitle, provisionalTitle } from './book-request-title.mjs';
import fs from 'node:fs/promises';
import { lstatSync, renameSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sealRecord, verifyRecord } from './record-integrity.mjs';
import { configuredScanPolicy, confirmedScanPolicy, inspectSubmission, removeScanInput, retryScan, scanInputMatches, submissionFields } from './inputGuard-scan.mjs';
import { assessSubmission, attachmentsMatch, createApproval, createHold, createReview, holdToken, unscannedHold, validApproval, validReview } from './inputGuard-verdict.mjs';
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
const decisionFile = 'inputGuard.json';
const legacyDecisionFile = 'securityFirewall.json';
const previousDecisionFile = 'watchdog.json';
const controlFile = 'receipt.json';
const scanLock = '.scanning';
const v2Marker = 'scan-v2-required';

const readJson = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const missing = error => error.code !== 'ENOENT' ? Promise.reject(error) : null;

async function readDecision(directory) {
  for (const name of [decisionFile, legacyDecisionFile, previousDecisionFile]) {
    let bytes;
    try { bytes = await fs.readFile(path.join(directory, name), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const result = JSON.parse(bytes);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error('Invalid intake decision');
    return result;
  }
  return null;
}

async function readRecord(directory) {
  return verifyRecord(await readJson(path.join(directory, 'record.json')));
}

function requestBookId(metadata) {
  return ['edit', 'animation', 'translation'].includes(metadata.kind)
    ? metadata.targetBookId || metadata.bookId : undefined;
}

function quarantineControl(record) {
  const bookId = requestBookId(record.metadata);
  return sealRecord({ id: record.id, owner: record.owner, createdAt: record.createdAt,
    metadata: { kind: record.metadata.kind, ...(bookId && { targetBookId: bookId }) } });
}

export async function writeQuarantineControl(directory, record) {
  const view = quarantineControl(record);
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
    await fs.rm(path.join(directory, legacyDecisionFile), { force: true });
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
  if (store?.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(record.id)) throw Object.assign(Error('Submission unavailable'), {status:409});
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
  const review = result?.state === 'review';
  const payload = review ? await readRecord(directory).catch(missing) : null;
  if (payload && result.reviewId && store?.intakeDecision(result.reviewId)) {
    return { submissionId: record.id, createdAt: record.createdAt, state: 'waiting_for_input_guard', findings: [], task: null };
  }
  if (result?.state === 'operational_hold' || (review && (!payload || !validReview(payload, result)))) {
    return { submissionId: record.id, createdAt: record.createdAt, state: 'waiting_for_input_guard',
      holdReason: result.holdReason === 'unavailable' ? 'unavailable' : 'invalid-result',
      ...(reviewer && await holdActions(directory, record, result, store)), findings: [], task: null };
  }
  const verified = reviewer && payload;
  return { submissionId: record.id, createdAt: record.createdAt, state: review ? 'review' : result?.state === 'approved' ? 'waiting_for_input_guard' : result?.state ?? 'waiting_for_input_guard',
    findings: verified ? reviewFindings(findings, payload.metadata, payload.files) : findingSummaries(findings),
    ...(verified && { reviewId: result.reviewId, reviewAttachments: [...new Set(findings.map(finding => finding.index).filter(Number.isSafeInteger))]
      .flatMap(index => payload.files[index] ? [{ index, name: payload.files[index].originalName }] : []) }),
    task: null };
}

// Administrators can decide only a hold that still belongs to the signed submission.
async function holdActions(directory, control, hold, store) {
  if (hold.state !== 'operational_hold') return {};
  const payload = await readRecord(directory).catch(() => null);
  if (!payload || payload.id !== control.id || payload.owner !== control.owner || !unscannedHold(payload, hold)) return {};
  const holdId = holdToken(payload, hold);
  const decided = store?.holdDecision(payload.id, holdId);
  return decided === 'reject' ? {} : { holdId, ...(decided === 'retry' && { retryRequested: true }) };
}

async function purgeSubmissionPayload(directory) {
  // Keep the record until all other payload files are gone, so an interrupted cleanup is retried.
  const keep = new Set([controlFile, decisionFile, legacyDecisionFile, previousDecisionFile, scanLock, 'record.json']);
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
    if (store.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(id)) continue;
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
    if (receipt.holdReason && !own) {
      // A hold has no reliable scan outcome. Expose only its bounded status to other administrators.
      const { holdId, retryRequested } = receipt;
      results.push({ submissionId: id, createdAt: record.createdAt, state: receipt.state, holdReason: receipt.holdReason,
        ...(holdId && { holdId }), ...(retryRequested && { retryRequested }),
        kind: record.metadata.kind, own: false, findings: [], task: null });
      continue;
    }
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

export async function previewQuarantine({ dataDir, store, user, submissionId, index, unit, field, lock = withFileLock, prepare }) {
  if (!user.roles?.includes('admin')) throw Object.assign(Error('Admin access is required'), { status: 403 });
  if (store?.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(submissionId)) return null;
  if (!submissionIdPattern.test(submissionId || '') || (field === null
    && (![index, unit].every(Number.isSafeInteger) || index < 0 || unit < 0))) return null;
  const directory = path.join(quarantineFolder(dataDir), submissionId);
  const preview = await lock(path.join(directory, scanLock), async () => {
    const verdict = await readDecision(directory);
    if (verdict?.state !== 'review') return null;
    const record = await readRecord(directory);
    if (!validReview(record, verdict) || store?.intakeDecision(verdict.reviewId) || !await attachmentsMatch(directory, record)) return null;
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

// SQLite cannot roll back a rename. Reconcile under the submission lock before any
// rescan or decision, including after a crash between promotion and COMMIT.
async function reconcileAdmission({ directory, dataDir, store }, record) {
  if (record.id !== path.basename(directory)) throw Error('Invalid submission identity');
  const destination = path.join(dataDir, 'inbox', record.id);
  const info = await fs.lstat(destination).catch(missing);
  const staging = path.join(directory, '.admission');
  await fs.rm(staging, { recursive: true, force: true });
  const committed = () => store.db.prepare('SELECT * FROM changes WHERE id=?').get(record.id);
  if (!info) {
    if (committed()) throw Error('Committed submission is missing its inbox');
    return null;
  }
  if (!info.isDirectory() || (await readRecord(destination)).proof !== record.proof) throw Error('Submission ID is already in use');
  const names = ['record.json', ...record.files.map(file => file.name)];
  if (!isDeepStrictEqual((await fs.readdir(destination)).sort(), names.sort()) || !await attachmentsMatch(destination, record)) {
    throw Error('Submission inbox changed');
  }
  const previous = store.transaction(() => {
    const current = lstatSync(destination);
    if (current.dev !== info.dev || current.ino !== info.ino) throw Error('Submission inbox changed');
    const change = committed();
    if (!change) {
      // Detach only our own inbox while no other writer can commit the ID.
      renameSync(destination, staging);
      return null;
    }
    const payload = JSON.parse(change.payload);
    if (change.author !== record.owner || change.kind !== record.metadata.kind
      || !isDeepStrictEqual(payload.metadata, record.metadata) || !isDeepStrictEqual(payload.files, record.files)
      || !isDeepStrictEqual(payload.source, record.source)) {
      throw Error('Committed submission does not match the signed record');
    }
    return change;
  });
  if (previous) {
    await removeScanInput(dataDir, record.id);
    await fs.rm(directory, { recursive: true, force: true });
    return store.receipt(previous);
  }
  await fs.rm(staging, { recursive: true, force: true });
  return null;
}

async function admit(context) {
  const { directory, dataDir, record, store, policy, resolveActor, describe } = context;
  const inbox = path.join(dataDir, 'inbox');
  const destination = path.join(inbox, record.id);
  const reject = reason => rejectSubmission(directory, [{ reason }], undefined, store, record);
  const reuse = async receipt => {
    const outcome = await writeDuplicateDecision(directory, record, receipt, true);
    await cleanupDuplicate(directory, dataDir, record.id);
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
  const staging = path.join(directory, '.admission');
  await fs.mkdir(staging, { mode: 0o700 });
  let receipt, promoted = false;
  try {
    for (const name of ['record.json', ...record.files.map(file => file.name)]) {
      if (path.basename(name) !== name) throw Error('Invalid attachment path');
      await fs.link(path.join(directory, name), path.join(staging, name));
    }
    const approval = await readDecision(directory);
    if (!approval || !validApproval(record, approval, context.inspect)
      || (!approval.disabled && !await confirmedScanPolicy(approval.scanBinding, describe))) return false;
    if ((await readRecord(staging)).proof !== record.proof
      || !await attachmentsMatch(staging, record) || !validApproval(record, approval, context.inspect)) return false;
    receipt = store.submit(record, policy, actor, () => {
      if (lstatSync(destination, { throwIfNoEntry: false })) throw Error('Submission ID is already in use');
      renameSync(staging, destination);
      promoted = true;
    });
  } catch (error) {
    if (promoted) {
      const committed = await reconcileAdmission(context, record);
      if (committed) return committed;
    }
    if (![403, 404, 409].includes(error.status)) throw error;
    return reject(error.status === 409 ? 'book-changed' : 'book-unavailable');
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
  if (receipt.submissionId !== record.id) return reuse(receipt);
  await fs.rm(directory, { recursive: true, force: true });
  return receipt;
}

async function cleanupDuplicate(directory, dataDir, id) {
  await removeScanInput(dataDir, id);
  await purgeSubmissionPayload(directory);
}

async function inspectOne(context) {
  const { dataDir, directory, store, inspect, scan } = context;
  if (store.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(path.basename(directory))) return false;
  const verdict = await readDecision(directory);
  const terminal = ['duplicate', 'rejected'].includes(verdict?.state);
  const destination = path.join(dataDir, 'inbox', path.basename(directory));
  let record = null;
  if (!terminal || await fs.lstat(destination).catch(missing)) {
    record = await readRecord(directory).catch(missing);
    if (!record && verdict?.state === 'rejected') {
      // Legacy rejections can retain an inbox copy after quarantine was purged.
      // Only a signed inbox record matching the surviving signed receipt qualifies.
      record = await readRecord(destination);
      const control = await readQuarantineControl(directory);
      if (quarantineControl(record).proof !== control.proof) throw Error('Submission receipt mismatch');
    }
    if (!record) throw Error('Missing signed submission');
  }
  if (record) {
    const committed = await reconcileAdmission(context, record);
    if (committed) return committed;
  }
  if (verdict?.state === 'duplicate') return cleanupDuplicate(directory, dataDir, path.basename(directory));
  if (verdict?.notificationPending && verdict.state === 'rejected') {
    const { notificationPending, ...decision } = verdict;
    const control = await readQuarantineControl(directory);
    store.transaction(() => queueIntakeNotifications(store.db, control, decision));
    await writeDecision(directory, decision);
  }
  if (verdict?.state === 'rejected') {
    await removeScanInput(dataDir, path.basename(directory));
    await purgeSubmissionPayload(directory);
    if (verdict.notificationPending) return 'rejected';
    return;
  }
  // Finish a recorded rejection before any scan could release the request.
  if (unscannedHold(record, verdict) && store.holdDecision(record.id, holdToken(record, verdict)) === 'reject') return rejectHold(context, record);
  const marker = path.join(directory, v2Marker);
  let requiresV2 = await fs.stat(marker).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error));
  const pinPresent = process.env.INPUT_GUARD_ANALYSIS_ID !== undefined || process.env.SECURITY_FIREWALL_ANALYSIS_ID !== undefined;
  if (!requiresV2 && (pinPresent || verdict?.scanBinding)) {
    await fs.writeFile(marker, '2', {mode:0o600, flag:'wx'});
    requiresV2 = true;
  }
  if (requiresV2 && (!pinPresent || !inspect)) {
    if (!unscannedHold(record, verdict)) await writeDecision(directory, createHold(record, 'unavailable'));
    return false;
  }
  if (validReview(record, verdict)) {
    await removeScanInput(dataDir, record.id);
    // The audit row commits the decision before any file is moved or purged.
    const saved = store.intakeDecision(verdict.reviewId);
    if (!saved) {
      if (verdict.notificationPending) {
        const { notificationPending, ...decision } = verdict;
        store.transaction(() => queueIntakeNotifications(store.db, record, decision));
        await writeDecision(directory, decision);
      }
      return 'review';
    }
    if (!await attachmentsMatch(directory, record) || !await confirmedScanPolicy(verdict.scanBinding, context.describe)) return false;
    return applyReview(context, record, verdict, saved);
  }
  // Neither disabling inspection nor an older review form can release a held item.
  const approved = validApproval(record, verdict, inspect);
  if (verdict && !approved && !inspect) return false;
  const duplicate = store.matchingContribution(record);
  if (duplicate) {
    await writeDuplicateDecision(directory, record, duplicate, true);
    return cleanupDuplicate(directory, dataDir, record.id);
  }
  const unsupported = record.files.findIndex(file => path.extname(file.name).toLowerCase() === '.doc');
  if (!verdict && unsupported >= 0) {
    return rejectSubmission(directory, [{ reason: 'unsupported-doc-format', index: unsupported }], record.files, store, record);
  }
  let result;
  if (inspect && !approved) {
    try { result = await scan(directory, record); }
    catch { result = { state: 'unavailable' }; }
  }
  if (requiresV2 && inspect && !approved && result?.state !== 'unavailable' && !result?.scanBinding) result = {state:'unavailable'};
  const assessment = inspect && !approved ? assessSubmission(result, record) : { state: 'passed', findings: [] };
  const { state, findings } = assessment;
  if (state === 'pending') return false;
  if (state === 'operational_hold' || !await attachmentsMatch(directory, record)) {
    const holdReason = assessment.holdReason ?? 'invalid-result';
    // A check that fails again after a retry is a new hold and needs a new decision.
    const retried = unscannedHold(record, verdict) && store.holdDecision(record.id, holdToken(record, verdict)) === 'retry';
    if (verdict?.holdReason !== holdReason || verdict.recordProof !== record.proof || retried) {
      await writeDecision(directory, createHold(record, holdReason));
    }
    return false;
  }
  if (state === 'rejected') {
    await rejectSubmission(directory, findings, record.files, store, record);
    await removeScanInput(dataDir, record.id);
    return 'rejected';
  }
  if (state === 'review') {
    await saveIntakeDecision(directory, store, record, createReview(record, findings, result.digest, result.scanBinding));
    await removeScanInput(dataDir, record.id);
    return 'review';
  }
  const approval = approved ? verdict : createApproval(record, { findings: [],
    ...(result ? { scanDigest: result.digest, ...(result.scanBinding && {scanBinding:result.scanBinding}) } : { disabled: true }) });
  if (!approved) await writeDecision(directory, approval);
  discardPendingIntakeReview(store.db, record.id);
  await removeScanInput(dataDir, record.id);
  return admit({ ...context, record });
}

async function applyReview(context, record, verdict, { decision, reviewer, decidedAt }) {
  const { directory, store } = context;
  if (decision === 'approve') {
    await writeDecision(directory, createApproval(record, { ...verdict, findings: findingSummaries(verdict.findings), reviewer, decidedAt }));
    discardPendingIntakeReview(store.db, record.id);
    const receipt = await admit({ ...context, record });
    if (receipt === false) return false;
    if (receipt && receipt !== 'rejected') return receipt;
  } else {
    await rejectSubmission(directory, [...verdict.findings, { reason: 'declined-by-reviewer' }], record.files, store, record);
  }
  return quarantinedReceipt(directory, record, { store });
}

export async function decideQuarantine({ dataDir, store, policy, user, submissionId, decision, reviewId, describe, lock = withFileLock, resolveActor = resolveSubmissionActor }) {
  if (!user.roles?.includes('admin')) throw Object.assign(Error('Admin access is required'), { status: 403 });
  if (!submissionIdPattern.test(submissionId || '') || !['approve', 'reject'].includes(decision)) throw Error('Invalid review decision');
  if (store.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(submissionId)) throw Object.assign(Error('Submission unavailable'), {status:409});
  const directory = path.join(quarantineFolder(dataDir), submissionId);
  const reviewed = await lock(path.join(directory, scanLock), async () => {
    const record = await readQuarantineControl(directory);
    const verdict = await readDecision(directory);
    if (verdict?.state !== 'review') throw Object.assign(Error('This request is not waiting for review.'), { status: 409 });
    const payload = await readRecord(directory);
    if (!validReview(payload, verdict) || reviewId !== verdict.reviewId || record.id !== submissionId
      || record.id !== payload.id || record.owner !== payload.owner || !await attachmentsMatch(directory, payload)
      || !await confirmedScanPolicy(verdict.scanBinding, describe)) {
      throw Object.assign(Error('Review changed. Refresh the request before deciding.'), { status: 409 });
    }
    if (await reconcileAdmission({ directory, dataDir, store }, payload)) return false;
    const saved = store.recordIntakeDecision(submissionId, reviewId, user.id, decision);
    return applyReview({ directory, dataDir, store, policy, resolveActor, describe }, payload, verdict, saved);
  }).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (reviewed === false) throw Object.assign(Error('Verification changed. The request is retained for reassessment.'), { status: 409 });
  if (!reviewed) throw Object.assign(Error('This request is unavailable for review.'), { status: 409 });
  return reviewed;
}

async function rejectHold({ directory, dataDir, store }, record) {
  await rejectSubmission(directory, [{ reason: 'declined-by-reviewer' }], record.files, store, record);
  await removeScanInput(dataDir, record.id);
  return 'rejected';
}

async function restartScan({ directory, store, call }, record, holdId, user) {
  const conflict = message => Object.assign(Error(message), { status: 409 });
  if (!await attachmentsMatch(directory, record)) throw conflict('The submission changed. It cannot be checked again.');
  if (!await scanInputMatches(directory, record)) {
    throw conflict('The scan input is missing or changed. Wait for the next processing run, then refresh.');
  }
  const failed = message => Object.assign(Error(message), { status: 503 });
  // A request that entered version 2 must not be restarted as version 1.
  const pinned = await fs.stat(path.join(directory, v2Marker)).catch(missing);
  let policy = null;
  try { policy = configuredScanPolicy(); } catch { /* Conflicting pins also count as missing. */ }
  if (pinned && !policy) throw failed('The scanner version required for this request is not configured.');
  const attempt = store.recordHoldDecision(record.id, holdId, user.id, 'retry');
  let accepted;
  try { accepted = await retryScan(directory, record, call); }
  catch { throw failed('Input Guard could not restart this check. Try again later or reject the request.'); }
  if (!accepted) throw conflict('Input Guard is still checking this request or already has a result. The next processing run will collect it.');
  store.acceptHoldRetry(attempt);
}

// An unscanned submission can be checked again or rejected, never approved.
export async function decideHold({ dataDir, store, user, submissionId, decision, holdId, call, lock = withFileLock }) {
  if (!user.roles?.includes('admin')) throw Object.assign(Error('Admin access is required'), { status: 403 });
  if (!submissionIdPattern.test(submissionId || '') || !['retry', 'reject'].includes(decision)) throw Error('Invalid hold decision');
  if (store.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(submissionId)) throw Object.assign(Error('Submission unavailable'), {status:409});
  const directory = path.join(quarantineFolder(dataDir), submissionId);
  const context = { directory, dataDir, store, call };
  const decided = await lock(path.join(directory, scanLock), async () => {
    const control = await readQuarantineControl(directory);
    const hold = await readDecision(directory);
    const previous = typeof holdId === 'string' ? store.holdDecision(submissionId, holdId) : undefined;
    const current = () => quarantinedReceipt(directory, control, { store });
    // Repeating the decision that rejected this request changes nothing.
    if (hold?.state === 'rejected' && decision === 'reject' && previous === 'reject' && control.id === submissionId) return current();
    if (hold?.state !== 'operational_hold') throw Object.assign(Error('This request is not on hold.'), { status: 409 });
    const payload = await readRecord(directory);
    if (!unscannedHold(payload, hold) || holdId !== holdToken(payload, hold) || control.id !== submissionId
      || control.id !== payload.id || control.owner !== payload.owner) {
      throw Object.assign(Error('This hold changed. Refresh the request before deciding.'), { status: 409 });
    }
    if (await reconcileAdmission(context, payload)) return false;
    if (decision === 'reject') {
      // Attachments may differ from the record here: a check would leave the hold impossible to clear, and nothing is admitted.
      // The audit row commits the rejection before any file is moved or purged.
      if (previous !== 'reject') store.recordHoldDecision(submissionId, holdId, user.id, 'reject');
      await rejectHold(context, payload);
    } else if (previous === 'reject') {
      throw Object.assign(Error('This request has already been rejected.'), { status: 409 });
    } else if (previous !== 'retry') await restartScan(context, payload, holdId, user);
    return current();
  }).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  if (decided === false) throw Object.assign(Error('This request has already been admitted.'), { status: 409 });
  if (!decided) throw Object.assign(Error('This request is unavailable right now. Refresh and try again.'), { status: 409 });
  return decided;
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
  const pending = new Set();
  for (const name of ['input-guard-input', 'security-firewall-input']) {
    const root = path.join(dataDir, name);
    const ids = await fs.readdir(root).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
    for (const id of ids.filter(id => submissionIdPattern.test(id))) {
      const input = await fs.stat(path.join(root,id,'input.json')).catch(missing);
      if (input?.isFile() && input.mtimeMs <= cutoff) pending.add(id);
    }
  }
  return [...pending].sort();
}

export async function processQuarantine({ dataDir, store, policy, queue, inspect, after, submissionIds, scan = inspectSubmission, describe, lock = withFileLock, resolveActor = resolveSubmissionActor }) {
  if (!['add-books', 'edit-book'].includes(queue) || typeof inspect !== 'boolean'
      || (after != null && !submissionIdPattern.test(after))) throw Error('Invalid intake queue');
  const root = quarantineFolder(dataDir);
  const items = submissionIds ?? await fs.readdir(root).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  let deferred = 0;
  let awaitingReview = 0;
  const reviewItems = [];
  for (const id of items.filter(item => submissionIdPattern.test(item)).sort()) {
    if (after && id <= after) continue;
    if (store.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(id)) { deferred++; if (after !== undefined) return {state:'passed',deferred,awaitingReview,reviewItems,cursor:id}; continue; }
    const directory = path.join(root, id);
    try {
      const record = await readQuarantineControl(directory).catch(missing);
      if (!record || queueFor(record.metadata.kind) !== queue) continue;
      const verdict = await readDecision(directory);
      if (verdict?.state === 'duplicate' && !await fs.stat(path.join(directory, 'record.json')).catch(missing)) continue;
      if (!verdict?.notificationPending && verdict?.state === 'rejected' && !await fs.lstat(path.join(directory, 'record.json')).catch(missing)
        && !await fs.lstat(path.join(dataDir, 'inbox', id)).catch(missing)
        && !await fs.lstat(path.join(directory, '.admission')).catch(missing)) {
        await removeScanInput(dataDir, id);
        continue;
      }
      const outcome = await lock(path.join(directory, scanLock), async () => {
        if (submissionIds && !await fs.stat(path.join(dataDir,'input-guard-input',id,'input.json')).catch(missing)
          && !await fs.stat(path.join(dataDir,'security-firewall-input',id,'input.json')).catch(missing)) return;
        return inspectOne({ directory, dataDir, store, policy, inspect, scan, describe, resolveActor });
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
