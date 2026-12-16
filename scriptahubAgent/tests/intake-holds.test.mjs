import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DashboardStore } from '../dashboard-store.mjs';
import { TaskExecution } from '../task-execution.mjs';
import { TaskPublication } from '../task-publication.mjs';
import { randomUUID } from 'node:crypto';

test('startup imports every historical private ID and retains holds across restarts', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'intake-holds-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const db = new DatabaseSync(path.join(root, 'dashboard.sqlite'));
  for (const [index, table] of ['document_reservations', 'document_enrollments', 'reader_jobs', 'document_assignments'].entries()) {
    db.exec(`CREATE TABLE ${table} (submission_id TEXT); INSERT INTO ${table} VALUES ('private-${index}')`);
  }
  db.close();
  let store = new DashboardStore(root);
  assert.deepEqual(store.db.prepare('SELECT submission_id FROM intake_holds ORDER BY submission_id').all().map(row => row.submission_id),
    ['private-0', 'private-1', 'private-2', 'private-3']);
  store.db.exec('DROP TABLE document_assignments; DROP TABLE reader_jobs');
  store.close();
  store = new DashboardStore(root);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM intake_holds').get().n, 4);
  store.close();
});

test('startup rejects malformed historical IDs instead of dropping exclusion', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'intake-holds-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const db = new DatabaseSync(path.join(root, 'dashboard.sqlite'));
  db.exec('CREATE TABLE reader_jobs (submission_id TEXT); INSERT INTO reader_jobs VALUES (NULL)');
  db.close();
  assert.throws(() => new DashboardStore(root), /Invalid legacy reader_jobs submission ID/);
});

test('imported holds block existing execution, batch, publication and retry after restart', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'intake-holds-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let store = new DashboardStore(root), service = new TaskExecution(store, root);
  const record = {id: randomUUID(), owner:'user:owner', createdAt:new Date().toISOString(),
    metadata:{kind:'book-proposal',values:{description:'Private draft'}},files:[]};
  store.submit(record);
  const task = service.claim('agent:test/processor',{runId:'private',taskType:'book-proposal'}).task;
  store.db.prepare('INSERT INTO task_publications(execution_id,manifest,digest,queued_at) VALUES(?,?,?,?)').run(task.executionId,'{}','digest',1);
  store.db.exec('CREATE TABLE reader_jobs (submission_id TEXT NOT NULL)');
  store.db.prepare('INSERT INTO reader_jobs VALUES(?)').run(record.id);
  store.close();
  store = new DashboardStore(root); service = new TaskExecution(store, root);
  const publisher = new TaskPublication(service, {workspaceRoot:root});
  assert.throws(() => store.submit(record), /Submission unavailable/);
  assert.throws(() => service.execution('agent:test/processor',task.executionId), /Execution not found/);
  assert.throws(() => service.claim('agent:test/processor',{runId:'private',taskType:'book-proposal'}), /Execution not found/);
  assert.deepEqual(service.snapshot('agent:test/processor',{batchId:'later',taskType:'book-proposal'}).taskIds, []);
  assert.deepEqual(publisher.listQueued('agent:test/processor').executions, []);
  store.close();
});

test('a held secondary task member blocks execution and queued publication', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'intake-holds-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const store = new DashboardStore(root), service = new TaskExecution(store, root);
  t.after(() => store.close());
  const make = () => ({id:randomUUID(),owner:'user:owner',createdAt:new Date().toISOString(),
    metadata:{kind:'book-proposal',values:{description:'A proposal'}},files:[]});
  const first = make(), second = make();
  store.submit(first); store.submit(second);
  const task = service.claim('agent:test/processor',{runId:'member',taskType:'book-proposal',taskId:first.id}).task;
  const change = store.db.prepare('SELECT * FROM changes WHERE id=?').get(second.id);
  store.db.prepare('INSERT INTO task_changes VALUES(?,?,?,?)').run(first.id,second.id,1,JSON.stringify(change));
  store.db.prepare('INSERT INTO task_publications(execution_id,manifest,digest,queued_at) VALUES(?,?,?,?)').run(task.executionId,'{}','digest',1);
  store.db.prepare('INSERT INTO intake_holds VALUES(?)').run(second.id);
  const publisher = new TaskPublication(service, {workspaceRoot:root});
  assert.throws(() => service.execution('agent:test/processor',task.executionId), /Execution not found/);
  assert.deepEqual(publisher.queueRows('agent:test/processor'), []);
});
