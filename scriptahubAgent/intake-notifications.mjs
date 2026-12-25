import { notice, reviewParams } from './site/assets/i18n/notice.js';

export const adminAudience = 'role:admin';
export const safetyHref = 'account/dashboard.html?tab=admin&section=inputGuard';

export function discardPendingIntakeReview(db, id) {
  const key = 'intake:' + id + ':review';
  db.prepare('DELETE FROM activity_outbox WHERE sent IS NULL AND key IN (?, ?)').run(key, key + ':admins');
}

// Only controlled labels enter the outbox. The quarantined text and filenames stay out of push messages.
export function queueIntakeNotifications(db, record, decision) {
  const { id, owner, metadata } = record;
  const rejected = decision.state === 'rejected';
  const key = 'intake:' + id + ':' + decision.state;
  const kind = metadata.kind === 'manuscript' ? 'manuscript' : metadata.kind === 'book-proposal' ? 'proposal' : 'submission';
  const declined = decision.findings.some(item => item.reason === 'declined-by-reviewer');
  const params = reviewParams(decision.findings);
  const queue = db.prepare('INSERT OR IGNORE INTO activity_outbox(key,user,title,message,href,i18n) VALUES (?,?,?,?,?,?)');
  function send(id, user, type, href) {
    const { title, message, i18n } = notice(type, params);
    queue.run(id, user, title, message, href, JSON.stringify(i18n));
  }
  if (rejected) {
    discardPendingIntakeReview(db, id);
    send(key, owner, 'userRejected', 'account/dashboard.html?tab=books');
  }
  send(key + ':admins', adminAudience, kind + (!rejected ? 'Review' : declined ? 'Declined' : 'Rejected'), safetyHref);
}

export async function publishAdminActivity(db, item, publish, getAdmins) {
  const { userIds } = await getAdmins();
  if (!db.prepare('SELECT 1 FROM activity_outbox WHERE key=? AND sent IS NULL').get(item.key)) return;
  if (!Array.isArray(userIds) || !userIds.length) throw Error('Administrator directory unavailable');
  const key = item.key.slice(0, -':admins'.length);
  const requester = key.endsWith(':rejected')
    ? db.prepare('SELECT user FROM activity_outbox WHERE key=?').get(key)?.user
    : undefined;
  const recipients = [...new Set(userIds)].filter(id => 'user:' + id !== requester);
  const deliveries = await Promise.allSettled(recipients.map(id => publish({
    action: 'publish', key, userId: 'user:' + id, title: item.title, message: item.message, href: item.href,
  })));
  if (deliveries.some(result => result.status === 'rejected')) throw Error('Administrator delivery incomplete');
}
