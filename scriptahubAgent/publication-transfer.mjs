import { manuscriptPdfHashes } from './manuscript-conversion.mjs';
import {translationOutcome} from './translation-outcome.mjs';
import crypto from 'node:crypto';
import path from 'node:path';
import { requireNoActiveProcessing } from './processing-store.mjs';

export const publicationError = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
export function packagePath(value) {
  if (typeof value !== 'string' || value.length > 1024 || !value || /[\\\0\r\n:%?#]/.test(value)
    || value.startsWith('/') || value.split('/').some(p => !p || p === '.' || p === '..' || p.toLowerCase() === '.git')
    || path.posix.normalize(value) !== value) publicationError('Invalid publication file path');
  return value;
}
export function createPublicationTables(store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS task_publications (
    execution_id TEXT PRIMARY KEY REFERENCES task_executions(id), manifest TEXT NOT NULL, digest TEXT NOT NULL,
    commit_id TEXT, receipt TEXT, lease_until INTEGER NOT NULL DEFAULT 0, lease_owner TEXT);
    CREATE TABLE IF NOT EXISTS task_publication_chunks (
    execution_id TEXT NOT NULL REFERENCES task_publications(execution_id), file_path TEXT NOT NULL,
    byte_offset INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY(execution_id,file_path,byte_offset));`);
  store.transaction(() => {
    const columns = new Set(store.db.prepare('PRAGMA table_info(task_publications)').all().map(column => column.name));
    for (const [name, type] of Object.entries({ target_key: 'TEXT', retry_at: 'INTEGER', commit_base: 'TEXT', push_state: 'TEXT', tree_id: 'TEXT', commit_object: 'TEXT', queued_at: 'INTEGER', author: 'TEXT' })) {
      if (!columns.has(name)) store.db.exec(`ALTER TABLE task_publications ADD COLUMN ${name} ${type}`);
    }
    store.db.exec('CREATE INDEX IF NOT EXISTS task_publication_target ON task_publications(target_key,lease_until)');
  });
}
export class PublicationTransfer {
  constructor(service) { this.service = service; this.store = service.store; }
  row(executionId) { return this.store.db.prepare('SELECT * FROM task_publications WHERE execution_id=?').get(executionId); }
  running(executor, executionId) {
    const execution = this.service.execution(executor, executionId);
    if (execution.state !== 'running' || execution.finished_at) publicationError('Execution is not running', 409);
    return execution;
  }
  prepare(executor, input, config) {
    const { executionId, catalogue, branch, baseCommit = null, files, validation } = input;
    const execution = this.running(executor, executionId);
    if (!config.repositories.includes(catalogue)) publicationError('Catalogue is outside ScriptaHub configuration', 403);
    if (typeof branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(branch)
      || branch.includes('..') || branch.includes('//') || branch.endsWith('/') || branch.endsWith('.') || branch.split('/').some(p => p.endsWith('.lock'))
      || (baseCommit !== null && !/^[a-f0-9]{40}$/.test(baseCommit || ''))) publicationError('Invalid publication baseline');
    const task = this.service.present(execution);
    translationOutcome(validation?.translationOutcome);
    if (!validation || validation.executionId !== executionId || validation.runId !== task.runId || validation.bookId !== task.bookId
      || validation.publicationPermitted !== true || validation.audit?.autoCorrect !== false
      || !['passed','passed_with_warnings'].includes(validation.audit?.status) || validation.audit.errorFindings !== 0) publicationError('A successful independent final validation is required');
    if(['scriptahub.book-proposal','scriptahub.fork'].includes(task.type) && (validation.audit.scope!=='html_layout_integrity'||validation.audit.nativeScope!=='edition_layout_regression'||validation.audit.existingFindings!==0)) publicationError('Generated HTML requires independent HTML integrity validation without existing layout defects');
    if(task.type==='scriptahub.edit'&&validation.audit.scope!=='edition_layout_regression')
      publicationError('Edited editions require a layout regression check against the original edition');
    if (task.type === 'scriptahub.edit' && (validation.requirePdf !== true || !Object.keys(validation.pdfExports || {}).length))
      publicationError('Edited editions require evidence for every language PDF');
    if(task.type==='scriptahub.manuscript'&&validation.audit.scope!=='layout_and_structure')
      publicationError('Uploaded manuscripts require source-based layout and structure validation');
    if (validation.destination && (validation.destination.catalogue !== catalogue || validation.destination.branch !== branch
      || validation.destination.baseCommit !== baseCommit)) publicationError('Publication destination differs from the final validation');
    if (!Array.isArray(files) || files.length < 2 || files.length > 500) publicationError('Provide between 2 and 500 validated files');
    const seen = new Set(); let bytes = 0;
    for (const file of files) {
      packagePath(file.path);
      if (seen.has(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256 || '') || !Number.isSafeInteger(file.size)
        || file.size < 0 || file.size > 50000000) publicationError('Invalid publication inventory');
      seen.add(file.path); bytes += file.size;
    }
    if (bytes > 512000000) publicationError('Publication package exceeds 512 MB');
    if (task.type === 'scriptahub.animation') {
      const film = files.find(file => file.path.endsWith('.shf'));
      if (!/^[a-z]{2}$/.test(validation.animationLanguage) || files.length !== 3 || !film || validation.audit.scope !== 'shf' || validation.animationSha256 !== film.sha256)
        publicationError('Missing animation validation');
      const manifestHash = sha256(JSON.stringify([{path:'working/animation.shf',size:film.size,sha256:film.sha256}]));
      const verified = this.store.db.prepare(`SELECT 1 FROM task_processing_jobs
        WHERE execution_id=? AND state='succeeded' AND exit_code=0
        AND json_extract(request,'$.skill')='shf-presentation-creator'
        AND json_extract(request,'$.args')=? AND json_extract(request,'$.manifestSha256')=?`)
        .get(executionId,JSON.stringify(['validate','tasks/'+task.taskId+'/working/animation.shf','--language='+validation.animationLanguage]),manifestHash);
      if (!verified) publicationError('Validate the exact SHF file for this execution before staging');
    }
    const verifiedPdfHashes = task.type === 'scriptahub.manuscript'
      ? manuscriptPdfHashes(this.store.db, executionId, task.files) : undefined;
    if (verifiedPdfHashes && files.some(file => /\.docx?$/i.test(file.path))) {
      publicationError('Keep Word manuscripts private and publish their verified PDF downloads');
    }
    if (verifiedPdfHashes && !files.some(file => /\.pdf$/i.test(file.path) && verifiedPdfHashes.includes(file.sha256))) {
      publicationError('The package must contain a verified manuscript PDF');
    }
    const cover = task.type === 'scriptahub.edit' ? task.editionCover : task.files.find(file => file.role === 'cover');
    const manifest = { executionId, catalogue, branch, baseCommit, bookId: task.bookId, taskType:task.type, coverRequired:task.type === 'scriptahub.edit' || Boolean(cover) || ['generate','upload'].includes(task.values?.coverMode),
      ...(verifiedPdfHashes && {verifiedPdfHashes}),
      ...(task.type === 'scriptahub.animation' && {requestedLanguage:task.language}),
      ...(cover?.sha256 && {coverSourceHash:cover.sha256}),
      ...(task.type === 'scriptahub.edit' && cover?.mode && {editionCoverMode:cover.mode}),
      ...(task.source ? {source:task.source} : {}), ...(task.publicationLicence && {publicationLicence:task.publicationLicence}), sourceHashes: task.files.filter(file => file.role !== 'cover').map(file => file.sha256), files: [...files].sort((a,b) => a.path.localeCompare(b.path)), validation };
    const text = JSON.stringify(manifest);
    if (Buffer.byteLength(text) > 100000) publicationError('Publication inventory is too large');
    const digest = sha256(text);
    return this.store.transaction(() => {
      this.running(executor, executionId);
      requireNoActiveProcessing(this.store, executionId);
      const existing = this.row(executionId);
      if (existing && existing.digest !== digest) publicationError('A different package is already registered for this execution', 409);
      if (!existing) this.store.db.prepare('INSERT INTO task_publications(execution_id,manifest,digest) VALUES(?,?,?)').run(executionId,text,digest);
      return { executionId, packageDigest: digest };
    });
  }
  upload(executor, { executionId, file, offset, data }) {
    return this.store.transaction(() => {
      this.running(executor, executionId);
      const row = this.row(executionId);
      if (!row || row.commit_id || row.receipt || row.retry_at !== null || row.lease_until > Date.now()) publicationError('Package is not accepting uploads', 409);
      const entry = JSON.parse(row.manifest).files.find(entry => entry.path === file);
      if (!entry || !Number.isSafeInteger(offset) || offset < 0 || typeof data !== 'string' || data.length > 87384
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) publicationError('Invalid publication chunk');
      const bytes = Buffer.from(data, 'base64');
      if (!bytes.length || bytes.length > 65536 || offset + bytes.length > entry.size) publicationError('Invalid publication chunk size');
      const existing = this.store.db.prepare('SELECT data FROM task_publication_chunks WHERE execution_id=? AND file_path=? AND byte_offset=?').get(executionId,file,offset);
      if (existing) {
        if (!Buffer.from(existing.data).equals(bytes)) publicationError('Conflicting upload retry', 409);
      } else {
        const { size } = this.store.db.prepare('SELECT COALESCE(SUM(length(data)),0) AS size FROM task_publication_chunks WHERE execution_id=? AND file_path=?').get(executionId,file);
        if (size !== offset) publicationError('Upload offset is not contiguous', 409);
        this.store.db.prepare('INSERT INTO task_publication_chunks VALUES(?,?,?,?)').run(executionId,file,offset,bytes);
      }
      return { nextOffset: offset + bytes.length };
    });
  }
  bytes(executionId, entry) {
    const chunks = this.store.db.prepare('SELECT byte_offset,data FROM task_publication_chunks WHERE execution_id=? AND file_path=? ORDER BY byte_offset').all(executionId,entry.path);
    let offset = 0;
    for (const chunk of chunks) {
      if (chunk.byte_offset !== offset) publicationError('Incomplete publication upload', 409);
      offset += chunk.data.length;
    }
    const bytes = Buffer.concat(chunks.map(chunk => Buffer.from(chunk.data)));
    if (offset !== entry.size || sha256(bytes) !== entry.sha256) publicationError(`Publication checksum mismatch: ${entry.path}`, 409);
    return bytes;
  }
}
