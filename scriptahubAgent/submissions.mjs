import { submissionCreditCost } from './points-policy.mjs';
import { LANGUAGES } from './content-book-schema.mjs';
import { annotations } from './annotations.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { verifyRouterUser } from './identity.mjs';
import { sealRecord, verifyRecord } from './record-integrity.mjs';
import { contributionAgreementVersion, hasRevisionInstructions, submissionBodyLimit, validateDocuments, validateCoverImage } from './site/assets/submission-policy.js';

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
  annotations(meta);
  if (meta.bookId !== undefined && !/^bk-[a-z0-9]+$/.test(meta.bookId)) throw new Error('Invalid book ID');
  if (meta.targetBookId !== undefined && !/^bk-[a-z0-9]+$/.test(meta.targetBookId)) throw new Error('Invalid target book ID');
  if (meta.language !== undefined && !Object.hasOwn(LANGUAGES, meta.language)) throw new Error('Invalid language');
  if (meta.kind === 'book-proposal' && meta.values.bookLanguage !== undefined && !Object.hasOwn(LANGUAGES, meta.values.bookLanguage)) {
    throw new Error('Choose a supported book language.');
  }
}

function fileKind(filename, bytes) {
  const extension = path.extname(filename).toLowerCase();
  if (extension === '.pdf' && bytes.subarray(0, 5).toString() === '%PDF-') return extension;
  if (extension === '.docx' && bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return extension;
  if (extension === '.doc' && bytes.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return extension;
  throw new Error('Only PDF, DOC and DOCX manuscripts are accepted');
}

function coverKind(filename, bytes) {
  const extension = path.extname(filename).toLowerCase();
  if (extension === '.png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return '.png';
  if (['.jpg', '.jpeg'].includes(extension) && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return '.jpg';
  if (extension === '.webp' && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return '.webp';
  throw new Error('Choose a valid PNG, JPG or WebP cover image.');
}

export async function saveSubmission({ body, contentType, user, dataDir, store, policy, forkSource }) {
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
    const ext = fileKind(upload.name, bytes);
    files.push({ originalName: path.basename(upload.name), name: `${crypto.randomUUID()}${ext}`, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes });
  }
  if (cover) {
    const bytes = Buffer.from(await cover.arrayBuffer());
    const ext = coverKind(cover.name, bytes);
    files.push({ role: 'cover', originalName: path.basename(cover.name), name: `${crypto.randomUUID()}${ext}`, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes });
  }
  const inbox = path.join(dataDir, 'inbox');
  const directory = path.join(inbox, meta.submissionId);
  const staging = path.join(inbox, `.staging-${meta.submissionId}-${crypto.randomUUID()}`);
  await fs.mkdir(inbox, { recursive: true, mode: 0o700 });
  const existingReceipt = async () => {
    const existing = verifyRecord(JSON.parse(await fs.readFile(path.join(directory, 'record.json'), 'utf8')));
    if (existing.owner !== user.id || JSON.stringify(existing.metadata) !== JSON.stringify(meta) || (meta.kind !== 'fork' && (existing.files.length !== files.length || existing.files.some((file, i) => file.sha256 !== files[i].sha256)))) {
      throw Object.assign(new Error('Submission ID already used'), { status: 409 });
    }
    return store.submit(existing,policy,user);
  };
  if (await fs.stat(directory).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))) return existingReceipt();
  const cost = submissionCreditCost(meta.kind,policy);
  if (cost !== undefined && (meta.confirmedCost ?? 0) !== cost) {
    throw Object.assign(new Error('The points cost has changed. Review it before continuing.'), {status:409});
  }
  if (meta.kind === 'fork') {
    if (!forkSource) throw Object.assign(new Error('Source catalogue is unavailable.'), {status:503});
    const pinned = await forkSource(meta.bookId, meta.language, meta.values.sourceEdition);
    source = pinned.source;
    files.push({ originalName: 'source-edition.html', name: crypto.randomUUID() + '.html',
      sha256: crypto.createHash('sha256').update(pinned.bytes).digest('hex'), bytes:pinned.bytes });
  }
  await fs.mkdir(staging, { mode: 0o700 });
  try {
    for (const file of files) await fs.writeFile(path.join(staging, file.name), file.bytes, { flag: 'wx', mode: 0o600 });
    const record = sealRecord({ id: meta.submissionId, owner: user.id, contact: { email: user.email, displayName: user.displayName || '' }, metadata: meta, ...(source ? {source} : {}), files: files.map(({ bytes, ...rest }) => rest), createdAt: new Date().toISOString(), state: 'received', task: null });
    await fs.writeFile(path.join(staging, 'record.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    try { await fs.rename(staging, directory); }
    catch (error) {
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
      return existingReceipt();
    }
    return store.submit(record,policy,user);
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}

function publicSubmission(record) {
  return { submissionId: record.id, state: record.state, task: record.task, createdAt: record.createdAt };
}

export async function readSubmission({ submissionId, user, dataDir, store }) {
  if (!ID.test(submissionId)) throw new Error('Invalid submission ID');
  const record = verifyRecord(JSON.parse(await fs.readFile(path.join(dataDir, 'inbox', submissionId, 'record.json'), 'utf8')));
  if (user && record.owner !== user.id) throw Object.assign(new Error('Forbidden'), { status: 403 });
  const change = store.db.prepare('SELECT * FROM changes WHERE id=?').get(submissionId);
  return change ? store.receipt(change) : publicSubmission(record);
}
