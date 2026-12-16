import { createBatchIntakeTable } from './batch-intake.mjs';
import {activeModerationArtifact, approvedArtifactFile, artifactFileReview, clearModerationArtifact, createModerationArtifactTables, moderationArtifact} from './moderation-artifacts.mjs';
import { blockedMessage, categories, policyVersion, portableVisualKey, prepareReviewUnits } from './content-moderation.mjs';
import { approvedAnnotations, editionAnnotations } from './annotations.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { verifyRecord } from './record-integrity.mjs';
import { validateSourceConfig, SUMMARY_READING_MINUTES } from './settings.mjs';
import { createPublicationTables, PublicationTransfer } from './publication-transfer.mjs';
import {publicationTarget} from './publication-policy.mjs';
import { createProcessingTables, requireNoActiveProcessing } from './processing-store.mjs';
import { contributionAgreementVersion, contributionLicence } from './site/assets/submission-policy.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const timestamp = () => new Date().toISOString();
const editionRequestFiles = payload => payload.generalDecision === 'reject' ? [] : payload.files;
// An animation and an edition both update the same book.json. Reserve only the oldest
// pending writer per book, including while its commit awaits publication.
const firstBookEdit = `(t.kind NOT IN ('edit','animation') OR NOT EXISTS (
  SELECT 1 FROM tasks prior JOIN changes source ON source.id=prior.change_id
  WHERE source.book_id=c.book_id AND prior.rowid<t.rowid
    AND prior.kind IN ('edit','animation') AND prior.state IN ('queued','running','stop_requested')))`;
const taskKinds = new Map([
  ['manuscript', ['manuscript']], ['book-proposal', ['book-proposal']],
  ['add-book', ['manuscript', 'book-proposal', 'fork']], ['edit', ['edit','animation']],
]);
export const executionTools = new Set(['scriptahub_task_batch_snapshot', 'scriptahub_task_batch_settle', 'scriptahub_task_batch_close', 'scriptahub_task_claim', 'scriptahub_task_status', 'scriptahub_task_document_read', 'scriptahub_task_finish', 'scriptahub_task_moderate', 'scriptahub_task_package_prepare', 'scriptahub_task_package_upload', 'scriptahub_task_publish', 'scriptahub_skills_preflight', 'scriptahub_skill_job_prepare', 'scriptahub_skill_job_upload', 'scriptahub_skill_job_start', 'scriptahub_skill_job_status', 'scriptahub_skill_job_result', 'scriptahub_skill_job_read', 'scriptahub_skill_job_cancel', 'scriptahub_skill_job_release']);

// The envelope is supplied by AgentServer only after secure-wire verification.
// Do not call this with browser headers or client-provided identity fields.
export function requireExecutor(auth, tool, env = process.env) {
  const allowed = String(env.SCRIPTA_EXECUTOR_AGENT_IDS || '').split(',').map(value => value.trim()).filter(Boolean);
  const caller = auth?.invocation?.caller;
  const actor = auth?.invocation?.actor;
  if (!allowed.length || allowed.some(value => !/^agent:[^/\s:]+\/[^/\s:]+$/.test(value))) fail('Task executor identities are not configured', 503);
  if (!executionTools.has(tool) || auth?.invocation?.tool !== tool || caller?.kind !== 'agent'
    || actor?.kind !== 'agent' || actor.id !== caller.id || auth.invocation.subject !== caller.id
    || auth.user || auth.invocation.delegation || !allowed.includes(caller.id)) fail('Task executor access denied', 403);
  return caller.id;
}

export class TaskExecution {
  constructor(store, dataDir, {prepareModeration = prepareReviewUnits} = {}) {
    this.store = store;
    this.dataDir = dataDir;
    this.prepareModeration = prepareModeration;
    store.db.exec(`CREATE TABLE IF NOT EXISTS task_executions (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
      executor_agent_id TEXT NOT NULL, run_id TEXT NOT NULL, created_at TEXT NOT NULL,
      finished_at TEXT, finish_digest TEXT, UNIQUE(executor_agent_id,run_id));`);
    store.db.exec(`CREATE TABLE IF NOT EXISTS task_batches (
      id TEXT PRIMARY KEY, executor TEXT NOT NULL, task_type TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT);
      CREATE TABLE IF NOT EXISTS task_batch_items (batch_id TEXT NOT NULL REFERENCES task_batches(id),
      task_id TEXT NOT NULL REFERENCES tasks(id), position INTEGER NOT NULL, released INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(batch_id,task_id));
      CREATE TABLE IF NOT EXISTS task_batch_deferrals (batch_id TEXT NOT NULL, task_id TEXT NOT NULL,
        execution_id TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(batch_id,task_id), FOREIGN KEY(batch_id,task_id) REFERENCES task_batch_items(batch_id,task_id));
      CREATE UNIQUE INDEX IF NOT EXISTS task_batch_exclusive ON task_batch_items(task_id) WHERE released=0;`);
    createBatchIntakeTable(store.db);
    store.db.exec(`CREATE TABLE IF NOT EXISTS task_moderation (
      execution_id TEXT NOT NULL REFERENCES task_executions(id), stage TEXT NOT NULL,
      policy_version INTEGER NOT NULL, package_digest TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(execution_id,stage));
      CREATE TABLE IF NOT EXISTS task_moderation_units (
      execution_id TEXT NOT NULL REFERENCES task_executions(id), stage TEXT NOT NULL,
      package_digest TEXT NOT NULL, policy_version INTEGER NOT NULL, position INTEGER NOT NULL,
      digest TEXT NOT NULL, change_id TEXT, file TEXT NOT NULL, text TEXT NOT NULL, image BLOB,
      approved INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(execution_id,stage,position));
      CREATE TABLE IF NOT EXISTS task_moderation_active (
      execution_id TEXT PRIMARY KEY REFERENCES task_executions(id));`);
    createModerationArtifactTables(store);
    createPublicationTables(store);
    createProcessingTables(store);
  }
  execution(executor, executionId) {
    if (!identifier(executionId)) fail('Invalid execution ID');
    const row = this.store.db.prepare(`SELECT e.*,t.state,t.change_id,t.kind,t.base_revision,t.result,t.error FROM task_executions e
      JOIN tasks t ON t.id=e.task_id WHERE e.id=? AND e.executor_agent_id=? AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id))`).get(executionId, executor);
    return row || fail('Execution not found', 404);
  }
  present(row) {
    const change = this.store.db.prepare('SELECT * FROM changes WHERE id=?').get(row.change_id);
    const book = this.store.book(change.book_id);
    const payload = JSON.parse(change.payload);
    if (row.base_revision !== null) {
      let fileIndex = 0;
      const requests = this.store.editionRequests(row.task_id).map(request => {
        const input=JSON.parse(request.payload);
        const values = input.generalDecision === 'reject' || input.editionSelection?.general === false ? {}
          : Object.fromEntries(Object.entries(input.metadata.values).filter(([key])=>!['annotations','annotationDraftKey','baseRevision'].includes(key)));
        return {id:request.id,authorId:request.author,kind:input.metadata.kind,baseRevision:request.base_revision,language:input.metadata.language,
          values,
          revisionInstructions:['feedback','instructions','prompt','description'].map(key => values[key]?.trim()).filter(Boolean).join('\n\n'),
          annotations:editionAnnotations(input).map(annotation => ({...annotation, replacement:annotation.feedback})),
          files:editionRequestFiles(input).map(file=>({index:fileIndex++,originalName:file.originalName,sha256:file.sha256,...(file.role && {role:file.role})}))};
      });
      if (!requests.length) fail('The edition task has no approved request snapshot',409);
      const languages=[...new Set(requests.map(request=>request.language).filter(Boolean))];
      const files = requests.flatMap(request => request.files);
      const coverRequest = requests.findLast(request => ['generate','upload'].includes(request.values.coverMode));
      const editionCover = coverRequest?.values.coverMode === 'upload'
        ? {mode:'upload', ...coverRequest.files.find(file => file.role === 'cover')}
        : coverRequest && {mode:'generate', description:coverRequest.values.coverDescription || '',
          style:coverRequest.values.coverStyle || '', palette:coverRequest.values.coverPalette || '',
          composition:coverRequest.values.coverComposition || ''};
      return {executionId:row.id,runId:row.run_id,taskId:row.task_id,state:row.state,bookId:book.id,ownerId:book.owner,
        type:'scriptahub.edit',baseRevision:row.base_revision,requests,values:{},language:languages.length===1?languages[0]:undefined,
        annotations:requests.flatMap(request=>request.annotations.map(item=>({...item,changeId:request.id}))),
        ...(editionCover && {editionCover}),files,result:row.result,error:row.error};
    }
    return { executionId: row.id, runId: row.run_id, taskId: row.task_id, state: row.state,
      bookId: book.id, ownerId: book.owner, authorId: change.author, createdAt: change.created_at, type: `scriptahub.${row.kind}`,
      values: Object.fromEntries(Object.entries(payload.metadata.values).filter(([key]) => !['annotations','annotationDraftKey'].includes(key))), language: payload.metadata.language,
      baseRevision:change.base_revision, ...(payload.source ? {source:payload.source} : {}),
      ...(payload.metadata.agreementVersion === contributionAgreementVersion && payload.metadata.agreementAccepted === true
        && {publicationLicence:contributionLicence}), annotations:approvedAnnotations(payload),
      files: payload.files.map((file, index) => ({ index, originalName: file.originalName, sha256: file.sha256, ...(file.role ? {role:file.role} : {}) })),
      result: row.result, error: row.error };
  }
  batch(executor,batchId) {
    if(!identifier(batchId))fail('Invalid batch ID');
    const batch=this.store.db.prepare('SELECT * FROM task_batches WHERE id=? AND executor=?').get(batchId,executor);
    return batch || fail('Task batch not found',404);
  }
  snapshot(executor,{batchId,taskType}={}) {
    if(!identifier(batchId)||!taskKinds.has(taskType))fail('Invalid task batch');
    const [firstKind, secondKind = firstKind, thirdKind = firstKind] = taskKinds.get(taskType);
    return this.store.transaction(()=>{
      let batch=this.store.db.prepare('SELECT * FROM task_batches WHERE id=?').get(batchId);
      if(batch){if(batch.executor!==executor||batch.task_type!==taskType)fail('Task batch identity mismatch',409);}
      else {
        this.store.db.prepare('INSERT INTO task_batches(id,executor,task_type,created_at) VALUES(?,?,?,?)').run(batchId,executor,taskType,timestamp());
        const tasks=this.store.db.prepare(`SELECT t.id FROM tasks t JOIN changes c ON c.id=t.change_id
          WHERE t.state='queued' AND c.state='accepted' AND t.kind IN (?,?,?) AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id)) AND ${firstBookEdit}
          AND NOT EXISTS (SELECT 1 FROM approval_cycles ac WHERE ac.task_id=t.id AND ac.phase<>'active') AND NOT EXISTS
          (SELECT 1 FROM task_batch_items i WHERE i.task_id=t.id AND i.released=0) ORDER BY t.created_at,t.rowid`).all(firstKind,secondKind,thirdKind);
        const insert=this.store.db.prepare('INSERT INTO task_batch_items(batch_id,task_id,position) VALUES(?,?,?)');
        tasks.forEach((task,index)=>insert.run(batchId,task.id,index));
        batch=this.batch(executor,batchId);
      }
      const items = this.store.db.prepare(`SELECT i.task_id AS taskId,i.released,t.state,e.run_id AS runId,e.id AS executionId,
        d.reason AS deferredReason, d.execution_id AS deferredExecutionId,
        CASE WHEN e.finished_at IS NULL AND (p.retry_at IS NOT NULL OR p.commit_id IS NOT NULL OR p.receipt IS NOT NULL) THEN 1 ELSE 0 END AS publicationPending
        FROM task_batch_items i JOIN tasks t ON t.id=i.task_id LEFT JOIN task_executions e ON e.task_id=t.id
        LEFT JOIN task_publications p ON p.execution_id=e.id LEFT JOIN task_batch_deferrals d ON d.batch_id=i.batch_id AND d.task_id=i.task_id WHERE i.batch_id=? ORDER BY i.position`).all(batchId);
      return {batchId,taskType,closed:Boolean(batch.closed_at),taskIds:items.map(item=>item.taskId),items, deferred:items.filter(item=>item.deferredExecutionId && !item.released && ['running','stop_requested'].includes(item.state)).map(item=>({taskId:item.taskId,executionId:item.deferredExecutionId,reason:item.deferredReason}))};
    });
  }
  settle(executor,{batchId,taskId,runId,defer=false,executionId,reason}={}) {
    if (!identifier(runId)) fail('Invalid item run ID');
    return this.store.transaction(()=>{
      this.batch(executor,batchId);
      const item=this.store.db.prepare('SELECT * FROM task_batch_items WHERE batch_id=? AND task_id=?').get(batchId,taskId);
      if(!item)fail('Task is outside this batch',403);
      const task=this.store.db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
      const execution=this.store.db.prepare('SELECT * FROM task_executions WHERE task_id=?').get(taskId);
      if(execution && (execution.executor_agent_id!==executor||execution.run_id!==runId))fail('Task execution does not belong to this workflow run',409);
      if (defer === true) {
        if (!execution || execution.id!==executionId || !['running','stop_requested'].includes(task.state) || typeof reason!=='string' || !reason.trim() || reason.length>1000 || this.batch(executor,batchId).closed_at || item.released) fail('Defer only an identified active item from this open batch with its actual reason',409);
        this.store.db.prepare(`INSERT INTO task_batch_deferrals(batch_id,task_id,execution_id,reason,created_at) VALUES(?,?,?,?,?) ON CONFLICT(batch_id,task_id) DO NOTHING`).run(batchId,taskId,executionId,reason,timestamp());
        return {deferred:true,taskId,executionId};
      }
      if (!['completed','failed','cancelled'].includes(task.state)) fail('Confirm the terminal task result before releasing its reservation',409);
      this.store.db.prepare('UPDATE task_batch_items SET released=1 WHERE batch_id=? AND task_id=?').run(batchId,taskId);
      return {taskId,state:task.state};
    });
  }
  closeBatch(executor,{batchId,retainActive=false}={}) {
    if (typeof retainActive !== 'boolean') fail('retainActive must be boolean');
    return this.store.transaction(()=>{
      this.batch(executor,batchId);
      const active=this.store.db.prepare(`SELECT t.id FROM task_batch_items i JOIN tasks t ON t.id=i.task_id
        WHERE i.batch_id=? AND i.released=0 AND t.state IN ('running','stop_requested')`).all(batchId);
      if(active.length && !retainActive)fail('Settle the active task before closing its batch',409);
      if(retainActive && active.some(task=>!this.store.db.prepare('SELECT 1 FROM task_batch_deferrals WHERE batch_id=? AND task_id=?').get(batchId,task.id))) fail('Defer each active task before closing batch traversal',409);
      // Closing the traversal must not release uncertain work or make it claimable again.
      this.store.db.prepare(`UPDATE task_batch_items SET released=1 WHERE batch_id=? AND task_id NOT IN
        (SELECT id FROM tasks WHERE state IN ('running','stop_requested'))`).run(batchId);
      this.store.db.prepare('UPDATE task_batches SET closed_at=COALESCE(closed_at,?) WHERE id=?').run(timestamp(),batchId);
      return {batchId,closed:true,...(active.length ? {retainedTaskIds:active.map(task=>task.id)} : {})};
    });
  }
  claim(executor, { runId, taskId, taskType = 'manuscript', batchId } = {}) {
    if (!taskKinds.has(taskType)) fail('Invalid task type');
    const [firstKind, secondKind = firstKind, thirdKind = firstKind] = taskKinds.get(taskType);
    if (!identifier(runId) || (taskId !== undefined && !identifier(taskId))) fail('Invalid run or task ID');
    return this.store.transaction(() => {
      if(batchId!==undefined){
        const batch=this.batch(executor,batchId);
        if(batch.closed_at||batch.task_type!==taskType||!taskId||!this.store.db.prepare('SELECT 1 FROM task_batch_items WHERE batch_id=? AND task_id=? AND released=0').get(batchId,taskId))fail('Task is not reserved for this batch',409);
        const first = this.store.db.prepare(`SELECT i.task_id FROM task_batch_items i WHERE i.batch_id=? AND i.released=0 AND NOT EXISTS (SELECT 1 FROM task_batch_deferrals d WHERE d.batch_id=i.batch_id AND d.task_id=i.task_id) ORDER BY i.position LIMIT 1`).get(batchId);
        if (first?.task_id !== taskId) fail('Finish the preceding task before claiming the next batch item',409);
      }
      const existing = this.store.db.prepare('SELECT id,task_id FROM task_executions WHERE executor_agent_id=? AND run_id=?').get(executor, runId);
      if (existing) {
        if (taskId && taskId !== existing.task_id) fail('Run already belongs to another task', 409);
        const task = this.present(this.execution(executor, existing.id));
        if (!taskKinds.get(taskType).some(kind => task.type === `scriptahub.${kind}`)) fail('Run already belongs to another task type',409);
        return {task};
      }
      const task = this.store.db.prepare(`SELECT t.* FROM tasks t JOIN changes c ON c.id=t.change_id JOIN books b ON b.id=c.book_id
        WHERE t.state='queued' AND c.state='accepted' AND t.kind IN (?,?,?) AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id)) AND ${firstBookEdit}
          AND NOT EXISTS (SELECT 1 FROM approval_cycles ac WHERE ac.task_id=t.id AND ac.phase<>'active') AND (? IS NULL OR t.id=?) AND NOT EXISTS (SELECT 1 FROM task_batch_items i WHERE i.task_id=t.id AND i.released=0 AND (? IS NULL OR i.batch_id<>?))
        ORDER BY t.created_at,t.rowid LIMIT 1`).get(firstKind, secondKind, thirdKind, taskId ?? null, taskId ?? null, batchId ?? null, batchId ?? null);
      if (!task) return { task: null };
      const id = crypto.randomUUID(), time = timestamp();
      const changed = this.store.db.prepare("UPDATE tasks SET state='running',updated_at=? WHERE id=? AND state='queued'").run(time, task.id);
      if (changed.changes !== 1) fail('Task was already claimed', 409);
      this.store.db.prepare('INSERT INTO task_executions(id,task_id,executor_agent_id,run_id,created_at) VALUES(?,?,?,?,?)')
        .run(id, task.id, executor, runId, time);
      const change = this.store.db.prepare('SELECT book_id FROM changes WHERE id=?').get(task.change_id);
      this.store.event(executor, 'task.started', change.book_id, task.change_id, task.id);
      return { task: this.present(this.execution(executor, id)) };
    });
  }
  claimConfigured(executor, args, settings) {
    const config = validateSourceConfig(settings);
    if (!config.repositories.length) fail('No content repositories are configured', 503);
    const result = this.claim(executor, args);
    if (result.task) {
      result.task.repositories = config.repositories;
      // Application configuration is execution context, never task-authored input.
      result.processingSettings = { summaryReadingMinutes: SUMMARY_READING_MINUTES };
    }
    return result;
  }
  status(executor, { executionId } = {}) {
    const row = this.execution(executor, executionId);
    const saved = this.store.db.prepare('SELECT retry_at, commit_id, receipt, queued_at FROM task_publications WHERE execution_id=?').get(executionId);
    const pending = !row.finished_at && saved && (saved.retry_at !== null || saved.commit_id || saved.receipt);
    return { executionId: row.id, taskId: row.task_id, state: row.state, result: row.result, taskError: row.error,
      ...(pending ? { publicationPending: true, ...(saved.queued_at !== null && {publicationQueued:true}) } : {}),
      ...(row.state === 'completed' && saved?.receipt ? {publication: JSON.parse(saved.receipt)} : {}) };
  }
  moderationPassed(executionId, stage, digest = '') {
    return Boolean(this.store.db.prepare(`SELECT 1 FROM task_moderation
      WHERE execution_id=? AND stage=? AND policy_version=? AND package_digest=?`).get(executionId,stage,policyVersion,digest));
  }
  saveModeration(executionId,stage,digest = '') {
    this.store.db.prepare(`INSERT INTO task_moderation VALUES(?,?,?,?)
      ON CONFLICT(execution_id,stage) DO UPDATE SET policy_version=excluded.policy_version,package_digest=excluded.package_digest`)
      .run(executionId,stage,policyVersion,digest);
  }
  async moderationFiles(executor, row, stage, publication) {
    const task = this.present(row);
    if (stage === 'package') {
      const transfer = new PublicationTransfer(this);
      const manifest = JSON.parse(publication.manifest);
      const catalogue = publicationTarget(manifest.catalogue, manifest.branch).collection;
      const accepted = new Set(task.files.map(file => portableVisualKey(file.originalName,file.sha256)).filter(Boolean));
      return manifest.files.map(({path:name,sha256,size}) => {
        const bytes = transfer.bytes(row.id,{path:name,sha256,size});
        if (name !== catalogue) {
          const key = portableVisualKey(name,sha256);
          const alreadyReviewed = Boolean(key && (
            accepted.has(key) || this.moderationPassed(row.id,artifactFileReview(name,sha256))
          ));
          return {path:name,bytes,sha256,alreadyReviewed};
        }
        const book = JSON.parse(bytes).books?.find(book => book.id === task.bookId);
        if (!book) fail('The publication catalogue does not contain the current book');
        const projection = Buffer.from(JSON.stringify(book));
        return {path:name,bytes:projection,sha256:crypto.createHash('sha256').update(projection).digest('hex')};
      });
    }
    const files = [];
    for (const [index, request] of (task.requests ?? [task]).entries()) {
      const changeId = request.id ?? row.change_id;
      files.push({changeId,path:'request-'+index+'.json',bytes:Buffer.from(JSON.stringify({
        values:request.values,annotations:request.annotations,source:request.source
      }))});
      for (const file of request.files) {
        const {bytes,file:stored} = await this.documentBytes(executor,row.id,file.index);
        files.push({changeId,path:'attachment-'+file.index+path.extname(stored.name),bytes});
      }
    }
    return files;
  }
  async moderateTask(executor,{executionId,stage='submission',action='next',position,digest,verdict,category,offset=0,batchSize,verdicts,...artifact} = {},{signal,directory,readPreparedOnly=false}={}) {
    const preview = stage === 'artifact';
    if (!['submission','package','artifact'].includes(stage)
      || !['status','next','image','record','record-batch',...(preview ? ['prepare','upload','discard'] : [])].includes(action)) fail('Invalid moderation operation');
    if (batchSize !== undefined && (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 4)) fail('Invalid moderation group size');
    const row = this.execution(executor,executionId);
    if (row.state !== 'running' || row.finished_at) return this.status(executor,{executionId});
    const db = this.store.db;
    if (preview) {
      if (!this.moderationPassed(executionId,'submission')) fail('Complete submission moderation first',409);
      if (['prepare','upload','discard'].includes(action)) {
        return this.store.transaction(() => {
          const current = this.execution(executor,executionId);
          if (current.state !== 'running' || current.finished_at) return this.status(executor,{executionId});
          return moderationArtifact(db,executionId,action,{...artifact,offset},policyVersion);
        });
      }
      if (action === 'status' && artifact.artifactId === undefined) {
        if (artifact.file !== undefined) {
          const key = artifactFileReview(artifact.file,digest);
          return {status:this.moderationPassed(executionId,key) ? 'passed' : 'pending'};
        }
        const active = db.prepare('SELECT digest FROM task_moderation_artifacts WHERE execution_id=?').get(executionId);
        const {count} = db.prepare('SELECT count(*) AS count FROM task_moderation_verdicts WHERE execution_id=? AND policy_version=?').get(executionId,policyVersion);
        return active ? {status:'pending',artifactId:active.digest,completedUnits:count}
          : {status:'idle',...(count && {completedUnits:count})};
      }
      if (!/^[a-f0-9]{64}$/.test(artifact.artifactId || '')) fail('Invalid moderation artifact identity');
      stage = 'artifact:' + artifact.artifactId;
    }
    const publication = stage === 'package' ? new PublicationTransfer(this).row(executionId) : null;
    if (action === 'status' && stage === 'package' && !publication) return {status:'pending'};
    if (stage === 'package' && (!publication || !this.moderationPassed(executionId,'submission'))) {
      fail('Upload the validated package and complete submission moderation first',409);
    }
    const packageDigest = publication?.digest ?? '';
    const key = [executionId,stage,packageDigest,policyVersion];
    const scope = 'execution_id=? AND stage=? AND package_digest=? AND policy_version=?';
    if (this.moderationPassed(executionId,stage,packageDigest)) {
      const inventorySha256 = action === 'status' && publication && JSON.parse(publication.manifest).validation.inventorySha256;
      const completedUnits = action === 'status' && publication
        && db.prepare('SELECT count(*) AS count FROM task_moderation_verdicts WHERE execution_id=? AND policy_version=?')
          .get(executionId,policyVersion).count;
      return {status:'passed',...(inventorySha256 && {inventorySha256}),...(completedUnits && {completedUnits})};
    }
    if (action === 'status') {
      const {next} = db.prepare(`SELECT min(position) AS next FROM task_moderation_units
        WHERE ${scope} AND approved=0`).get(...key);
      return {status:'pending', ...(next > 0 && {completedUnits:next})};
    }
    const savePassed = () => {
      this.saveModeration(executionId,stage,packageDigest);
      db.prepare('DELETE FROM task_moderation_units WHERE execution_id=? AND stage=?').run(executionId,stage);
      if (preview) {
        this.saveModeration(executionId,approvedArtifactFile(db,executionId,artifact.artifactId));
        clearModerationArtifact(db,executionId);
      }
      return {status:'passed'};
    };
    const rejectUnit = (category, changeId, accepted = []) => {
      if (!preview) return this.finishModeration(executor,executionId,{category,changeId});
      return this.store.transaction(() => {
        activeModerationArtifact(db,executionId,artifact.artifactId);
        accepted.forEach(approve);
        db.prepare('DELETE FROM task_moderation_units WHERE execution_id=? AND stage=?').run(executionId,stage);
        clearModerationArtifact(db,executionId);
        return {status:'blocked',category};
      });
    };
    const seen = db.prepare('SELECT 1 FROM task_moderation_verdicts WHERE execution_id=? AND policy_version=? AND fingerprint=?');
    const pendingUnits = db.prepare(`SELECT position,digest,file,text,length(image) AS imageSize,change_id,fingerprint
      FROM task_moderation_units WHERE ${scope} AND approved=0 ORDER BY position LIMIT ?`);
    const nextReview = () => {
      const units = pendingUnits.all(...key,batchSize ?? 1).map(({change_id,fingerprint,...unit}) => unit);
      if (!units.length) return null;
      return {status:'review', ...(batchSize === undefined ? units[0] : {units})};
    };
    if (action === 'next') {
      let review = nextReview();
      if (review) return review;
      if (readPreparedOnly) return {status:'preparing'};
      const files = preview ? moderationArtifact(db,executionId,action,artifact)
        : await this.moderationFiles(executor,row,stage,publication);
      const consumeUnits = units => this.store.transaction(() => {
        const current = this.execution(executor,executionId);
        if (current.state !== 'running' || current.finished_at) return this.status(executor,{executionId});
        signal?.throwIfAborted();
        if (this.moderationPassed(executionId,stage,packageDigest)) return {status:'passed'};
        if (preview) activeModerationArtifact(db,executionId,artifact.artifactId);
        const saved = nextReview();
        if (saved) return saved;
        const fingerprints = new Set();
        let preparedCount = 0, pendingCount = 0;
        db.prepare('DELETE FROM task_moderation_units WHERE execution_id=? AND stage=?').run(executionId,stage);
        const insert = db.prepare(`INSERT INTO task_moderation_units
          (execution_id,stage,package_digest,policy_version,position,digest,change_id,file,text,image,fingerprint)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
        // The iterable reads one image at a time. A read or insert error rolls back the entire review.
        for (const {fingerprint,digest,changeId,file,text,image} of units) {
          signal?.throwIfAborted();
          preparedCount++;
          if (fingerprint) {
            if (fingerprints.has(fingerprint) || seen.get(executionId,policyVersion,fingerprint)) continue;
            fingerprints.add(fingerprint);
          }
          insert.run(...key,pendingCount++,digest,changeId,file,text,image,fingerprint ?? null);
        }
        if (!preparedCount) fail('No material was prepared for moderation',409);
        return pendingCount ? nextReview() : savePassed();
      });
      signal?.throwIfAborted();
      const prepared = await this.prepareModeration({taskId:row.task_id,stage,dataDir:this.dataDir,signal,directory,consumeUnits},files);
      const current = this.execution(executor,executionId);
      if (current.state !== 'running' || current.finished_at) return this.status(executor,{executionId});
      signal?.throwIfAborted();
      if (prepared.review) return prepared.review;
      if (this.moderationPassed(executionId,stage,packageDigest)) return {status:'passed'};
      review = nextReview();
      if (review) return review;
      if (prepared.finding) return rejectUnit(prepared.finding.category,prepared.finding.changeId);
      return consumeUnits(prepared.units);
    }
    const approve = unit => {
      db.prepare(`UPDATE task_moderation_units SET approved=1,image=NULL,text='' WHERE ${scope} AND position=?`).run(...key,unit.position);
      if (unit.fingerprint) db.prepare('INSERT OR IGNORE INTO task_moderation_verdicts VALUES(?,?,?)')
        .run(executionId,policyVersion,unit.fingerprint);
    };
    if (action === 'record-batch') {
      if (!Array.isArray(verdicts) || !verdicts.length || verdicts.length > 4) fail('Invalid moderation verdict group');
      const reviewed = pendingUnits.all(...key,verdicts.length);
      if (reviewed.length !== verdicts.length || verdicts.some((entry,index) => {
        const unit = reviewed[index];
        return entry?.position !== unit.position || entry.digest !== unit.digest
          || !(entry.verdict === 'passed' && entry.category === undefined
            || entry.verdict === 'blocked' && index === verdicts.length - 1 && categories.has(entry.category));
      })) fail('Moderation verdicts must match the next pending units in order',409);
      const last = verdicts.at(-1);
      if (last.verdict === 'blocked') return rejectUnit(last.category,reviewed.at(-1).change_id,reviewed.slice(0,-1));
      return this.store.transaction(() => {
        const current = this.execution(executor,executionId);
        if (current.state !== 'running' || current.finished_at) return this.status(executor,{executionId});
        if (preview) activeModerationArtifact(db,executionId,artifact.artifactId);
        reviewed.forEach(approve);
        return nextReview() ?? savePassed();
      });
    }
    if (!Number.isSafeInteger(position) || position < 0 || typeof digest !== 'string') fail('Invalid moderation unit');
    const unit = db.prepare(`SELECT digest,change_id,approved,fingerprint,length(image) as size
      FROM task_moderation_units WHERE ${scope} AND position=?`).get(...key,position);
    if (!unit || unit.digest !== digest) fail('Moderation unit does not match the prepared material',409);
    if (action === 'image') {
      if (!Number.isSafeInteger(offset) || offset < 0 || !unit.size || offset >= unit.size) fail('Invalid moderation image range');
      const {chunk} = db.prepare(`SELECT substr(image,?,98304) AS chunk FROM task_moderation_units
        WHERE ${scope} AND position=?`).get(offset+1,...key,position);
      const bytes = Buffer.from(chunk);
      return {size:unit.size,nextOffset:offset+bytes.length,data:bytes.toString('base64')};
    }
    if (verdict === 'blocked' && categories.has(category) && !unit.approved) {
      return rejectUnit(category,unit.change_id);
    }
    if (verdict !== 'passed' || category !== undefined) fail('Invalid moderation verdict');
    return this.store.transaction(() => {
      const current = this.execution(executor,executionId);
      if (current.state !== 'running' || current.finished_at) return this.status(executor,{executionId});
      if (this.moderationPassed(executionId,stage,packageDigest)) return {status:'passed'};
      if (preview) activeModerationArtifact(db,executionId,artifact.artifactId);
      approve({...unit,position});
      return nextReview() ?? savePassed();
    });
  }
  finishModeration(executor,executionId,{category,changeId},publicationOwner) {
    return this.finish(executor,{executionId,state:'failed',error:blockedMessage(category)},{
      publicationOwner, rejectedChange:category === 'unreviewable' ? null : changeId
    });
  }
  async document(executor,{executionId,index,offset=0,length=196608} = {}) {
    if (![index,offset,length].every(Number.isSafeInteger) || index < 0 || offset < 0 || length < 1 || length > 196608) fail('Invalid document range');
    const {bytes,file} = await this.documentBytes(executor,executionId,index);
    if (offset > bytes.length) fail('Document offset exceeds size');
    const chunk = bytes.subarray(offset,offset+length);
    return {originalName:file.originalName,sha256:file.sha256,size:bytes.length,offset,nextOffset:offset+chunk.length,
      eof:offset+chunk.length===bytes.length,encoding:'base64',data:chunk.toString('base64')};
  }
  async documentBytes(executor,executionId,index) {
    const row = this.execution(executor, executionId);
    if (row.state !== 'running' || row.finished_at) fail('Execution is not running', 409);
    const members = row.base_revision === null
      ? [this.store.db.prepare('SELECT * FROM changes WHERE id=?').get(row.change_id)]
      : this.store.editionRequests(row.task_id);
    const sources = members.flatMap(change => {
      const payload=JSON.parse(change.payload);
      const files = row.base_revision === null ? payload.files : editionRequestFiles(payload);
      return files.map(file=>({change,payload,file}));
    });
    const source = sources[index];
    if (!source) fail('Document not found',404);
    const {change,payload,file} = source;
    if (!file || !/^[0-9a-f-]{36}$/.test(change.id) || typeof file.name !== 'string'
      || file.name !== path.basename(file.name) || !/^[0-9a-f-]{36}\.(pdf|doc|docx|html|png|jpg|webp)$/.test(file.name)
      || /\.(png|jpg|webp)$/.test(file.name) && file.role !== 'cover') fail('Document not found', 404);
    const root = await fs.realpath(this.dataDir);
    const folder = path.join(root, 'inbox', change.id);
    // Reject symlinked directories/files before opening private input.
    for (const directory of [path.join(root, 'inbox'), folder]) {
      if (!(await fs.lstat(directory)).isDirectory()) fail('Invalid document directory');
      if (await fs.realpath(directory) !== directory) fail('Invalid document directory');
    }
    const recordPath = path.join(folder, 'record.json');
    if (!(await fs.lstat(recordPath)).isFile()) fail('Invalid submission record');
    const record = verifyRecord(JSON.parse(await fs.readFile(recordPath, 'utf8')));
    if (record.id !== change.id || record.owner !== change.author || JSON.stringify(record.metadata) !== JSON.stringify(payload.metadata)
      || JSON.stringify(record.source) !== JSON.stringify(payload.source)
      || JSON.stringify(record.files) !== JSON.stringify(payload.files)) fail('Submission integrity check failed');
    const filename = path.join(folder, file.name);
    const handle = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 50000000) fail('Invalid document');
      bytes = await handle.readFile();
    } finally { await handle.close(); }
    if (bytes.length > 50000000) fail('Document exceeds the size limit');
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) fail('Document integrity check failed');
    if (this.execution(executor,executionId).state !== 'running') fail('Execution is not running',409);
    return {bytes,file};
  }
  finish(executor, { executionId, state, result = '', error = '' } = {}, { publication = false, publicationOwner, rejectedChange, abandonQueuedPublication = false } = {}) {
    if (!['completed','failed','cancelled'].includes(state) || typeof result !== 'string' || result.length > 32768
      || typeof error !== 'string' || error.length > 16000 || (state === 'failed' && !error.trim())
      || (state === 'completed' && (!result.trim() || error))) fail('Invalid execution result');
    const digest = crypto.createHash('sha256').update(JSON.stringify([state,result,error])).digest('hex');
    return this.store.transaction(() => {
      const row = this.execution(executor, executionId);
      if (row.finished_at) {
        if (row.finish_digest !== digest) fail('Execution already finished with another result', 409);
        return this.status(executor, { executionId });
      }
      requireNoActiveProcessing(this.store, executionId);
      if (state === 'cancelled' && this.store.db.prepare('SELECT 1 FROM task_moderation_active WHERE execution_id=?').get(executionId)) {
        fail('Moderation must stop before cancelling the task',409);
      }
      const packageRow = this.store.db.prepare('SELECT commit_id,push_state,receipt,lease_until,lease_owner,retry_at,queued_at FROM task_publications WHERE execution_id=?').get(executionId);
      if (state === 'completed' && (!publication || !packageRow?.receipt)) fail('Only ScriptaHub can complete a confirmed publication', 409);
      const abandoning = abandonQueuedPublication && packageRow?.queued_at != null && !packageRow.receipt;
      const ownsPublication = publicationOwner && packageRow?.lease_owner === publicationOwner;
      if (state !== 'completed' && packageRow && !abandoning && (packageRow.receipt
        || (packageRow.commit_id && packageRow.push_state !== 'prepared')
        || (!ownsPublication && (packageRow.retry_at !== null || packageRow.lease_until > Date.now())))) {
        fail('Publication must be reconciled before finishing the task', 409);
      }
      if (row.state === 'stop_requested' && state !== 'cancelled' && !publication) fail('Task has a pending stop request', 409);
      if (!['running','stop_requested'].includes(row.state) || (state === 'cancelled' && row.state !== 'stop_requested')) fail('Invalid task transition', 409);
      if (abandoning) {
        this.store.db.prepare('UPDATE task_publications SET retry_at=NULL,commit_id=NULL,tree_id=NULL,push_state=NULL WHERE execution_id=?')
          .run(executionId);
      }
      const time = timestamp();
      this.store.db.prepare('UPDATE tasks SET state=?,result=?,error=?,updated_at=? WHERE id=?').run(state,result,error || null,time,row.task_id);
      this.store.db.prepare('UPDATE task_executions SET finished_at=?,finish_digest=? WHERE id=?').run(time,digest,executionId);
      this.store.db.prepare('DELETE FROM task_moderation_units WHERE execution_id=?').run(executionId);
      this.store.db.prepare('DELETE FROM task_moderation_verdicts WHERE execution_id=?').run(executionId);
      clearModerationArtifact(this.store.db, executionId);
      const change = this.store.db.prepare('SELECT book_id FROM changes WHERE id=?').get(row.change_id);
      if (rejectedChange && row.base_revision !== null) {
        const rejected = this.store.db.prepare(`UPDATE changes SET state='rejected',decided_at=?,decided_by=?,decision_note=?
          WHERE id=? AND state='accepted' AND kind<>'edition-request' AND EXISTS
          (SELECT 1 FROM task_changes WHERE task_id=? AND change_id=changes.id)`)
          .run(time,'system:moderation',error,rejectedChange,row.task_id);
        if (rejected.changes) this.store.db.prepare('UPDATE tasks SET moderation_rejected=1 WHERE id=?').run(row.task_id);
      }
      if (state === 'completed' && row.kind !== 'animation') {
        this.store.db.prepare('UPDATE books SET revision=revision+1 WHERE id=?').run(change.book_id);
        this.store.cycles.rewardPublishedEdition(row.task_id,change.book_id,this.store.book(change.book_id).revision);
      }
      this.store.event(executor, `task.${state}`, change.book_id, row.change_id, row.task_id);
      return this.status(executor, { executionId });
    });
  }
  reconcileStops(report = console.error) {
    const pending = this.store.db.prepare(`SELECT e.id,e.executor_agent_id FROM task_executions e
      JOIN tasks t ON t.id=e.task_id WHERE t.state='stop_requested' AND e.finished_at IS NULL`).all();
    for (const row of pending) {
      try {
        // The stop state fences new processing, document delivery and publication admission.
        // finish checks active jobs and publication ownership atomically; an uncertain push
        // must still be reconciled by TaskPublication, never turned into a cancellation here.
        this.finish(row.executor_agent_id, {executionId:row.id,state:'cancelled',
          result:'Cancellation confirmed. Processing has stopped and no publication is pending.'});
      } catch (error) {
        if (error.status !== 409) report(`ScriptaHub cancellation ${row.id}: ${error.message}`);
      }
    }
  }
}

export function startStopWorker(service) {
  const tick = () => {
    try { service.reconcileStops(); }
    catch (error) { console.error(`ScriptaHub cancellation worker: ${error.message}`); }
  };
  const timer = setInterval(tick, 3000);
  timer.unref();
  tick();
  return () => clearInterval(timer);
}
