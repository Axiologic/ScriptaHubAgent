import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { TaskExecution } from './task-execution.mjs';
import { verifyRecord } from './record-integrity.mjs';
import { submissionFields } from './securityFirewall-scan.mjs';
import { documentDenied, exactKeys, hashDocument, loadDocumentConfig, openDocumentRequest } from './document-wire.mjs';

export const documentTool = 'scriptahub_document_operation';
const audience = 'agent:ScriptaHubAgent/scriptahubAgent';

function check(value) { if (!value) throw documentDenied(); }

function tables(store, dataDir) {
  // The protected reservation is independent of normal execution and publication.
  new TaskExecution(store, dataDir);
  store.db.exec(`CREATE TABLE IF NOT EXISTS document_assignments (
      run_id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, generation INTEGER NOT NULL,
      scope_digest TEXT NOT NULL, binding TEXT, state TEXT NOT NULL CHECK(state IN ('claimed','drafted','revoked')),
      draft TEXT, draft_digest TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS active_document_assignment ON document_assignments(submission_id)
      WHERE state<>'revoked';
    CREATE TABLE IF NOT EXISTS document_operations (
      id TEXT PRIMARY KEY, run_id TEXT NOT NULL, action TEXT NOT NULL, request_digest TEXT NOT NULL,
      UNIQUE(run_id,action));`);
}

async function sourceRecord(dataDir, id) {
  const file = path.join(dataDir, 'inbox', id, 'record.json');
  check(await fs.realpath(file) === file);
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.size <= 2 * 1024 * 1024);
    const record = verifyRecord(JSON.parse(await handle.readFile('utf8')));
    check(record.id === id && record.metadata.kind === 'book-proposal' && !record.files.length
      && !record.source && !record.metadata.targetBookId && !record.metadata.bookId && !record.metadata.values.annotations);
    return record;
  } finally { await handle.close(); }
}

function verifiedItem(db, claims, record) {
  const item = db.prepare(`SELECT t.id AS taskId,c.book_id AS bookId,c.author,c.payload,e.source_digest AS sourceDigest
    FROM document_enrollments e JOIN changes c ON c.id=e.submission_id
    JOIN tasks t ON t.change_id=c.id JOIN books b ON b.id=c.book_id
    WHERE e.submission_id=? AND e.policy_id=? AND e.graph_digest=? AND c.state='accepted'
      AND c.kind='book-proposal' AND t.kind=c.kind AND t.state='queued' AND c.author=b.owner
      AND NOT EXISTS (SELECT 1 FROM task_batch_items i WHERE i.task_id=t.id AND i.released=0)
      AND NOT EXISTS (SELECT 1 FROM task_executions x WHERE x.task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM approval_cycles a WHERE a.task_id=t.id AND a.phase<>'active')`)
    .all(claims.submissionId, claims.policyId, claims.graphDigest);
  check(item.length === 1 && item[0].author === record.owner);
  const { taskId, bookId, sourceDigest, payload } = item[0];
  const stored = JSON.parse(payload);
  check(!stored.source && !stored.files.length && hashDocument(stored.metadata) === hashDocument(record.metadata));
  const fields = submissionFields(record.metadata);
  const manifest = JSON.stringify({ fields, files: [] });
  check(Buffer.byteLength(manifest) <= 65536 && Object.values(fields).every(value => typeof value === 'string'));
  check(createHash('sha256').update(manifest).digest('hex') === sourceDigest);
  return { taskId, bookId, sourceDigest, fields };
}

function operate(db, claims, args, record) {
  const { runId, submissionId, generation, phaseId, robotId, runtimeTaskId, subject, policyId, graphDigest, action, operationId } = claims;
  const scope = hashDocument({ runId, submissionId, generation, phaseId, robotId, runtimeTaskId, subject, policyId, graphDigest });
  const request = hashDocument([scope, action, claims.argsDigest]);
  const prior = db.prepare('SELECT * FROM document_assignments WHERE run_id=?').get(runId);
  check(!prior || prior.scope_digest === scope);
  const operationAction = action === 'revoke' && exactKeys(args, ['receiptVersion']) && args.receiptVersion === 2 ? 'revoke-v2' : action;
  const replay = db.prepare('SELECT * FROM document_operations WHERE id=? OR (run_id=? AND action=?)').all(operationId, runId, operationAction);
  check(!replay.length || (replay.length === 1 && replay[0].id === operationId && replay[0].request_digest === request));
  if (!replay.length) db.prepare('INSERT INTO document_operations VALUES(?,?,?,?)').run(operationId, runId, operationAction, request);
  if (action === 'revoke') {
    const v2 = exactKeys(args, ['receiptVersion']) && args.receiptVersion === 2;
    check(v2 || exactKeys(args, []));
    db.prepare(`INSERT INTO document_assignments(run_id,submission_id,generation,scope_digest,state)
      VALUES(?,?,?,?,'revoked') ON CONFLICT(run_id) DO UPDATE SET state='revoked'`).run(runId, submissionId, generation, scope);
    if (!v2) return { revoked: true };
    const stored = db.prepare('SELECT draft_digest FROM document_assignments WHERE run_id=?').get(runId);
    return stored.draft_digest ? { receiptVersion: 2, disposition: 'committed', draftDigest: stored.draft_digest }
      : { receiptVersion: 2, disposition: 'cancelled' };
  }
  check(!prior || prior.state !== 'revoked');
  const { taskId, bookId, sourceDigest, fields } = verifiedItem(db, claims, record);
  if (!prior) {
    check(action === 'claim' && exactKeys(args, []));
    check(!db.prepare('SELECT 1 FROM document_assignments WHERE submission_id=? AND draft_digest IS NOT NULL').get(submissionId));
    const previous = db.prepare('SELECT max(generation) AS generation FROM document_assignments WHERE submission_id=?').get(submissionId);
    check(generation === (previous.generation ?? 0) + 1);
    // A replacement assignment keeps the original service execution and source.
    // The generation and signed run identity change after both revocations succeed.
    const original = db.prepare(`SELECT binding FROM document_assignments
      WHERE submission_id=? AND binding IS NOT NULL ORDER BY generation DESC LIMIT 1`).get(submissionId);
    const binding = original ? JSON.parse(original.binding) : { taskId, bookId, executionId: randomUUID(), sourceDigest };
    check(binding.taskId === taskId && binding.bookId === bookId && binding.sourceDigest === sourceDigest);
    db.prepare(`INSERT INTO document_assignments(run_id,submission_id,generation,scope_digest,binding,state)
      VALUES(?,?,?,?,?,'claimed')`).run(runId, submissionId, generation, scope, JSON.stringify(binding));
    return binding;
  }
  const binding = JSON.parse(prior.binding);
  check(binding.taskId === taskId && binding.bookId === bookId && binding.sourceDigest === sourceDigest);
  if (action === 'claim') {
    check(exactKeys(args, []));
    return prior.state === 'drafted' ? { ...binding, draftDigest: prior.draft_digest } : binding;
  }
  check(hashDocument(args.binding) === hashDocument(binding));
  if (action === 'read') {
    check(exactKeys(args, ['binding']) && prior.state === 'claimed');
    return { fields };
  }
  check(action === 'storeDraft' && exactKeys(args, ['binding','draft'])
    && typeof args.draft === 'string' && args.draft.trim() && Buffer.byteLength(args.draft) <= 65536);
  const draftDigest = hashDocument(args.draft);
  if (prior.state === 'drafted') check(prior.draft_digest === draftDigest);
  else db.prepare("UPDATE document_assignments SET state='drafted',draft=?,draft_digest=? WHERE run_id=?")
    .run(args.draft, draftDigest, runId);
  return { draftDigest };
}

export async function runDocumentOperation({ store, dataDir, subject, input, now = Date.now }) {
  const configFile = path.join(dataDir, 'server-state', 'document-reader.json');
  const config = await loadDocumentConfig(configFile);
  const grant = openDocumentRequest(input, { config, subject, audience, tool: documentTool, now: now() });
  const { claims, args } = grant;
  const revoke = claims.action === 'revoke';
  check(revoke || (Array.isArray(config.submissionIds) && config.submissionIds.includes(claims.submissionId)));
  const record = revoke ? null : await sourceRecord(dataDir, claims.submissionId);
  const current = await loadDocumentConfig(configFile);
  tables(store, dataDir);
  return store.transaction(() => {
    grant.assertCurrent(current, now());
    const result = operate(store.db, claims, args, record);
    grant.assertCurrent(current, now());
    return grant.respond(result);
  });
}
