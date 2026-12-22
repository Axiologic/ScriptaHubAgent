import { suppliedTitle, provisionalTitle } from './book-request-title.mjs';
import { createActivityOutbox, queueDashboardEvent } from './activity-notifications.mjs';
import { submissionCreditCost } from './points-policy.mjs';
import { ApprovalCycles, createCycleTables } from './approval-cycles.mjs';
import { prepareTaskSchema } from './task-schema.mjs';
import { annotations, approvedAnnotations, editionAnnotations } from './annotations.mjs';
import { exactPassage } from './edition-recheck.mjs';
import { hasRevisionInstructions } from './site/assets/submission-policy.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const now = () => new Date().toISOString();
const id = prefix => `${prefix}-${crypto.randomUUID().replaceAll('-', '')}`;
const text = (value, max = 16000) => typeof value === 'string' && value.trim().length <= max ? value.trim() : fail('Invalid text');
const normalizeEmail = email => email.trim().toLowerCase();
const mailbox = /^[a-z\d.!#$%&'*+\/=?^_`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i;
const overlaps = (a,b) => a.language === b.language && a.start < b.end && b.start < a.end;

const standaloneEditionInstructions = 'Review the existing book and prepare a complete new edition, preserving its subject and attribution.';

function draftBookTitle(db, record) {
  let title = provisionalTitle(record);
  const draft = title;
  const taken = db.prepare("SELECT 1 FROM books WHERE title=? AND origin='created' AND revision=0 LIMIT 1");
  for (let number = 2; taken.get(title); number++) title = `${draft} (${number})`;
  return title;
}

export class DashboardStore {
  constructor(directory, { manageApprovals = false } = {}) {
    this.manageApprovals = manageApprovals;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path.join(directory, 'dashboard.sqlite'));
    chmodSync(path.join(directory, 'dashboard.sqlite'), 0o600);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL,
        source_id TEXT, origin TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, email_verified INTEGER);
      CREATE TABLE IF NOT EXISTS initial_credit_grants (user_id TEXT PRIMARY KEY REFERENCES people(id),
        amount INTEGER NOT NULL, granted_at TEXT);
      CREATE TABLE IF NOT EXISTS collaborators (book_id TEXT NOT NULL REFERENCES books(id), user_id TEXT NOT NULL,
        PRIMARY KEY(book_id,user_id));
      CREATE TABLE IF NOT EXISTS collaborator_invitations (
        book_id TEXT NOT NULL REFERENCES books(id), email TEXT NOT NULL, invited_by TEXT NOT NULL,
        notification_id TEXT NOT NULL, PRIMARY KEY(book_id,email));
      CREATE INDEX IF NOT EXISTS collaborator_invitations_email ON collaborator_invitations(email);
      CREATE TABLE IF NOT EXISTS changes (id TEXT PRIMARY KEY, book_id TEXT REFERENCES books(id), author TEXT NOT NULL,
        kind TEXT NOT NULL, state TEXT NOT NULL, base_revision INTEGER NOT NULL, payload TEXT NOT NULL,
        created_at TEXT NOT NULL, decided_at TEXT, decided_by TEXT, decision_note TEXT);
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, change_id TEXT NOT NULL REFERENCES changes(id), kind TEXT NOT NULL, base_revision INTEGER,
        state TEXT NOT NULL CHECK(state IN ('queued','running','stop_requested','cancelled','completed','failed')),
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, result TEXT, error TEXT, moderation_rejected INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, book_id TEXT, change_id TEXT, task_id TEXT,
        actor TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT NOT NULL, subject_user TEXT);
      CREATE TABLE IF NOT EXISTS intake_reviews (
        review_id TEXT PRIMARY KEY, submission_id TEXT NOT NULL, reviewer TEXT NOT NULL,
        decision TEXT NOT NULL CHECK(decision IN ('approve','reject')), decided_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS intake_hold_decisions (
        id INTEGER PRIMARY KEY, hold_id TEXT NOT NULL, submission_id TEXT NOT NULL, reviewer TEXT NOT NULL,
        decision TEXT NOT NULL CHECK(decision IN ('retry','reject')), decided_at TEXT NOT NULL, accepted_at TEXT);
      CREATE INDEX IF NOT EXISTS intake_hold_decisions_hold ON intake_hold_decisions(hold_id);
      CREATE INDEX IF NOT EXISTS changes_book ON changes(book_id,created_at);
      CREATE INDEX IF NOT EXISTS tasks_state ON tasks(state,created_at);`);
    // Preserve the exclusion independently of the retired reader tables. Import
    // before startup recovery can make any previously private work runnable.
    this.transaction(() => {
      this.db.exec('CREATE TABLE IF NOT EXISTS intake_holds (submission_id TEXT PRIMARY KEY NOT NULL)');
      for (const table of ['document_reservations', 'document_enrollments', 'reader_jobs', 'document_assignments']) {
        if (!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        const columns = this.db.prepare(`PRAGMA table_info(${table})`).all();
        if (!columns.some(column => column.name === 'submission_id')) throw new Error(`Invalid legacy ${table} schema`);
        if (this.db.prepare(`SELECT 1 FROM ${table} WHERE typeof(submission_id)<>'text' OR length(submission_id)=0 LIMIT 1`).get()) {
          throw new Error(`Invalid legacy ${table} submission ID`);
        }
        this.db.exec(`INSERT OR IGNORE INTO intake_holds SELECT submission_id FROM ${table}`);
      }
    });
    prepareTaskSchema(this);
    createCycleTables(this);
    createActivityOutbox(this.db);
    this.cycles = new ApprovalCycles(this);
    if (manageApprovals) this.transaction(()=>{
      const waiting=this.db.prepare(`SELECT c.* FROM changes c JOIN approval_cycles ac ON ac.change_id=c.id
        WHERE c.kind IN ('manuscript','book-proposal') AND ac.phase='review' AND ac.task_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=c.id)`).all();
      for(const change of waiting){
        this.db.prepare("UPDATE changes SET state='accepted' WHERE id=?").run(change.id);
        this.db.prepare("UPDATE approval_cycles SET phase='active',updated_at=? WHERE id=?").run(now(),change.id);
        this.task(change,change.author);
      }
    });
    // Preserve existing activity. Unknown past recipients cannot be reconstructed.
    this.transaction(() => {
      this.db.prepare(`UPDATE changes AS c SET kind='edition-request'
        WHERE c.kind='edit' AND c.state='accepted' AND c.author=c.decided_by
          AND json_type(c.payload,'$.metadata.submissionId') IS NULL
          AND json_extract(c.payload,'$.metadata.values.feedback')=?
          AND EXISTS (SELECT 1 FROM tasks t WHERE t.change_id=c.id AND t.base_revision IS NOT NULL)`)
        .run(standaloneEditionInstructions);
      if (!this.db.prepare('PRAGMA table_info(events)').all().some(column => column.name === 'subject_user')) {
        this.db.exec('ALTER TABLE events ADD COLUMN subject_user TEXT');
      }
      if (!this.db.prepare('PRAGMA table_info(people)').all().some(column => column.name === 'email_verified')) {
        this.db.exec('ALTER TABLE people ADD COLUMN email_verified INTEGER');
      }
      const unnamed = this.db.prepare(`SELECT b.id,c.payload FROM books b JOIN changes c ON c.id=(
        SELECT initial.id FROM changes initial WHERE initial.book_id=b.id AND initial.kind IN ('manuscript','book-proposal')
          AND json_extract(initial.payload,'$.metadata.targetBookId') IS NULL ORDER BY initial.rowid LIMIT 1)
        WHERE b.title='Untitled book' AND b.origin='created' AND b.revision=0 ORDER BY c.created_at,c.rowid`).all();
      const updateTitle = this.db.prepare('UPDATE books SET title=? WHERE id=?');
      for (const book of unnamed) {
        const intake = JSON.parse(book.payload);
        if (!suppliedTitle(intake.metadata.values)) updateTitle.run(draftBookTitle(this.db, intake), book.id);
      }
    });
  }
  close() { this.db.close(); }
  intakeDecision(reviewId) {
    return this.db.prepare('SELECT reviewer,decision,decided_at AS decidedAt FROM intake_reviews WHERE review_id=?').get(reviewId);
  }
  recordIntakeDecision(submissionId, reviewId, reviewer, decision) {
    const saved = this.db.prepare(`INSERT INTO intake_reviews(review_id,submission_id,reviewer,decision,decided_at)
      VALUES(?,?,?,?,?) ON CONFLICT(review_id) DO NOTHING`).run(reviewId, submissionId, reviewer, decision, now());
    if (!saved.changes) fail('This review has already been decided.', 409);
    return this.intakeDecision(reviewId);
  }
  // A rejection counts once recorded. A retry counts only after the scanner accepted it.
  holdDecision(submissionId, holdId) {
    return this.db.prepare(`SELECT decision FROM intake_hold_decisions
      WHERE hold_id=? AND submission_id=? AND (decision='reject' OR accepted_at IS NOT NULL)
      ORDER BY decision='reject' DESC LIMIT 1`).get(holdId, submissionId)?.decision;
  }
  recordHoldDecision(submissionId, holdId, reviewer, decision) {
    return this.db.prepare(`INSERT INTO intake_hold_decisions(hold_id,submission_id,reviewer,decision,decided_at)
      VALUES(?,?,?,?,?)`).run(holdId, submissionId, reviewer, decision, now()).lastInsertRowid;
  }
  acceptHoldRetry(id) {
    this.db.prepare('UPDATE intake_hold_decisions SET accepted_at=? WHERE id=?').run(now(), id);
  }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  event(actor, action, book = null, change = null, task = null, subjectUser = null) {
    const event = this.db.prepare('INSERT INTO events(book_id,change_id,task_id,actor,action,created_at,subject_user) VALUES(?,?,?,?,?,?,?)')
      .run(book, change, task, actor, action, now(), subjectUser);
    queueDashboardEvent(this.db, {action,book,change,task,subjectUser,eventId:event.lastInsertRowid});
  }
  remember(user, catalogue = [], initialCredits = 0) {
    if (catalogue.length && !user.installationAdministratorId) fail('The system administrator identity is unavailable; imported books cannot be assigned yet.', 503);
    this.transaction(() => {
      const name = user.displayName || '';
      const verified = typeof user.emailVerified === 'boolean' ? Number(user.emailVerified) : null;
      const added = this.db.prepare('INSERT INTO people(id,email,name,email_verified) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING')
        .run(user.id, user.email, name, verified).changes;
      if (added && initialCredits > 0) {
        this.db.prepare('INSERT INTO initial_credit_grants(user_id,amount) VALUES(?,?)').run(user.id, initialCredits);
      } else if (!added) {
        this.db.prepare('UPDATE people SET email=?,name=?,email_verified=? WHERE id=?').run(user.email, name, verified, user.id);
      }
      if (user.emailVerified === true) this.activateCollaboratorInvitations(user);
      if (!user.installationAdministratorId) return;
      const insert = this.db.prepare('INSERT OR IGNORE INTO books(id,owner,title,source_id,origin,created_at) VALUES(?,?,?,?,?,?)');
      for (const book of catalogue) {
        const title = typeof book.title === 'string' ? book.title : book.title?.en || Object.values(book.title || {})[0] || book.id;
        insert.run(book.id, user.installationAdministratorId, title, book.id, 'catalogue', now());
      }
    });
  }
  hasCollaboratorInvitations(user) {
    return user.emailVerified === true && Boolean(this.db.prepare(
      'SELECT 1 FROM collaborator_invitations WHERE email=? LIMIT 1').get(normalizeEmail(user.email)));
  }
  activateCollaboratorInvitations(user) {
    const email = normalizeEmail(user.email);
    const invitations = this.db.prepare('SELECT book_id,invited_by FROM collaborator_invitations WHERE email=?').all(email);
    if (!invitations.length) return;
    for (const { book_id: bookId, invited_by: inviter } of invitations) {
      if (this.book(bookId).owner !== user.id) this.grantCollaborator(inviter, bookId, user.id);
    }
    this.db.prepare(`DELETE FROM cycle_notifications WHERE sent_at IS NULL AND id IN (
      SELECT notification_id FROM collaborator_invitations WHERE email=?
    )`).run(email);
    this.db.prepare('DELETE FROM collaborator_invitations WHERE email=?').run(email);
  }
  grantCollaborator(inviter, bookId, userId) {
    const grant = this.db.prepare('INSERT OR IGNORE INTO collaborators VALUES(?,?)').run(bookId, userId);
    if (grant.changes) this.event(inviter, 'access.granted', bookId, null, null, userId);
  }
  pendingInitialCredits(userId) {
    return this.db.prepare('SELECT amount FROM initial_credit_grants WHERE user_id=? AND granted_at IS NULL').get(userId)?.amount;
  }
  confirmInitialCredits(userId) {
    this.db.prepare('UPDATE initial_credit_grants SET granted_at=? WHERE user_id=? AND granted_at IS NULL').run(now(), userId);
  }
  book(bookId) { return this.db.prepare('SELECT * FROM books WHERE id=?').get(bookId) || fail('Book not found', 404); }
  canManageBook(book, user) {
    return book.owner === user.id || (Array.isArray(user.roles) && user.roles.includes('admin'));
  }
  canRead(book, user) {
    return this.canManageBook(book,user) || Boolean(this.db.prepare('SELECT 1 FROM collaborators WHERE book_id=? AND user_id=?').get(book.id, user.id));
  }
  canRequestEdition(book,user) {
    return this.canManageBook(book,user) || Boolean(this.db.prepare(
      "SELECT 1 FROM changes WHERE book_id=? AND author=? AND state='accepted' AND kind NOT IN ('edition-request','animation') LIMIT 1"
    ).get(book.id,user.id));
  }
  editionAccess(book,user) {
    if (!this.canRequestEdition(book,user)) fail('A new edition requires book ownership or an approved contribution to this book.',403);
  }
  requireBookManager(book, user) { if (!this.canManageBook(book,user)) fail('Only the book owner or a workspace administrator can perform this action', 403); }
  requireNonOverlappingAnnotations(book, selected) {
    if (!selected.length) return;
    const accepted = this.pendingEditionChanges(book.id,{includeActive:true})
      .flatMap(request => request.items.map(item => this.currentAnnotation(request,item,book.revision)).filter(Boolean));
    for (const item of selected) {
      if (accepted.some(other => overlaps(item,other))) {
        fail('An approved correction already overlaps this passage. Keep one correction for the passage.', 409);
      }
      accepted.push(item);
    }
  }
  pendingEditionChanges(bookId, {includeActive = false} = {}) {
    const rows = this.db.prepare(`SELECT c.* FROM changes c WHERE c.book_id=? AND c.state='accepted' AND c.kind NOT IN ('edition-request','animation')
      AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=c.id)
      AND (c.kind NOT IN ('manuscript','book-proposal','fork') OR json_extract(c.payload,'$.metadata.targetBookId') IS NOT NULL)
      ORDER BY c.created_at,c.rowid`).all(bookId);
    if (!rows.length) return [];
    const accounted = this.db.prepare(`SELECT tc.change_id,tc.snapshot FROM task_changes tc
      JOIN tasks t ON t.id=tc.task_id JOIN changes c ON c.id=tc.change_id WHERE c.book_id=?
      AND (t.state='completed' OR (? = 0 AND t.state IN ('queued','running','stop_requested')))`).all(bookId,Number(includeActive));
    const byChange = new Map();
    for (const row of accounted) {
      const payload = JSON.parse(JSON.parse(row.snapshot).payload);
      if (!byChange.has(row.change_id)) byChange.set(row.change_id,{general:false,annotations:new Set()});
      const previous = byChange.get(row.change_id);
      previous.general ||= payload.editionSelection?.general ?? (payload.generalDecision !== 'reject');
      for (const item of editionAnnotations(payload)) previous.annotations.add(item.id);
    }
    return rows.flatMap(change => {
      const payload = JSON.parse(change.payload), selected = byChange.get(change.id);
      const items = approvedAnnotations(payload).filter(item => !selected?.annotations.has(item.id));
      const general = !selected?.general && payload.generalDecision !== 'reject'
        && (!annotations(payload.metadata) || hasRevisionInstructions(payload.metadata.values));
      return items.length || general ? [{change,payload,items,general}] : [];
    });
  }
  currentAnnotation({change,payload}, item, revision) {
    const saved = payload.annotationAnchors?.[item.id];
    if (saved?.revision === revision) return {...item,...saved.anchor};
    return change.base_revision === revision ? item : null;
  }
  latestEditionPublication(bookId) {
    const row = this.db.prepare(`SELECT p.receipt,p.manifest FROM task_publications p
      JOIN task_executions e ON e.id=p.execution_id JOIN tasks t ON t.id=e.task_id
      JOIN changes c ON c.id=t.change_id WHERE c.book_id=? AND t.state='completed' AND p.receipt IS NOT NULL
      ORDER BY e.finished_at DESC,t.rowid DESC LIMIT 1`).get(bookId);
    return row && {receipt:JSON.parse(row.receipt),manifest:JSON.parse(row.manifest)};
  }
  async editionRecheck(user, bookId, loadReaders) {
    const book = this.book(bookId);
    this.editionAccess(book,user);
    const languages = new Set(this.pendingEditionChanges(bookId).flatMap(request =>
      request.items.filter(item => !this.currentAnnotation(request,item,book.revision)).map(item => item.language)));
    const readers = languages.size ? await loadReaders(this.latestEditionPublication(bookId),bookId,languages) : new Map();
    return {revision:book.revision,readers};
  }
  annotationForRecheck(user,changeId,annotationId) {
    const entry = this.db.prepare('SELECT book_id FROM changes WHERE id=?').get(changeId);
    const book = entry?.book_id && this.book(entry.book_id);
    if (!book) fail('Correction not found.',404);
    this.requireBookManager(book,user);
    const request = this.pendingEditionChanges(book.id).find(row => row.change.id === changeId);
    const item = request?.items.find(candidate => candidate.id === annotationId);
    if (!item || this.currentAnnotation(request,item,book.revision)) fail('This correction no longer needs recheck.',409);
    return {book,request,item};
  }
  confirmAnnotation(user, changeId, annotationId, {revision,reader,selection}) {
    return this.transaction(() => {
      const {book,request,item} = this.annotationForRecheck(user,changeId,annotationId);
      if (revision !== book.revision || !reader || selection?.edition !== reader.edition || selection.reader !== reader.path) {
        fail('The book has changed. Open the current edition again.',409);
      }
      const {start,end,quote} = selection;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start
          || end > reader.text.length || typeof quote !== 'string' || !quote.trim() || quote.length > 4000
          || reader.text.slice(start,end) !== quote) fail('Select a passage in the current edition.',409);
      const anchor = {start,end,quote,prefix:reader.text.slice(Math.max(0,start - 100),start),
        suffix:reader.text.slice(end,end + 100),edition:reader.edition};
      this.requireNonOverlappingAnnotations(book,[{...item,...anchor}]);
      request.payload.annotationAnchors ??= {};
      request.payload.annotationAnchors[item.id] = {revision,anchor,reviewer:user.id,confirmedAt:now()};
      this.db.prepare('UPDATE changes SET payload=? WHERE id=?').run(JSON.stringify(request.payload),changeId);
      this.event(user.id,'change.rechecked',book.id,changeId);
      return {bookId:book.id};
    });
  }
  validateSubmission(user, meta) {
    if (meta.kind === 'fork' && !meta.targetBookId) {
      const source = this.book(meta.bookId);
      if (source.origin !== 'catalogue' && source.revision === 0 && !this.canRead(source, user)) fail('Book access required', 403);
      return;
    }
    if (['manuscript', 'book-proposal', 'fork'].includes(meta.kind) && !meta.targetBookId) return;
    const bookId = meta.targetBookId || meta.bookId;
    if (!bookId) { if (meta.kind !== 'librarian-feedback') fail('A book is required'); return; }
    const book = this.book(bookId);
    if (annotations(meta) && Number(meta.values.baseRevision) !== book.revision) fail('The book has changed. Reload it before submitting annotations.', 409);
    if (book.origin !== 'catalogue' && book.revision === 0 && !this.canRead(book, user)) fail('Book access required', 403);
  }
  task(change, actor, taskId = change.id) {
    if (this.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(change.id)) fail('Submission unavailable', 409);
    const existing = this.db.prepare('SELECT t.* FROM tasks t JOIN task_changes tc ON tc.task_id=t.id WHERE t.id=?').get(taskId);
    if (existing) return existing;
    const timestamp = now();
    this.db.prepare('INSERT INTO tasks(id,change_id,kind,state,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(taskId, change.id, change.kind, 'queued', timestamp, timestamp);
    const stored = this.db.prepare('SELECT * FROM changes WHERE id=?').get(change.id);
    this.db.prepare('INSERT INTO task_changes VALUES(?,?,0,?)').run(taskId,change.id,JSON.stringify(stored));
    this.db.prepare('UPDATE approval_cycles SET task_id=? WHERE id=?').run(taskId,change.id);
    this.event(actor, 'task.queued', change.book_id, change.id, taskId);
    return this.db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  }
  matchingContribution(record) {
    const { kind, targetBookId } = record.metadata;
    if (!this.manageApprovals || !(['edit','animation'].includes(kind) || !targetBookId && ['manuscript','book-proposal','fork'].includes(kind))) return null;
    const duplicate = this.cycles.findContribution(record);
    if (!duplicate) return null;
    const change = this.db.prepare('SELECT * FROM changes WHERE id=? AND author=?').get(duplicate.change_id,record.owner);
    if (change && this.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(change.id)) fail('Submission unavailable', 409);
    return change ? this.receipt(change) : null;
  }
  submit(record, policy = {}, user = {id:record.owner}, promote = null) {
    if (user.id !== record.owner) fail('Submission belongs to another account', 403);
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(record.id)) fail('Submission unavailable', 409);
      const previous = this.db.prepare('SELECT * FROM changes WHERE id=?').get(record.id);
      if (previous) return this.receipt(previous);
      const { metadata: meta } = record;
      const isNewBook = ['manuscript','book-proposal','fork'].includes(meta.kind) && !meta.targetBookId;
      const managed = this.manageApprovals && (isNewBook || ['edit','animation'].includes(meta.kind));
      const cost = submissionCreditCost(meta.kind,policy) ?? 0;
      const duplicate = this.matchingContribution(record);
      if (duplicate) return duplicate;
      this.validateSubmission(user, meta);
      let book, state = 'open';
      if (isNewBook) {
        const proposedTitle = suppliedTitle(meta.values);
        const title = proposedTitle ? text(proposedTitle, 500) : draftBookTitle(this.db, record);
        book = { id: id('bk'), owner: record.owner, revision: 0 };
        this.db.prepare('INSERT INTO books(id,owner,title,source_id,origin,created_at) VALUES(?,?,?,?,?,?)')
          .run(book.id, book.owner, title, meta.bookId || null, 'created', now());
        state = 'accepted';
      } else if (meta.targetBookId || meta.bookId) {
        book = this.book(meta.targetBookId || meta.bookId);
        if (this.canManageBook(book,user) && !(managed && meta.kind === 'animation' && cost > 0)) state = 'accepted';
      } else if (meta.kind !== 'librarian-feedback') fail('A book is required');
      const change = { id: record.id, book_id: book?.id || null, author: record.owner, kind: meta.kind,
        state, base_revision: book?.revision || 0 };
      const autoApproved = state === 'accepted' ? annotations(meta) : null;
      if (autoApproved) this.requireNonOverlappingAnnotations(book, autoApproved);
      this.db.prepare('INSERT INTO changes(id,book_id,author,kind,state,base_revision,payload,created_at,decided_at,decided_by) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(change.id, change.book_id, change.author, change.kind, state, change.base_revision,
          JSON.stringify({ metadata: meta, files: record.files, ...(record.source ? {source:record.source} : {}), ...(autoApproved ? {annotationDecisions:Object.fromEntries(autoApproved.map(item=>[item.id,'accept']))} : {}) }), record.createdAt,
          state === 'accepted' ? now() : null, state === 'accepted' ? record.owner : null);
      this.event(record.owner, state === 'accepted' ? 'change.accepted' : 'change.proposed', change.book_id, change.id);
      if (managed) this.cycles.addContribution(record,change,{
        cost,
        reward: meta.kind === 'edit' ? policy.correctionReward : meta.kind === 'manuscript' ? policy.bookReward : 0,
        validityDays:policy.rewardValidityDays,
        phase: cost > 0 ? 'funding' : isNewBook ? 'active' : state === 'open' ? 'review' : meta.kind === 'edit' ? 'awaiting_publication' : 'active',
      });
      if (state === 'accepted' && (isNewBook || meta.kind === 'animation')) this.task(change, record.owner);
      const receipt = this.receipt(this.db.prepare('SELECT * FROM changes WHERE id=?').get(record.id));
      // Make the verified payload available before SQLite exposes this task to workers.
      if (promote && (promote.constructor.name === 'AsyncFunction' || promote() !== undefined)) {
        throw Error('Submission promotion must be synchronous');
      }
      return receipt;
    });
  }
  receipt(change) {
    const task = this.db.prepare('SELECT t.* FROM tasks t JOIN task_changes tc ON tc.task_id=t.id WHERE tc.change_id=? ORDER BY t.rowid DESC LIMIT 1').get(change.id);
    const cycle = this.cycles.present(this.cycles.read(change.id));
    return { submissionId: change.id, bookId: change.book_id, state: change.state, createdAt: change.created_at,
      ...(cycle ? {cycle} : {}),
      task: task ? { schemaVersion: 1, id: task.id, type: `scriptahub.${task.kind}`, state: task.state } : null };
  }
  decide(user, changeId, decision, note = '', annotationDecisions, attempt) {
    if (!['accept', 'reject'].includes(decision)) fail('Invalid decision');
    return this.transaction(() => {
      const change = this.db.prepare('SELECT * FROM changes WHERE id=?').get(changeId) || fail('Change not found', 404);
      if (this.db.prepare('SELECT 1 FROM intake_holds WHERE submission_id=?').get(changeId)) fail('Change not found', 404);
      const cycle = this.cycles.read(changeId);
      if (cycle && ['manuscript','book-proposal','fork'].includes(change.kind)) {
        fail('New books are processed and validated by the workflow; only corrections require this review.',409);
      }
      const book = this.book(change.book_id);
      this.requireBookManager(book,user);
      const payload = JSON.parse(change.payload), items = annotations(payload.metadata);
      if (items) {
        if (!annotationDecisions || typeof annotationDecisions !== 'object' || Array.isArray(annotationDecisions)
          || Object.keys(annotationDecisions).length !== items.length
          || items.some(item => !['accept','reject'].includes(annotationDecisions[item.id]))) fail('Decide every annotation before finishing the review');
        const generalDecision = hasRevisionInstructions(payload.metadata.values) ? decision : undefined;
        if (change.state !== 'open' && (items.some(item => payload.annotationDecisions?.[item.id] !== annotationDecisions[item.id])
          || (generalDecision && (payload.generalDecision ?? 'accept') !== generalDecision))) fail('This proposal has already been decided',409);
        if (generalDecision) payload.generalDecision = generalDecision;
        decision = generalDecision === 'accept' || items.some(item => annotationDecisions[item.id] === 'accept') ? 'accept' : 'reject';
        payload.annotationDecisions = annotationDecisions;
      }
      const state = decision === 'accept' ? 'accepted' : 'rejected';
      if (change.state === state) return this.receipt(change);
      if (change.state !== 'open') fail('This proposal has already been decided', 409);
      if (change.kind === 'animation' && cycle && cycle.phase !== 'review') fail('The animation credit payment must be confirmed before review.',409);
      if (decision === 'accept' && change.base_revision !== book.revision) fail('The book has changed. Ask the author to submit an updated proposal.', 409);
      if (items) this.requireNonOverlappingAnnotations(book, items.filter(item => annotationDecisions[item.id] === 'accept'));
      if (items) this.db.prepare('UPDATE changes SET payload=? WHERE id=?').run(JSON.stringify(payload),changeId);
      this.db.prepare('UPDATE changes SET state=?,decided_at=?,decided_by=?,decision_note=? WHERE id=?')
        .run(state, now(), user.id, text(note), changeId);
      this.event(user.id, `change.${state}`, book.id, changeId);
      if (cycle && change.kind === 'animation') {
        if (state === 'accepted') this.task(change,user.id,cycle.attempt === 1 ? change.id : `${change.id}-${cycle.attempt}`);
        const phase = state === 'accepted' ? 'active' : cycle.cost ? 'restoring' : 'rejected';
        this.db.prepare('UPDATE approval_cycles SET phase=?,reviewer=?,updated_at=? WHERE id=?')
          .run(phase,user.id,now(),changeId);
        if (phase !== 'restoring') this.cycles.notify(cycle,
          state === 'accepted' ? 'Animation suggestion approved' : 'Animation suggestion declined',
          state === 'accepted' ? 'Your animation suggestion was approved.' : 'Your animation suggestion was declined.');
      } else if (cycle) {
        const phase = state === 'rejected' ? 'rejected' : 'awaiting_publication';
        this.db.prepare('UPDATE approval_cycles SET phase=?,reviewer=?,updated_at=? WHERE id=?')
          .run(phase,user.id,now(),changeId);
        this.cycles.notify(cycle,state === 'accepted' ? 'Corrections approved' : 'Corrections declined',
          state === 'accepted' ? 'Your corrections were approved. Any reward will be awarded after an edition containing them is published, once per contributor and edition.' : 'Your corrections were declined.');
      }
      return this.receipt(this.db.prepare('SELECT * FROM changes WHERE id=?').get(changeId));
    });
  }
  submitEdition(user, bookId, submissionId, cost = 0, policy = {}, recheck) {
    return this.transaction(() => {
      const book = this.book(bookId); this.editionAccess(book,user);
      return this.manageApprovals ? this.cycles.addEdition(user,book,submissionId,cost,policy,recheck) : this.queueEdition(user,bookId,submissionId,recheck);
    });
  }
  queueEdition(user, bookId, submissionId, recheck) {
    if (typeof bookId !== 'string' || !bookId || bookId.length > 128) fail('Invalid book ID');
    if (typeof submissionId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(submissionId)) fail('Invalid edition submission ID');
    const book = this.book(bookId);this.editionAccess(book,user);
    const taskId = `edition-${submissionId}`;
    const previous = this.db.prepare('SELECT t.*,c.book_id FROM tasks t JOIN changes c ON c.id=t.change_id WHERE t.id=?').get(taskId);
    if (previous) {
      if (previous.book_id !== bookId || previous.base_revision === null) fail('Edition submission ID already belongs to another task',409);
      const changeCount = this.db.prepare(`SELECT count(*) AS n FROM task_changes tc JOIN changes c ON c.id=tc.change_id
        WHERE tc.task_id=? AND c.kind<>'edition-request'`).get(taskId).n;
      return {taskId,state:previous.state,changeCount};
    }
    if (this.db.prepare(`SELECT 1 FROM tasks t JOIN changes c ON c.id=t.change_id
      WHERE c.book_id=? AND t.kind<>'animation' AND t.state IN ('queued','running','stop_requested')`).get(bookId)) fail('This book already has a pending or running edition task.',409);
    if (recheck && recheck.revision !== book.revision) fail('The book has changed. Request the edition again.',409);
    const pending = this.pendingEditionChanges(bookId);
    const accepted = pending.flatMap(request => request.items.map(item => this.currentAnnotation(request,item,book.revision)).filter(Boolean));
    const requests = pending.flatMap(request => {
      const {change,payload,items,general} = request;
      const verified = items.flatMap(item => {
        const current = this.currentAnnotation(request,item,book.revision);
        if (current) return [current];
        const reader = recheck?.readers.get(item.language);
        const match = reader && exactPassage(reader.text,item);
        if (!match) return [];
        const rebased = {...item,...match,edition:reader.edition};
        if (accepted.some(other => overlaps(rebased,other))) return [];
        accepted.push(rebased);
        return [rebased];
      });
      if (!verified.length && !general) return [];
      // The submitted metadata remains intact for signed attachment verification.
      return [{...change,base_revision:book.revision,payload:JSON.stringify({...payload,
        editionSelection:{general,annotations:verified}})}];
    });
    const changeCount = requests.length;
    if (!changeCount) fail(pending.length ? 'The approved passages need recheck in the current edition.' : 'There are no approved changes for a new edition.',409);
    const time=now();
    this.db.prepare("INSERT INTO tasks(id,change_id,kind,base_revision,state,created_at,updated_at) VALUES(?,?,'edit',?,'queued',?,?)")
      .run(taskId,requests[0].id,book.revision,time,time);
    const insert=this.db.prepare('INSERT INTO task_changes VALUES(?,?,?,?)');
    requests.forEach((change,index)=>insert.run(taskId,change.id,index,JSON.stringify(change)));
    this.event(user.id,'edition.submitted',bookId,null,taskId);
    return {taskId,state:'queued',changeCount};
  }
  editionRequests(taskId) {
    return this.db.prepare('SELECT snapshot FROM task_changes WHERE task_id=? ORDER BY position').all(taskId).map(row=>JSON.parse(row.snapshot));
  }
  cancel(user, taskId) {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT t.*,c.book_id,c.author FROM tasks t JOIN changes c ON c.id=t.change_id WHERE t.id=?').get(taskId) || fail('Task not found', 404);
      const requested=this.db.prepare("SELECT 1 FROM events WHERE task_id=? AND action='edition.submitted' AND actor=?").get(taskId,user.id);
      if (!requested) this.requireBookManager(this.book(row.book_id),user);
      if (this.db.prepare("SELECT 1 FROM approval_cycles WHERE task_id=? AND phase='funding'").get(taskId)) fail('Wait for points confirmation before cancelling.',409);
      if (['cancelled', 'stop_requested'].includes(row.state)) return;
      if (!['queued', 'running'].includes(row.state)) fail('This task has already finished.', 409);
      const state = row.state === 'queued' ? 'cancelled' : 'stop_requested';
      this.db.prepare('UPDATE tasks SET state=?,updated_at=? WHERE id=?').run(state, now(), taskId);
      this.event(user.id, `task.${state}`, row.book_id, row.change_id, taskId);
    });
  }
  access(user, bookId, email, remove = false, { invitationOnly = false, publicSiteUrl } = {}) {
    return this.transaction(() => {
      const book = this.book(bookId); this.requireBookManager(book,user);
      const address = normalizeEmail(text(email, 320));
      const pending = this.db.prepare('SELECT notification_id FROM collaborator_invitations WHERE book_id=? AND email=?').get(bookId, address);
      if (remove && pending) {
        this.db.prepare('DELETE FROM collaborator_invitations WHERE book_id=? AND email=?').run(bookId, address);
        this.db.prepare('DELETE FROM cycle_notifications WHERE id=? AND sent_at IS NULL').run(pending.notification_id);
        return { ok: true, state: 'revoked' };
      }
      if (remove && invitationOnly) return { ok: true, state: 'revoked' };
      if (pending) return { ok: true, state: 'invited' };
      if (remove) {
        const revoked = this.db.prepare(`DELETE FROM collaborators WHERE book_id=? AND user_id IN
          (SELECT id FROM people WHERE lower(email)=?) RETURNING user_id`).all(bookId, address);
        for (const { user_id: userId } of revoked) this.event(user.id, 'access.removed', bookId, null, null, userId);
        return { ok: true, state: 'removed' };
      }
      const person = this.db.prepare('SELECT id FROM people WHERE lower(email)=? AND email_verified=1').get(address);
      if (!person) {
        if (!mailbox.test(address)) fail('Enter a valid email address.');
        if (!publicSiteUrl) fail('Open ScriptaHub through Ploinky to send an invitation.', 503);
        const title = book.title.replace(/\s+/gu, ' ').trim();
        const inviter = (user.displayName?.trim() || user.email).replace(/\s+/gu, ' ');
        const notificationId = id('collaboration');
        const subject = `Invitație de colaborare la „${title}”`;
        const message = `Bună!\n\n${inviter} te invită să colaborezi la cartea „${title}” pe ScriptaHub.\n\nCreează un cont cu adresa la care ai primit acest mesaj. După ce confirmi adresa și intri în cont, vei găsi cartea în lista ta.\n\nDeschide ScriptaHub: ${publicSiteUrl}`;
        this.db.prepare('INSERT INTO collaborator_invitations (book_id,email,invited_by,notification_id) VALUES(?,?,?,?)')
          .run(bookId, address, user.id, notificationId);
        this.db.prepare('INSERT INTO cycle_notifications (id,recipient,subject,message,next_attempt_at) VALUES(?,?,?,?,?)')
          .run(notificationId, address, subject, message, Date.now());
        return { ok: true, state: 'invited' };
      }
      if (person.id === book.owner) fail('The owner already has access');
      this.grantCollaborator(user.id, bookId, person.id);
      return { ok: true, state: 'active' };
    });
  }
  overview(user, catalogueIds) {
    const publicationQueued = this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='task_publications'").get()
      ? "EXISTS (SELECT 1 FROM task_executions e JOIN task_publications pub ON pub.execution_id=e.id WHERE e.task_id=t.id AND e.finished_at IS NULL AND pub.queued_at IS NOT NULL)"
      : '0';
    const canManageTasks = Array.isArray(user.roles) && user.roles.includes('admin');
    // Keep historical rows for tasks and access. Only the active catalogue defines published books.
    const visibleBook = book => !catalogueIds || catalogueIds.has(book.id)
      || (book.origin === 'created' && book.revision === 0);
    const books = this.db.prepare(`SELECT b.*, c.id AS creation_id, c.kind AS creation_kind,
      t.id AS creation_task_id, t.state AS creation_state, t.error AS creation_error,
      ${publicationQueued} AS creation_publication_queued
      FROM books b LEFT JOIN changes c ON c.id=(SELECT initial.id FROM changes initial
        WHERE initial.book_id=b.id AND initial.kind IN ('book-proposal','manuscript','fork')
        AND json_extract(initial.payload,'$.metadata.targetBookId') IS NULL ORDER BY initial.rowid LIMIT 1)
      LEFT JOIN tasks t ON t.id=(SELECT recent.id FROM tasks recent WHERE recent.change_id=c.id AND recent.base_revision IS NULL
        ORDER BY recent.rowid DESC LIMIT 1)
      WHERE NOT EXISTS (SELECT 1 FROM changes private JOIN intake_holds h ON h.submission_id=private.id WHERE private.book_id=b.id AND private.kind IN ('manuscript','book-proposal','fork') AND json_extract(private.payload,'$.metadata.targetBookId') IS NULL)
      AND (? OR b.owner=? OR EXISTS (SELECT 1 FROM collaborators member WHERE member.book_id=b.id AND member.user_id=?))
      ORDER BY b.created_at DESC,b.rowid DESC`).all(Number(canManageTasks), user.id, user.id)
      .filter(visibleBook)
      .map(({creation_id,creation_kind,creation_task_id,creation_state,creation_error,creation_publication_queued,...book})=>({
        ...book,
        ...(creation_id && {creation:{kind:creation_kind,taskId:creation_task_id,state:creation_state,error:creation_error,publicationQueued:Boolean(creation_publication_queued),
          cycle:this.canManageBook(book,user) ? this.cycles.present(this.cycles.read(creation_id)) : null}})
      }));
    const changes = this.db.prepare(`SELECT c.*,b.title,b.owner,b.revision AS book_revision,t.state AS processing_state,t.updated_at AS processing_updated_at, t.error AS processing_error,
      COALESCE(NULLIF(trim(p.name),''),p.email) AS author_name FROM changes c LEFT JOIN books b ON b.id=c.book_id
      LEFT JOIN people p ON p.id=c.author LEFT JOIN tasks t ON t.id=(SELECT latest.id FROM tasks latest JOIN task_changes tc ON tc.task_id=latest.id WHERE tc.change_id=c.id ORDER BY latest.rowid DESC LIMIT 1) WHERE c.kind<>'edition-request' AND NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=c.id) AND (c.author=? OR b.owner=? OR EXISTS
      (SELECT 1 FROM collaborators a WHERE a.book_id=b.id AND a.user_id=?)
      OR ?=1)
      ORDER BY c.created_at DESC`).all(user.id, user.id, user.id, Number(canManageTasks));
    const tasks = canManageTasks ? this.db.prepare(`SELECT t.*,c.book_id,c.author,b.title,b.owner,
      ${publicationQueued} AS publicationQueued,(SELECT ac.owner FROM approval_cycles ac WHERE ac.task_id=t.id) AS requester FROM tasks t JOIN changes c ON c.id=t.change_id
      JOIN books b ON b.id=c.book_id WHERE NOT EXISTS (SELECT 1 FROM intake_holds h WHERE h.submission_id=t.change_id OR h.submission_id IN (SELECT tc.change_id FROM task_changes tc WHERE tc.task_id=t.id)) ORDER BY t.created_at DESC`).all() : [];
    const editionBooks = this.db.prepare(`SELECT b.* FROM books b WHERE ? OR owner=? OR EXISTS
      (SELECT 1 FROM changes c WHERE c.book_id=b.id AND c.author=? AND c.state='accepted' AND c.kind NOT IN ('edition-request','animation'))`).all(Number(canManageTasks),user.id,user.id);
    const needsRecheck = new Map();
    const editions = editionBooks.filter(visibleBook).map(book => {
      const pending = this.pendingEditionChanges(book.id);
      for (const request of pending) {
        const ids = request.items.filter(item => !this.currentAnnotation(request,item,book.revision)).map(item => item.id);
        if (ids.length) needsRecheck.set(request.change.id,ids);
      }
      const active = this.db.prepare(`SELECT t.id,t.kind,t.state, ${publicationQueued} AS publicationQueued FROM tasks t JOIN changes c ON c.id=t.change_id WHERE c.book_id=?
        AND t.state IN ('queued','running','stop_requested') ORDER BY t.rowid`).all(book.id);
      const activeTask = active.find(task => task.kind !== 'animation') ?? null;
      const activeAnimation = active.find(task => task.kind === 'animation');
      return {bookId:book.id,title:book.title,pendingCount:pending.length,activeTask,...(activeAnimation && {activeAnimation})};
    });
    return { user: { id: user.id, name: user.displayName || user.email }, books, editions,
      changes: changes.map(({processing_state, processing_updated_at, processing_error, ...change}) => {
        const cycle = this.cycles.present(this.cycles.read(change.id));
        const processing = processing_state && !(cycle?.phase === 'review' && ['manuscript','book-proposal'].includes(change.kind))
          ? {state:processing_state,updatedAt:processing_updated_at, ...(processing_error && {error:processing_error})} : null;
        return {...change,processing,payload:JSON.parse(change.payload),cycle,
          ...(needsRecheck.has(change.id) && {annotationsToRecheck:needsRecheck.get(change.id)})};
      }), tasks, canManageTasks, canManageUsers: canManageTasks,
      editionCycles: this.db.prepare("SELECT * FROM approval_cycles WHERE owner=? AND kind='edition' AND phase NOT IN ('completed','rejected')").all(user.id).map(row=>this.cycles.present(row)),
      collaborators: this.db.prepare(`SELECT c.book_id,p.id,p.email,p.name FROM collaborators c JOIN people p ON p.id=c.user_id
        JOIN books b ON b.id=c.book_id WHERE ? OR b.owner=?`).all(Number(canManageTasks),user.id),
      collaboratorInvitations: this.db.prepare(`SELECT i.book_id,i.email FROM collaborator_invitations i
        JOIN books b ON b.id=i.book_id WHERE ? OR b.owner=? ORDER BY i.rowid`).all(Number(canManageTasks),user.id),
      events: this.db.prepare(`SELECT e.*,COALESCE(NULLIF(trim(p.name),''),p.email) AS actor_name,
        COALESCE(NULLIF(trim(s.name),''),s.email) AS subject_name
        FROM events e JOIN books b ON b.id=e.book_id LEFT JOIN people p ON p.id=e.actor
        LEFT JOIN people s ON s.id=e.subject_user WHERE ? OR b.owner=? OR EXISTS
        (SELECT 1 FROM collaborators c WHERE c.book_id=b.id AND c.user_id=?) ORDER BY e.id DESC LIMIT 200`).all(Number(canManageTasks),user.id,user.id),
      executionAvailable: false };
  }
}
