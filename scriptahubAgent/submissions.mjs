import { enrollmentForAdmission } from './document-enrollment.mjs';
import { submissionCreditCost } from './points-policy.mjs';
import { LANGUAGES } from './content-book-schema.mjs';
import { annotations } from './annotations.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { verifyRouterUser } from './identity.mjs';
import { sealRecord, verifyRecord } from './record-integrity.mjs';
import { contributionAgreementVersion, hasRevisionInstructions, submissionBodyLimit, validateDocuments, validateCoverImage } from './site/assets/submission-policy.js';

import { duplicateRequestKey, quarantineFolder, quarantinedReceipt, readQuarantineControl, writeDuplicateDecision,
  writeQuarantineControl } from './submission-quarantine.mjs';
import { fileFormat, inspectFormText } from './site/assets/securityFirewall.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = new Set(['manuscript', 'book-proposal', 'fork', 'edit', 'animation', 'translation', 'librarian-feedback']);

export { verifyRouterUser };

export async function readBody(req, maxBytes = submissionBodyLimit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Upload too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function validateMeta(meta) {
  if (!meta || !ID.test(meta.submissionId || '') || !KINDS.has(meta.kind)) throw new Error('Invalid submission');
  if (meta.agreementVersion !== contributionAgreementVersion || meta.agreementAccepted !== true) throw new Error('Contribution agreement is required');
  if (!meta.values || typeof meta.values !== 'object' || Array.isArray(meta.values)) throw new Error('Invalid form data');
  for (const [key, value] of Object.entries(meta.values)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,50}$/.test(key) || typeof value !== 'string' || value.length > 16000) throw new Error('Invalid form field');
    if (key === 'name' || key === 'email') throw new Error('Contact details come from the signed-in account');
  }
  inspectFormText(meta.values);
  for (const item of annotations(meta) || []) inspectFormText(item);
  if (meta.bookId !== undefined && !/^bk-[a-z0-9]+$/.test(meta.bookId)) throw new Error('Invalid book ID');
  if (meta.targetBookId !== undefined && !/^bk-[a-z0-9]+$/.test(meta.targetBookId)) throw new Error('Invalid target book ID');
  if (meta.language !== undefined && !Object.hasOwn(LANGUAGES, meta.language)) throw new Error('Invalid language');
  if (meta.kind === 'book-proposal' && meta.values.bookLanguage !== undefined && !Object.hasOwn(LANGUAGES, meta.values.bookLanguage)) {
    throw new Error('Choose a supported book language.');
  }
}

export async function saveSubmission({ body, contentType, user, dataDir, store, policy, forkSource, quarantine = false }) {
  if (!user?.id || !user.email) throw Object.assign(new Error('Sign in to submit'), { status: 401 });
  const request = new Request('http://localhost/upload', { method: 'POST', body, headers: { 'content-type': contentType || '' } });
  const form = await request.formData();
  const meta = JSON.parse(String(form.get('metadata') || 'null'));
  validateMeta(meta);
  store.validateSubmission(user, meta);
  const uploads = form.getAll('documents');
  validateDocuments(uploads);
  if (meta.kind === 'edit' && meta.values.coverMode !== undefined && !['generate','upload'].includes(meta.values.coverMode)) {
    throw new Error('Choose a supported cover option for the edition.');
  }
  if (meta.kind === 'edit' && !annotations(meta) && !hasRevisionInstructions(meta.values)) {
    throw new Error('Describe the proposed changes before submitting.');
  }
  const covers = form.getAll('coverImage');
  if (covers.length > 1) throw new Error('Choose one cover image.');
  const cover = covers[0];
  if (cover) {
    if (!['book-proposal', 'manuscript', 'edit'].includes(meta.kind)) throw new Error('This contribution does not support a cover image.');
    validateCoverImage(cover);
    if (meta.values.coverMode !== 'upload') throw new Error('Choose the uploaded image as the book cover.');
  } else if (meta.values.coverMode === 'upload') throw new Error('Choose a cover image before submitting.');
  if (meta.kind === 'fork' && (uploads.length || meta.targetBookId || !meta.values.titles?.trim() || !meta.values.prompt?.trim() || !meta.values.sourceEdition)) {
    throw new Error('A derived book requires a source edition, a new title and instructions.');
  }
  if (meta.kind === 'animation' && !meta.values.feedback?.trim()) {
    throw new Error('Describe the animation suggestion before submitting.');
  }
  if (meta.kind === 'manuscript') {
    if (!uploads.length) throw new Error('A manuscript is required');
    const fields = new Set(['title','titles','readerLayout','readerTypography','coverMode','coverStyle','coverPalette','coverComposition','coverDescription']);
    if (Object.keys(meta.values).some(key => !fields.has(key)) ||
      (meta.values.readerLayout !== undefined && !['source','reflow'].includes(meta.values.readerLayout)) ||
      (meta.values.readerTypography !== undefined && !['source','readable'].includes(meta.values.readerTypography))) {
      throw new Error('A manuscript accepts only title, presentation and cover settings.');
    }
  }
  if (meta.kind === 'book-proposal' && (uploads.length || !(meta.values.description?.trim() || meta.values.prompt?.trim()))) {
    throw new Error('A book proposal without a manuscript requires a description or editorial instructions');
  }
  const files = [];
  let source;
  for (const upload of uploads) {
    if (typeof upload === 'string') throw new Error('Invalid document');
    const bytes = Buffer.from(await upload.arrayBuffer());
    const ext = fileFormat(upload.name, bytes);
    files.push({ originalName: path.basename(upload.name), name: `${crypto.randomUUID()}${ext}`, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes });
  }
  if (cover) {
    const bytes = Buffer.from(await cover.arrayBuffer());
    const ext = fileFormat(cover.name, bytes, true);
    files.push({ role: 'cover', originalName: path.basename(cover.name), name: `${crypto.randomUUID()}${ext}`, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes });
  }
  // Pin pilot submissions before making their files visible to either admission path.
  try {
    await enrollmentForAdmission(dataDir, { id: meta.submissionId, metadata: meta, files }, null, store, true);
    if (!quarantine && store.db.prepare('SELECT 1 FROM document_reservations WHERE submission_id=?').get(meta.submissionId)) {
      throw Error('Inspection required');
    }
  } catch {
    throw Object.assign(new Error('Submission inspection unavailable'), { status: 503 });
  }
  const inbox = quarantine ? quarantineFolder(dataDir) : path.join(dataDir, 'inbox');
  const directory = path.join(inbox, meta.submissionId);
  const staging = path.join(inbox, `.staging-${meta.submissionId}-${crypto.randomUUID()}`);
  const requestKey = () => duplicateRequestKey({ owner: user.id, metadata: meta, files });
  await fs.mkdir(inbox, { recursive: true, mode: 0o700 });
  const existingReceipt = async (stored = directory) => {
    const quarantined = quarantine && stored === directory;
    let existing;
    try { existing = verifyRecord(JSON.parse(await fs.readFile(path.join(stored, 'record.json'), 'utf8'))); }
    catch (error) {
      if (!quarantined || error.code !== 'ENOENT') throw error;
      const control = await readQuarantineControl(directory);
      if (control.owner !== user.id) throw Object.assign(new Error('Submission ID already used'), { status: 409 });
      const receipt = await quarantinedReceipt(directory, control, { store, requestKey: requestKey() });
      if (receipt.state !== 'rejected' && !receipt.duplicateOf) throw error;
      return receipt;
    }
    if (existing.owner !== user.id || JSON.stringify(existing.metadata) !== JSON.stringify(meta) || (meta.kind !== 'fork' && (existing.files.length !== files.length || existing.files.some((file, i) => file.sha256 !== files[i].sha256)))) {
      throw Object.assign(new Error('Submission ID already used'), { status: 409 });
    }
    if (quarantined) return quarantinedReceipt(directory, existing, { store, requestKey: requestKey() });
    if (!quarantine) return store.submit(existing,policy,user);
    const change = store.db.prepare('SELECT * FROM changes WHERE id=? AND author=?').get(existing.id, user.id);
    return change ? store.receipt(change)
      : quarantinedReceipt(directory, existing, { store, requestKey: requestKey() });
  };
  if (await fs.stat(directory).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))) return existingReceipt();
  const admitted = path.join(dataDir, 'inbox', meta.submissionId);
  if (quarantine && await fs.stat(admitted).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))) {
    return existingReceipt(admitted);
  }
  if (meta.kind === 'fork') {
    if (!forkSource) throw Object.assign(new Error('Source catalogue is unavailable.'), {status:503});
    const pinned = await forkSource(meta.bookId, meta.language, meta.values.sourceEdition);
    source = pinned.source;
    files.push({ originalName: 'source-edition.html', name: crypto.randomUUID() + '.html',
      sha256: crypto.createHash('sha256').update(pinned.bytes).digest('hex'), bytes:pinned.bytes });
  }
  const record = sealRecord({ id: meta.submissionId, owner: user.id, contact: { email: user.email, displayName: user.displayName || '' }, metadata: meta, ...(source ? {source} : {}), files: files.map(({ bytes, ...rest }) => rest), createdAt: new Date().toISOString(), state: 'received', task: null });
  const duplicate = quarantine ? store.matchingContribution(record) : null;
  const cost = submissionCreditCost(meta.kind,policy);
  if (!duplicate && cost !== undefined && (meta.confirmedCost ?? 0) !== cost) {
    throw Object.assign(new Error('The points cost has changed. Review it before continuing.'), {status:409});
  }
  await fs.mkdir(staging, { mode: 0o700 });
  try {
    let duplicateReceipt;
    if (duplicate) duplicateReceipt = await writeDuplicateDecision(staging, record, duplicate);
    else {
      for (const file of files) await fs.writeFile(path.join(staging, file.name), file.bytes, { flag: 'wx', mode: 0o600 });
      await fs.writeFile(path.join(staging, 'record.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
    if (quarantine) await writeQuarantineControl(staging, record);
    try { await fs.rename(staging, directory); }
    catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
      return existingReceipt();
    }
    return duplicateReceipt ?? (quarantine ? quarantinedReceipt(directory, record, { store }) : store.submit(record,policy,user));
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}

function publicSubmission(record) {
  return { submissionId: record.id, state: record.state, task: record.task, createdAt: record.createdAt };
}

export async function readSubmission({ submissionId, user, dataDir, store }) {
  if (!ID.test(submissionId)) throw new Error('Invalid submission ID');
  let directory = path.join(dataDir, 'inbox', submissionId);
  let record;
  try { record = verifyRecord(JSON.parse(await fs.readFile(path.join(directory, 'record.json'), 'utf8'))); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    directory = path.join(quarantineFolder(dataDir), submissionId);
    record = await readQuarantineControl(directory);
    if (user && record.owner !== user.id) throw Object.assign(new Error('Forbidden'), { status: 403 });
    return quarantinedReceipt(directory, record, { store });
  }
  if (user && record.owner !== user.id) throw Object.assign(new Error('Forbidden'), { status: 403 });
  const change = store.db.prepare('SELECT * FROM changes WHERE id=?').get(submissionId);
  if (change) return store.receipt(change);
  directory = path.join(quarantineFolder(dataDir), submissionId);
  const control = await readQuarantineControl(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  return control?.owner === record.owner ? quarantinedReceipt(directory, control, { store }) : publicSubmission(record);
}
