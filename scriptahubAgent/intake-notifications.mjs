import { findingMessage } from './site/assets/intake-review-reason.js';

export const adminAudience = 'role:admin';
export const safetyHref = 'account/dashboard.html?tab=admin&section=securityFirewall';

export function discardPendingIntakeReview(db, id) {
  const key = 'intake:' + id + ':review';
  db.prepare('DELETE FROM activity_outbox WHERE sent IS NULL AND key IN (?, ?)').run(key, key + ':admins');
}

// Only controlled labels enter the outbox. The quarantined text and filenames stay out of push messages.
export function queueIntakeNotifications(db, record, decision) {
  const { id, owner, metadata } = record;
  const rejected = decision.state === 'rejected';
  const key = 'intake:' + id + ':' + decision.state;
  const kind = metadata.kind === 'manuscript' ? 'Manuscript' : metadata.kind === 'book-proposal' ? 'Book proposal' : 'Submission';
  const declined = decision.findings.some(item => item.reason === 'declined-by-reviewer');
  const reasons = [...new Set(decision.findings.map(item => findingMessage(item)))].join(' ');
  const message = (reasons || 'Open the dashboard for details.').slice(0, 4000);
  const title = rejected ? kind + (declined ? ' rejected by an administrator' : ' rejected') : kind + ' needs review';
  if (rejected) discardPendingIntakeReview(db, id);
  db.prepare(`INSERT OR IGNORE INTO activity_outbox(key,user,title,message,href) VALUES
    (?,?,?,?,?), (?,?,?,?,?)`).run(
    key, owner, rejected ? 'Your submission was rejected' : 'Your submission is awaiting review',
    rejected ? message : 'An administrator needs to review your submission before processing can begin.',
    'account/dashboard.html?tab=books',
    key + ':admins', adminAudience, title, message, safetyHref);
}

export async function publishAdminActivity(db, item, publish, getAdmins) {
  const { userIds } = await getAdmins();
  if (!db.prepare('SELECT 1 FROM activity_outbox WHERE key=? AND sent IS NULL').get(item.key)) return;
  if (!Array.isArray(userIds) || !userIds.length) throw Error('Administrator directory unavailable');
  // The requester already has a personal notice, even when they are also an administrator.
  const key = item.key.slice(0, -':admins'.length);
  const requester = db.prepare('SELECT user FROM activity_outbox WHERE key=?').get(key)?.user;
  const recipients = [...new Set(userIds)].filter(id => 'user:' + id !== requester);
  const deliveries = await Promise.allSettled(recipients.map(id => publish({
    action: 'publish', key, userId: 'user:' + id, title: item.title, message: item.message, href: item.href,
  })));
  if (deliveries.some(result => result.status === 'rejected')) throw Error('Administrator delivery incomplete');
}
