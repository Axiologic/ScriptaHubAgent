import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { createActivityOutbox, handleActivity, queueActivity, queueDashboardEvent, startActivityDelivery } from '../activity-notifications.mjs';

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
    queueDashboardEvent(db, {action:'change.accepted',change:'accepted',eventId:1});
    queueDashboardEvent(db, {action:'change.proposed',change:'proposed',eventId:2});
    queueActivity(db,{key:'received:old',user:'user:active',title:'Contribution received'});
    queueActivity(db,{key:'intake:old:review',user:'user:active',title:'Your submission is awaiting review'});
    const calls = [];
    const stop = startActivityDelivery(() => ({db}),{publish:async input => {calls.push(input); return {id:'notice'};}});
    await stop();
    assert.equal(calls.length,1);
    assert.equal(calls[0].href,'account/dashboard.html?tab=books&book=bk-example');
    assert.ok(db.prepare('SELECT sent FROM activity_outbox').get().sent);
  } finally { db.close(); }
});

test('intake review alerts reach administrators and rejection also reaches the requester', async t => {
  const { queueIntakeNotifications, safetyHref } = await import('../intake-notifications.mjs');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  createActivityOutbox(db);
  const record = { id: 'submission', owner: 'user:author', metadata: {kind: 'manuscript'} };
  const notices = new Map();
  let outage = true;
  const publish = async input => {
    if (outage && input.userId === 'user:b') throw Error('Offline');
    notices.set(input.userId + input.key, input);
  };
  const deliver = async () => {
    const stop = startActivityDelivery(() => ({db}), {publish, report: () => {},
      getAdmins: async () => ({userIds: ['a','b']})});
    await stop();
  };
  const decision = {state:'review', findings:[{reason:'graphic_violence',fileName:'private.pdf'}]};
  queueIntakeNotifications(db, record, decision);
  queueIntakeNotifications(db, record, decision);
  await deliver();
  assert.equal(notices.size,1);
  outage = false;
  db.exec('UPDATE activity_outbox SET retry=0');
  await deliver();
  assert.equal(notices.size,2);
  for (const notice of notices.values()) {
    assert.match(notice.title,/review/);
    assert.doesNotMatch(JSON.stringify(notice),/private.pdf/);
    assert.equal(notice.i18n.key,'manuscriptReview');
    assert.equal(notice.href, safetyHref);
  }
  queueIntakeNotifications(db, record, {state:'rejected', findings:[{reason:'declined-by-reviewer'}]});
  await deliver();
  assert.equal(notices.size,5);
  assert.equal([...notices.values()].filter(item => item.title.includes('rejected')).length,3);
  assert.deepEqual([...notices.values()].filter(item => item.userId === record.owner).map(item => item.title),
    ['Your submission was rejected']);
});

test('a rejection supersedes an undelivered review notice', async t => {
  const { queueIntakeNotifications } = await import('../intake-notifications.mjs');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  createActivityOutbox(db);
  const record = { id: 'submission', owner: 'user:author', metadata: { kind: 'manuscript' } };
  queueIntakeNotifications(db, record, { state: 'review', findings: [{ reason: 'graphic_violence' }] });
  await startActivityDelivery(() => ({ db }), {
    publish: async () => { throw Error('Offline'); },
    getAdmins: async () => ({ userIds: ['admin'] }),
    report: () => {},
  })();
  queueIntakeNotifications(db, record, { state: 'rejected', findings: [{ reason: 'declined-by-reviewer' }] });
  db.exec('UPDATE activity_outbox SET retry=0');
  const delivered = [];
  await startActivityDelivery(() => ({ db }), {
    publish: async input => delivered.push(input),
    getAdmins: async () => ({ userIds: ['admin'] }),
  })();
  assert.deepEqual(delivered.map(item => item.userId), ['user:author', 'user:admin']);
  assert.ok(delivered.every(item => item.title.includes('rejected')));
});
