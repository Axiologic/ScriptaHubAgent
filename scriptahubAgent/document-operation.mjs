import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from './file-lock.mjs';
import { extractManuscript } from './manuscript-extract.mjs';
import { manuscriptSource } from './document-enrollment.mjs';
import { TaskExecution } from './task-execution.mjs';
import { verifyRecord } from './record-integrity.mjs';
import { submissionFields } from './securityFirewall-scan.mjs';
import { documentDenied, exactKeys, hashDocument, loadDocumentConfig, manuscriptGraphDigest, manuscriptLimits,
  openDocumentRequest, validManuscriptFields, validManuscriptPart } from './document-wire.mjs';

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
      UNIQUE(run_id,action));
    CREATE TABLE IF NOT EXISTS document_parts (run_id TEXT NOT NULL, part_index INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(run_id,part_index));`);
}

async function sourceRecord(dataDir, id) {
  const file = path.join(dataDir, 'inbox', id, 'record.json');
  check(await fs.realpath(file) === file);
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.size <= 2 * 1024 * 1024);
    const bytes = Buffer.alloc(stat.size + 1); let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    check(offset === stat.size);
    const record = verifyRecord(JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes.subarray(0, offset))));
    check(record.id === id);
    return record;
  } finally { await handle.close(); }
}

function verifiedItem(db, claims, record, manuscript) {
  const item = db.prepare(`SELECT t.id AS taskId,c.book_id AS bookId,c.author,c.payload,e.source_digest AS sourceDigest
    FROM document_enrollments e JOIN changes c ON c.id=e.submission_id
    JOIN tasks t ON t.change_id=c.id JOIN books b ON b.id=c.book_id
    WHERE e.submission_id=? AND e.policy_id=? AND e.graph_digest=? AND c.state='accepted'
      AND c.kind=? AND t.kind=c.kind
      AND (c.kind='book-proposal' OR EXISTS (
        SELECT 1 FROM document_reservations r WHERE r.submission_id=e.submission_id
          AND r.source_digest=e.source_digest AND r.policy_id=e.policy_id AND r.graph_digest=e.graph_digest))
      AND t.state='queued' AND c.author=b.owner
      AND NOT EXISTS (SELECT 1 FROM task_batch_items i WHERE i.task_id=t.id AND i.released=0)
      AND NOT EXISTS (SELECT 1 FROM task_executions x WHERE x.task_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM approval_cycles a WHERE a.task_id=t.id AND a.phase<>'active')`)
    .all(claims.submissionId, claims.policyId, claims.graphDigest, manuscript ? 'manuscript' : 'book-proposal');
  check(item.length === 1 && item[0].author === record.owner);
  const { taskId, bookId, sourceDigest, payload } = item[0];
  const stored = JSON.parse(payload);
  check(!stored.source && hashDocument(stored.files) === hashDocument(record.files) && hashDocument(stored.metadata) === hashDocument(record.metadata));
  if (manuscript) {
    check(manuscript.digest === sourceDigest);
    return { taskId, bookId, sourceDigest, fields: manuscript.fields };
  }
  check(record.metadata.kind === 'book-proposal' && !record.files.length && !record.source && !record.metadata.targetBookId && !record.metadata.bookId && !record.metadata.values.annotations);
  const fields = submissionFields(record.metadata);
  const manifest = JSON.stringify({ fields, files: [] });
  check(Buffer.byteLength(manifest) <= 65536 && Object.values(fields).every(value => typeof value === 'string'));
  check(createHash('sha256').update(manifest).digest('hex') === sourceDigest);
  return { taskId, bookId, sourceDigest, fields };
}

function operate(db, claims, args, record, manuscript, extracted) {
  const { runId, submissionId, generation, phaseId, robotId, runtimeTaskId, subject, policyId, graphDigest, action, operationId } = claims;
  const scope = hashDocument({ runId, submissionId, generation, phaseId, robotId, runtimeTaskId, subject, policyId, graphDigest });
  const request = hashDocument([scope, action, claims.argsDigest]);
  const prior = db.prepare('SELECT * FROM document_assignments WHERE run_id=?').get(runId);
  check(!prior || prior.scope_digest === scope);
  const operationAction = action === 'readPart' ? `readPart:${args.index}` : action === 'revoke' && exactKeys(args, ['receiptVersion']) && args.receiptVersion === 2 ? 'revoke-v2' : action;
  const replay = db.prepare('SELECT * FROM document_operations WHERE id=? OR (run_id=? AND action=?)').all(operationId, runId, operationAction);
  check(!replay.length || (replay.length === 1 && replay[0].id === operationId && replay[0].request_digest === request));
  if (!replay.length) db.prepare('INSERT INTO document_operations VALUES(?,?,?,?)').run(operationId, runId, operationAction, request);
  if (action === 'revoke') {
    const v2 = exactKeys(args, ['receiptVersion']) && args.receiptVersion === 2;
    check(v2 || exactKeys(args, []));
    db.prepare(`INSERT INTO document_assignments(run_id,submission_id,generation,scope_digest,state)
      VALUES(?,?,?,?,'revoked') ON CONFLICT(run_id) DO UPDATE SET state='revoked'`).run(runId, submissionId, generation, scope);
    db.prepare('DELETE FROM document_parts WHERE run_id=?').run(runId);
    if (!v2) return { revoked: true };
    const stored = db.prepare('SELECT draft_digest FROM document_assignments WHERE run_id=?').get(runId);
    return stored.draft_digest ? { receiptVersion: 2, disposition: 'committed', draftDigest: stored.draft_digest }
      : { receiptVersion: 2, disposition: 'cancelled' };
  }
  check(!prior || prior.state !== 'revoked');
  const { taskId, bookId, sourceDigest, fields } = verifiedItem(db, claims, record, manuscript);
  if (!prior) {
    check(action === 'claim' && exactKeys(args, []));
    check(!db.prepare('SELECT 1 FROM document_assignments WHERE submission_id=? AND draft_digest IS NOT NULL').get(submissionId));
    const previous = db.prepare('SELECT max(generation) AS generation FROM document_assignments WHERE submission_id=?').get(submissionId);
    check(generation === (previous.generation ?? 0) + 1);
    // A replacement assignment keeps the original service execution and source.
    // The generation and signed run identity change after both revocations succeed.
    const original = db.prepare(`SELECT binding FROM document_assignments
      WHERE submission_id=? AND binding IS NOT NULL ORDER BY generation DESC LIMIT 1`).get(submissionId);
    const binding = original ? JSON.parse(original.binding) : {
      taskId, bookId, executionId: randomUUID(), sourceDigest,
      ...(manuscript && { kind: 'manuscript', fieldsDigest: hashDocument(fields), partDigests: extracted.map(hashDocument) }),
    };
    if (manuscript) {
      check(validManuscriptFields(binding, fields) && binding.partDigests.length === extracted.length
        && extracted.every((text, index) => validManuscriptPart(binding, index, text)));
    }
    check(binding.taskId === taskId && binding.bookId === bookId && binding.sourceDigest === sourceDigest);
    db.prepare(`INSERT INTO document_assignments(run_id,submission_id,generation,scope_digest,binding,state)
      VALUES(?,?,?,?,?,'claimed')`).run(runId, submissionId, generation, scope, JSON.stringify(binding));
    if (manuscript) {
      const insert = db.prepare('INSERT INTO document_parts VALUES(?,?,?)');
      extracted.forEach((text, index) => insert.run(runId, index, text));
    }
    return binding;
  }
  const binding = JSON.parse(prior.binding);
  check(binding.taskId === taskId && binding.bookId === bookId && binding.sourceDigest === sourceDigest);
  check(manuscript ? validManuscriptFields(binding, fields) : !binding.kind);
  if (action === 'claim') {
    check(exactKeys(args, []));
    return prior.state === 'drafted' ? { ...binding, draftDigest: prior.draft_digest } : binding;
  }
  check(hashDocument(args.binding) === hashDocument(binding));
  if (action === 'readPart') {
    check(manuscript && exactKeys(args, ['binding','index']) && prior.state === 'claimed' && Number.isSafeInteger(args.index) && args.index >= 0 && args.index < binding.partDigests.length);
    if (args.index > 0) check(db.prepare('SELECT 1 FROM document_operations WHERE run_id=? AND action=?').get(runId, `readPart:${args.index - 1}`));
    const part = db.prepare('SELECT text FROM document_parts WHERE run_id=? AND part_index=?').get(runId,args.index);
    check(part && validManuscriptPart(binding, args.index, part.text));
    return { text: part.text, fields };
  }
  if (action === 'read') {
    check(!manuscript);
    check(exactKeys(args, ['binding']) && prior.state === 'claimed');
    return { fields };
  }
  if (manuscript && action === 'storeDraft') {
    const read = db.prepare('SELECT 1 FROM document_operations WHERE run_id=? AND action=?');
    for (let i = 0; i < binding.partDigests.length; i++) check(read.get(runId, `readPart:${i}`));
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
  tables(store, dataDir);
  let manuscript = null, extracted = null;
  if (!revoke && claims.graphDigest === manuscriptGraphDigest) {
    const directory = path.join(dataDir, 'inbox', claims.submissionId);
    grant.assertCurrent(await loadDocumentConfig(configFile), now());
    manuscript = await manuscriptSource(record, directory);
    verifiedItem(store.db, claims, record, manuscript);
    if (claims.action === 'claim' && !store.db.prepare('SELECT 1 FROM document_assignments WHERE run_id=?').get(claims.runId)) {
      check(exactKeys(args, []));
      check(!store.db.prepare("SELECT 1 FROM document_assignments WHERE submission_id=? AND (state<>'revoked' OR draft_digest IS NOT NULL)").get(claims.submissionId));
      const previous = store.db.prepare('SELECT max(generation) AS generation FROM document_assignments WHERE submission_id=?').get(claims.submissionId);
      check(claims.generation === (previous.generation ?? 0) + 1);
      check(!store.db.prepare('SELECT 1 FROM document_operations WHERE id=?').get(claims.operationId));
      extracted = await extractSources(directory, record, manuscript);
      const freshRecord = await sourceRecord(dataDir, claims.submissionId);
      check(hashDocument(freshRecord) === hashDocument(record));
      manuscript = await manuscriptSource(freshRecord, directory);
      check(manuscript.digest === verifiedItem(store.db, claims, record, manuscript).sourceDigest);
    }
    await verifyFiles(directory, record, manuscript);
  }
  const current = await loadDocumentConfig(configFile);
  return store.transaction(() => {
    grant.assertCurrent(current, now());
    const result = operate(store.db, claims, args, record, manuscript, extracted);
    grant.assertCurrent(current, now());
    return grant.respond(result);
  });
}

async function verifyFiles(directory, record, manifest, consume) {
  check(record.files.length === manifest.files.length);
  for (const [index, file] of record.files.entries()) {
    check(path.basename(file.name) === file.name);
    const target = path.join(directory, file.name);
    check(await fs.realpath(target) === target);
    const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      check(stat.isFile() && stat.size === manifest.files[index].size);
      const hash = createHash('sha256');
      const copy = consume && file.role !== 'cover' ? Buffer.alloc(stat.size) : null;
      let size = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false, end: stat.size })) {
        check(size + chunk.length <= stat.size);
        hash.update(chunk);
        copy?.set(chunk, size);
        size += chunk.length;
      }
      check(size === stat.size && hash.digest('hex') === file.sha256);
      if (copy) await consume(copy, manifest.files[index].format, index);
    } finally { await handle.close(); }
  }
}

async function extractSources(directory, record, manifest) {
  const lockPath = path.join(path.dirname(path.dirname(directory)), 'server-state', 'manuscript-extract.lock');
  const result = await withFileLock(lockPath, async () => {
    const deadline = Date.now() + 20000;
    let text = '';
    await verifyFiles(directory, record, manifest, async (bytes, format, index) => {
      const remaining = deadline - Date.now();
      check(remaining > 0);
      text += `\n--- Document ${index + 1} ---\n` + await extractManuscript(bytes, format, { timeout: remaining });
      check(Buffer.byteLength(text) <= manuscriptLimits.text);
    });
    const parts = []; let part = '', size = 0;
    for (const char of text) {
      const n = Buffer.byteLength(char);
      if (size + n > manuscriptLimits.part) { parts.push(part); part = ''; size = 0; }
      part += char; size += n;
    }
    if (part) parts.push(part);
    check(parts.length > 0 && parts.length <= manuscriptLimits.parts);
    return parts;
  });
  check(result);
  return result;
}
