import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { createActivityOutbox, handleActivity, queueActivity, startActivityDelivery } from '../activity-notifications.mjs';

async function api(action, body, verifyUser) {
  const calls = [];
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  req.method = body === undefined ? 'GET' : 'POST';
  const res = { writeHead(code) { this.status = code; }, end(text) { this.body = JSON.parse(text); } };
  await handleActivity({ req, res, url: new URL('http://localhost/api/notifications?action=' + action),
    verifyUser, request: async input => { calls.push(input); return { unread: 0 }; } });
  return { res,calls };
}

test('notification routes use the authenticated recipient and expose no publish operation', async () => {
  const auth = async () => ({id:'user:active'});
  const read = await api('read',{id:'notice',userId:'user:other'},auth);
  assert.deepEqual(read.calls,[{action:'read',userId:'user:active',id:'notice'}]);
  assert.equal((await api('list',undefined,async () => null)).res.status,401);
  assert.equal((await api('publish',{title:'forged'},auth)).res.status,400);
  assert.equal((await api('read',{id:''},auth)).res.status,400);
  const href = 'account/dashboard.html?tab=books&book=bk-example';
  const target = await api('read-target',{href,userId:'user:other'},auth);
  assert.deepEqual(target.calls,[{action:'read-target',userId:'user:active',href}]);
  const invalid = await api('read-target',{},auth);
  assert.equal(invalid.res.status,400);
  assert.deepEqual(invalid.calls,[]);
});

test('outbox publication preserves one event per operation and records the agent receipt', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    createActivityOutbox(db);
    const event = {key:'task:abc',user:'user:active',title:'Published',book:'bk-example'};
    queueActivity(db,event);
    queueActivity(db,event);
    const calls = [];
    const stop = startActivityDelivery(() => ({db}),{publish:async input => {calls.push(input); return {id:'notice'};}});
    await stop();
    assert.equal(calls.length,1);
    assert.equal(calls[0].href,'account/dashboard.html?tab=books&book=bk-example');
    assert.ok(db.prepare('SELECT sent FROM activity_outbox').get().sent);
  } finally { db.close(); }
});
