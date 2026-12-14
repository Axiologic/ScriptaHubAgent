import { adminAudience, publishAdminActivity } from './intake-notifications.mjs';
import { callAgent } from './identity.mjs';
import { readBody } from './submissions.mjs';

const dashboard = 'account/dashboard.html';
const notify = input => callAgent('notificationAgent', 'notifications_operation', input, { timeoutMs: 10000 });

export function createActivityOutbox(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS activity_outbox (
    key TEXT PRIMARY KEY, user TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL,
    href TEXT NOT NULL, sent INTEGER, retry INTEGER NOT NULL DEFAULT 0
  ); CREATE INDEX IF NOT EXISTS activity_pending ON activity_outbox(retry) WHERE sent IS NULL;`);
}

export function queueActivity(db, { key, user, title, message = title, tab = 'books', book }) {
  if (!user?.startsWith('user:')) return;
  const query = new URLSearchParams({tab});
  if (book) query.set('book',book);
  db.prepare('INSERT OR IGNORE INTO activity_outbox(key,user,title,message,href) VALUES(?,?,?,?,?)')
    .run(key,user,title,message,dashboard + '?' + query);
}

const taskTitles = {
  'task.completed': 'Your book update was published',
  'task.failed': 'Your book request could not be completed',
  'task.cancelled': 'Your book request was cancelled',
};

export function queueDashboardEvent(db, { actor, action, change, task, book, subjectUser, eventId }) {
  if (taskTitles[action]) {
    const entry = db.prepare('SELECT kind FROM tasks WHERE id=?').get(task);
    const requester = db.prepare("SELECT actor FROM events WHERE task_id=? AND action='edition.submitted' ORDER BY id LIMIT 1").get(task)?.actor
      || db.prepare('SELECT author FROM changes WHERE id=?').get(change)?.author;
    const title = action === 'task.completed' && entry?.kind === 'animation'
      ? 'Your animation is ready' : taskTitles[action];
    queueActivity(db, { key: 'activity:' + eventId, user: requester, title,
      message: db.prepare('SELECT title FROM books WHERE id=?').get(book)?.title || title, book });
  } else if (action === 'access.granted') {
    queueActivity(db, { key: 'activity:' + eventId, user: subjectUser, title: 'You were added as a book collaborator',
      message: db.prepare('SELECT title FROM books WHERE id=?').get(book)?.title || 'Open My Books to see your books.', tab: 'books', book });
  } else if (change && ['change.accepted','change.proposed'].includes(action)) {
    const entry = db.prepare('SELECT author,created_at,decided_at FROM changes WHERE id=?').get(change);
    if (actor === entry?.author && (action === 'change.proposed' || entry.created_at === entry.decided_at
      || !db.prepare("SELECT 1 FROM events WHERE change_id=? AND action='change.proposed'").get(change))) {
      queueActivity(db, { key: 'received:' + change, user: actor, title: 'Contribution received' });
    }
  }
}

const activeAdmins = () => callAgent('userPersistoAgent', 'userpersisto_active_admin_ids', {});

export function startActivityDelivery(getStore, { publish = notify, report = console.error, getAdmins = activeAdmins } = {}) {
  let running;
  async function sweep() {
    const db = getStore().db;
    const pending = db.prepare('SELECT * FROM activity_outbox WHERE sent IS NULL AND retry<=? ORDER BY rowid LIMIT 20').all(Date.now());
    let admins;
    const recipients = () => admins ??= getAdmins();
    const stillPending = db.prepare('SELECT 1 FROM activity_outbox WHERE key=? AND sent IS NULL');
    for (const item of pending) {
      if (!stillPending.get(item.key)) continue;
      try {
        if (item.user === adminAudience) await publishAdminActivity(db, item, publish, recipients);
        else await publish({ action: 'publish', key: item.key, userId: item.user, title: item.title, message: item.message, href: item.href });
        db.prepare('UPDATE activity_outbox SET sent=? WHERE key=?').run(Date.now(),item.key);
      } catch {
        db.prepare('UPDATE activity_outbox SET retry=? WHERE key=?').run(Date.now()+60_000,item.key);
        report('Activity notification delivery will be retried');
      }
    }
  }
  function tick() {
    running ??= sweep().catch(() => report('Activity notification worker unavailable')).finally(() => { running = undefined; });
  }
  const timer = setInterval(tick, 5000);
  timer.unref();
  tick();
  return () => { clearInterval(timer); return running; };
}

const readActions = new Set(['summary','list','key']);
const writeActions = new Set(['read','read-target','device-status','subscribe','unsubscribe']);

export async function handleActivity({ req, res, url, verifyUser, request = notify }) {
  function send(status, data) {
    res.writeHead(status, {'content-type':'application/json','cache-control':'private, no-store'});
    res.end(JSON.stringify(data));
  }
  const action = url.searchParams.get('action');
  if (!(req.method === 'GET' && readActions.has(action)) && !(req.method === 'POST' && writeActions.has(action))) {
    send(400,{error:'Invalid notification request'});
    return;
  }
  const body = req.method === 'POST' ? await readBody(req, 8192) : Buffer.alloc(0);
  const user = await verifyUser(req,url,body);
  if (!user) { send(401,{error:'Sign in to see notifications'}); return; }
  let input;
  try { input = body.length ? JSON.parse(body.toString('utf8')) : {}; }
  catch { send(400,{error:'Invalid notification request'}); return; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) { send(400,{error:'Invalid notification request'}); return; }
  const parameters = { action, userId: user.id };
  if (action === 'read' && Object.hasOwn(input,'id')) {
    if (typeof input.id !== 'string' || !input.id) { send(400,{error:'Invalid notification ID'}); return; }
    parameters.id = input.id;
  }
  if (action === 'read-target') {
    if (typeof input.href !== 'string' || !input.href.trim()) { send(400,{error:'Invalid notification target'}); return; }
    parameters.href = input.href;
  }
  if (['subscribe','unsubscribe'].includes(action)) parameters.endpoint = input.endpoint;
  if (action === 'device-status') parameters.fingerprint = input.fingerprint;
  if (action === 'subscribe') {
    parameters.keys = input.keys;
    // RFC VAPID contact for the application. Loopback is not a public contact.
    parameters.contact = 'https://scriptahub.com';
  }
  try { send(200, await request(parameters)); }
  catch (error) {
    send(error.status === 400 ? 400 : 503,{error: error.status === 400 ? 'Invalid notification request' : 'Notifications are temporarily unavailable'});
  }
}
