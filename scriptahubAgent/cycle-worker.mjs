import {taskTranslationWarning} from './translation-outcome.mjs';
import { callAgent } from './identity.mjs';

const day = 24 * 60 * 60 * 1000;
const notificationRetryDelay = 60 * 1000;
const timestamp = () => new Date().toISOString();
const creditReasons = {
  manuscript: 'Approved manuscript',
  edit: 'Approved corrections',
  'book-proposal': 'AI book generation',
  edition: 'New book edition',
  fork: 'Derived book',
  animation: 'Animation suggestion',
};

export function creditOperation(row, operation, amount) {
  const userId = row.owner.replace(/^user:/, '');
  const rewardReference = `scriptahub:reward:${row.id}`;
  if (operation === 'expiry') return { userId, operation: 'inspect-expiry', referenceId: rewardReference };
  if (operation === 'reward') {
    return {
      userId, operation: 'grant', referenceId: rewardReference, amount, reason: creditReasons[row.kind],
      ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
    };
  }
  return {
    userId, operation, referenceId: `scriptahub:${row.kind}:${row.id}:${row.attempt}`,
    amount, reason: creditReasons[row.kind],
  };
}

const points = (row, operation, amount) =>
  callAgent('userPersistoAgent', 'credits_apply', creditOperation(row, operation, amount));
const sendEmail = ({recipient,subject,message}) => callAgent('emailAgent','email_send_text',{to:recipient,subject,text:message});

export async function advanceCycles(store, { apply = points, send = sendEmail, report = console.error, clock = Date.now } = {}) {
  const { db, cycles } = store;
  const pending = db.prepare(`SELECT ac.*,t.state AS task_state,t.error AS task_error,t.moderation_rejected FROM approval_cycles ac
    LEFT JOIN tasks t ON t.id=ac.task_id WHERE (ac.phase IN ('funding','rewarding','restoring')
    OR (ac.phase='active' AND t.state IN ('failed','cancelled','completed')))
    AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=ac.change_id OR h.submission_id=ac.id
      OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=ac.task_id)) ORDER BY ac.updated_at`).all();
  for (const row of pending) {
    const transition = (phase, issue = null, missing = null, notification = null) => {
      db.prepare(`UPDATE approval_cycles SET phase=?,issue=?,missing=?,notification_id=?,updated_at=?
        WHERE id=? AND phase=? AND attempt=?`).run(phase,issue,missing,notification,timestamp(),row.id,row.phase,row.attempt);
    };
    try {
      if (row.phase === 'funding') {
        const result = row.cost ? await apply(row,'debit',row.cost) : {};
        if (result.insufficient) {
          store.transaction(() => {
            db.prepare("UPDATE tasks SET state='cancelled',updated_at=? WHERE id=? AND state='queued'").run(timestamp(),row.task_id);
            const notice = cycles.notify(row,'Request restored',`Your request was restored. You need ${result.missing} more credits before trying again.`);
            transition('retryable','Insufficient points.',result.missing,notice);
          });
        } else if (row.kind === 'animation') {
          store.transaction(() => {
            const cycle = cycles.read(row.id);
            if (cycle?.phase !== 'funding' || cycle.attempt !== row.attempt) return;
            const book = store.book(row.book_id);
            const change = db.prepare('SELECT * FROM changes WHERE id=?').get(row.change_id);
            if (book.owner === row.owner || change.state === 'accepted') {
              if (change.state !== 'accepted') {
                db.prepare("UPDATE changes SET state='accepted',decided_at=?,decided_by=? WHERE id=?")
                  .run(timestamp(),row.owner,row.change_id);
                store.event(row.owner,'change.accepted',row.book_id,row.change_id);
              }
              store.task(change,row.owner,row.attempt === 1 ? row.id : `${row.id}-${row.attempt}`);
              transition('active');
            } else {
              transition('review');
            }
          });
        } else transition('active');
      } else if (row.phase === 'rewarding') {
        if (row.reward_validity_days && !row.expires_at) {
          row.expires_at = new Date(Date.now() + row.reward_validity_days * day).toISOString();
          db.prepare('UPDATE approval_cycles SET expires_at=? WHERE id=?').run(row.expires_at,row.id);
        }
        if (row.reward) await apply(row,'reward',row.reward);
        store.transaction(() => {
          db.prepare(`UPDATE approval_cycles SET phase='completed',updated_at=? WHERE phase='published' AND id IN
            (SELECT member.change_id FROM edition_reward_members member
              JOIN approval_cycles reward ON reward.id=member.reward_id
              WHERE member.reward_id=? AND NOT EXISTS (
                SELECT 1 FROM edition_reward_members newer
                  JOIN approval_cycles next_reward ON next_reward.id=newer.reward_id
                  WHERE newer.change_id=member.change_id AND next_reward.rowid>reward.rowid))`).run(timestamp(),row.id);
          const edition = db.prepare('SELECT 1 FROM edition_reward_members WHERE reward_id=? LIMIT 1').get(row.id);
          cycles.notify(row,'Points awarded',edition
            ? `Your corrections in the published edition earned ${row.reward} points. This is one reward for all your corrections included in that edition.`
            : `Your contribution earned ${row.reward} points.`);
          transition('completed');
        });
      } else if (row.phase === 'restoring') {
        if (row.cost) await apply(row,'refund',row.cost);
        store.transaction(() => {
          if (row.kind === 'animation' && !row.task_id) {
            const notice = cycles.notify(row,'Animation suggestion declined','Your animation suggestion was declined. The credits were returned.');
            transition('rejected',null,null,notice);
            return;
          }
          if (row.change_id && ['manuscript','book-proposal'].includes(row.kind)) {
            db.prepare("UPDATE changes SET state='accepted',decided_at=NULL,decided_by=NULL,decision_note=NULL WHERE id=?").run(row.change_id);
          }
          const restored = row.cost ? ' The debit was reversed. Check your points history for any expirations.' : '';
          if (row.moderation_rejected) {
            const notice = cycles.notify(row,'Edition could not be published',
              row.task_error + restored + ' You can submit a new edition from the remaining accepted corrections.');
            transition('rejected',row.task_error,null,notice);
            return;
          }
          const notice = cycles.notify(row,'Request restored',`Processing ${row.task_state === 'cancelled' ? 'was cancelled' : 'failed'}. Your request was restored.${restored} You can try again from your dashboard.`);
          transition('retryable',row.task_error || (row.task_state === 'cancelled' ? 'Processing was cancelled.' : 'Processing failed.'),null,notice);
        });
      } else if (row.task_state === 'completed') {
        store.transaction(() => {
          const warning=taskTranslationWarning(store,row.task_id);
          if (row.kind === 'animation') cycles.notify(row,'Animation published','Your animation is available on the book page.');
          else if (warning) cycles.notify(row,'Book published with incomplete translations',warning);
          else if (!row.reward) cycles.notify(row,'Book processing complete','Your book request has completed.');
          transition(row.reward ? 'rewarding' : 'completed');
        });
      } else transition('restoring');
    } catch (error) { report(`ScriptaHub cycle ${row.id}: ${error.message}`); }
  }
  const ready = db.prepare('SELECT * FROM cycle_notifications WHERE id=? AND sent_at IS NULL AND next_attempt_at<=?');
  const notifications = db.prepare(`SELECT id FROM cycle_notifications WHERE sent_at IS NULL AND next_attempt_at<=?
    ORDER BY next_attempt_at,rowid LIMIT 25`).all(clock());
  for (const { id } of notifications) {
    const notice = ready.get(id, clock());
    if (!notice) continue;
    try {
      const sent = await send(notice);
      if (!sent?.providerMessageId) throw new Error('EmailAgent did not confirm delivery');
      db.prepare('UPDATE cycle_notifications SET sent_at=? WHERE id=?').run(timestamp(),notice.id);
    } catch (error) {
      db.prepare('UPDATE cycle_notifications SET next_attempt_at=? WHERE id=? AND sent_at IS NULL')
        .run(clock() + notificationRetryDelay, notice.id);
      report(`ScriptaHub notification ${notice.id}: ${error.message}`);
    }
  }
}

export async function checkRewardExpiry(store, policy, { apply = points, report = console.error, time = Date.now() } = {}) {
  const {db, cycles} = store;
  const until = new Date(time + Math.max(policy.firstNoticeDays,policy.lastNoticeDays) * day).toISOString();
  const pending = db.prepare(`SELECT * FROM approval_cycles WHERE phase='completed' AND expires_at<=?
    AND expiry_checked_at>=0 AND expiry_checked_at<? ORDER BY expiry_checked_at LIMIT 10`).all(until,time - day);
  for (const row of pending) {
    try {
      const {remaining} = await apply(row,'expiry',row.reward);
      const days = Math.ceil((Date.parse(row.expires_at) - time) / day);
      const threshold = days > 0 && [policy.lastNoticeDays,policy.firstNoticeDays].find(limit=>limit && days<=limit);
      store.transaction(() => {
        if (threshold && remaining) {
          cycles.notify(row,`Points expiration reminder (${threshold} days)`,
            `${remaining} contribution points expire on ${row.expires_at.slice(0,10)} (UTC). Check your points balance in My account.`);
        }
        db.prepare('UPDATE approval_cycles SET expiry_checked_at=? WHERE id=?').run(days<=0 ? -1 : time,row.id);
      });
    } catch (error) { report(`ScriptaHub expiry ${row.id}: ${error.message}`); }
  }
}

export function startCycleWorker(getStore, getPolicy) {
  const schedule = (label,interval,work) => {
    let pending;
    const tick = () => {
      if (!pending) pending = Promise.resolve().then(work)
        .catch(error => console.error(`ScriptaHub ${label}: ${error.message}`)).finally(() => { pending = null; });
    };
    const timer = setInterval(tick,interval);
    timer.unref();
    tick();
    return async () => { clearInterval(timer); await pending; };
  };
  const stopCycles = schedule('cycle worker',3000,()=>advanceCycles(getStore()));
  const stopExpiry = schedule('points expiry worker',60000,async()=>checkRewardExpiry(getStore(),await getPolicy()));
  return async () => { await Promise.all([stopCycles(),stopExpiry()]); };
}
