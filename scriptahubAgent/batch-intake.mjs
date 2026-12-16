import { pendingBookScanIds, processQuarantine } from './submission-quarantine.mjs';
import { loadPointsPolicy } from './points-policy.mjs';

export function createBatchIntakeTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS task_batch_intake_recheck (
    batch_id TEXT PRIMARY KEY REFERENCES task_batches(id),
    submissions TEXT NOT NULL, finished INTEGER NOT NULL DEFAULT 0
  )`);
}

export async function recheckBatchIntake(service, executor, {batchId, taskType}, {
  list = pendingBookScanIds,
  inspect = processQuarantine,
  policy = loadPointsPolicy,
} = {}) {
  const {store, dataDir} = service;
  const {db} = store;
  const args = {batchId, taskType};
  const batch = service.batch(executor,batchId);
  if (taskType !== 'add-book' || batch.task_type !== taskType) throw Object.assign(Error('Invalid batch intake recheck'), {status:409});
  const read = db.prepare('SELECT * FROM task_batch_intake_recheck WHERE batch_id=?');
  const eligible = snapshot => !snapshot.closed && snapshot.items.every(item =>
    item.released || item.deferredExecutionId || ['completed','failed','cancelled'].includes(item.state));
  const existing = service.snapshot(executor,args);
  if (!eligible(existing) || read.get(batchId)?.finished) return existing;

  // Persist the candidate set before admitting anything. A retry can recover a
  // task that was admitted just before the coordinator lost the response.
  if (!read.get(batchId)) {
    const candidates = await list(dataDir, Date.parse(batch.created_at));
    db.prepare('INSERT OR IGNORE INTO task_batch_intake_recheck(batch_id,submissions) VALUES(?,?)')
      .run(batchId,JSON.stringify(candidates));
  }
  const submissionIds = JSON.parse(read.get(batchId).submissions);
  if (submissionIds.length) {
    await inspect({dataDir,store,policy:await policy(dataDir),queue:'add-books',inspect:true,submissionIds});
  }

  store.transaction(() => {
    if (read.get(batchId).finished || service.batch(executor,batchId).closed_at) return;
    const queued = db.prepare(`SELECT t.id FROM tasks t JOIN changes c ON c.id=t.change_id
      WHERE t.change_id=? AND t.state='queued' AND c.state='accepted' AND t.kind IN ('manuscript','book-proposal','fork')
      AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id))
      AND NOT EXISTS (SELECT 1 FROM approval_cycles ac WHERE ac.task_id=t.id AND ac.phase<>'active')
      AND NOT EXISTS (SELECT 1 FROM task_batch_items i WHERE i.task_id=t.id AND (i.released=0 OR i.batch_id=?))
      ORDER BY t.created_at,t.rowid`);
    const append = db.prepare(`INSERT INTO task_batch_items(batch_id,task_id,position)
      SELECT ?,?,COALESCE(MAX(position),-1)+1 FROM task_batch_items WHERE batch_id=?`);
    for (const id of submissionIds) for (const task of queued.all(id,batchId)) append.run(batchId,task.id,batchId);
    db.prepare('UPDATE task_batch_intake_recheck SET finished=1 WHERE batch_id=?').run(batchId);
  });
  return service.snapshot(executor,args);
}
