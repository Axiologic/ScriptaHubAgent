import { catalogue } from "./catalogue-client.js";
import { showToast } from './notifications.js';
import './reading.js';
import { duplicateContributionMessage, hasRevisionInstructions, isPendingBookRequest, newSubmissionId } from './submission-policy.js?v=pending-books-1';
import { contributionFieldLabels, dashboardText } from './dashboard-copy.js?v=ethics-safety-1';
import { pendingStatus, renderSecurityFirewall } from './securityFirewall-review.js?v=intake-holds-1';
import { currentChangeStatus } from './change-status.js';
const root = new URL('../', import.meta.url);
const seenDuplicateNotices = new Set();
const t = (key, values) => dashboardText(document.documentElement.lang, key, values);
const content = document.querySelector('#dashboard-content');
const adminPanel = document.querySelector('#dashboard-admin-panel');
const adminContent = document.querySelector('#dashboard-admin-content');
const tabs = [...document.querySelectorAll('[data-view]')];
const adminTabs = [...adminPanel.querySelectorAll('[data-admin-view]')];
const administrationTab = document.querySelector('#dashboard-admin-tab');
const bookDialog = document.querySelector('#dashboard-book-dialog');
const bookDialogBody = document.querySelector('#dashboard-book-dialog-body');
const bookDialogTitle = document.querySelector('#dashboard-book-dialog-title');
const bookDialogBook = document.querySelector('#dashboard-book-dialog-book');
const bookDialogClose = bookDialog.querySelector('button');
let bookDialogSelection, bookDialogContentKey;
let data, view = 'books', adminView = 'settings', mutation = false, initialViewApplied = false;
let publishedBooks = [];
const disclosureStates = new Map();
const requestRowSnapshots = new WeakMap();
const requestTypes = {
  'book-proposal': 'Create book', manuscript: 'Create book', edit: 'Book corrections',
  fork: 'Create derived book', animation: 'Book animation', translation: 'Book translation',
  'librarian-feedback': 'Library feedback',
};
let refreshing = false;
let safetyVisit = 0, loadedSafetyVisit = 0, safetyRefreshQueued = false;

function refreshQueuedSafetyView() {
  if (refreshing || mutation || !safetyRefreshQueued) return;
  safetyRefreshQueued = false;
  if (view === 'admin' && adminView === 'securityFirewall') void refresh();
}
const editionSubmissionIds = new Map();
const bookSearch = element('label', undefined, 'form-field dashboard-book-search');
const bookSearchLabel = element('span');
const bookSearchInput = element('input');
bookSearchInput.type = 'search';
bookSearch.append(bookSearchLabel, bookSearchInput);
const bookList = element('div', undefined, 'dashboard-book-list');
const bookSearchStatus = element('p', undefined, 'dashboard-meta');
bookSearchStatus.setAttribute('role', 'status');
bookSearchInput.addEventListener('input', () => {
  filterBooks();
  syncNotificationTarget();
});
const states = { open: 'Awaiting review', accepted: 'Accepted', rejected: 'Rejected', queued: 'Queued', cancelled: 'Cancelled', running: 'Running', stop_requested: 'Stop requested', completed: 'Completed', failed: 'Failed' };

function element(tag, text, className) {
  const node = document.createElement(tag); if (text !== undefined) node.textContent = text;
  if (className) node.className = className; return node;
}
function button(text, action) {
  const node = element('button', t(text), 'button button-no-icon'); node.type = 'button'; node.addEventListener('click', action); return node;
}
function confirmAction(label, message, { askForReason = false } = {}) {
  const dialog = element('dialog', undefined, 'site-dialog site-dialog-confirmation');
  const header = element('header', undefined, 'site-dialog-header');
  const title = element('h2', t(label));
  title.id = 'dashboard-confirmation-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const close = element('button', undefined, 'site-icon-button site-dialog-close');
  close.type = 'button';
  close.setAttribute('aria-label', t('Close'));
  close.addEventListener('click', () => dialog.close());
  header.append(title, close);

  const form = element('form');
  form.method = 'dialog';
  const body = element('div', undefined, 'site-dialog-body');
  const reason = askForReason ? element('input') : null;
  if (reason) {
    reason.type = 'text';
    const field = element('label', undefined, 'form-field');
    field.append(element('span', message), reason);
    body.append(field);
  } else {
    const description = element('p', message);
    description.id = 'dashboard-confirmation-message';
    dialog.setAttribute('aria-describedby', description.id);
    body.append(description);
  }
  const actions = element('footer', undefined, 'site-dialog-footer site-dialog-actions');
  const cancel = button('Cancel', () => dialog.close());
  cancel.classList.add('button-quiet');
  const submit = element('button', t(label), 'button button-no-icon');
  submit.type = 'submit';
  submit.value = 'confirm';
  actions.append(cancel, submit);
  form.append(body, actions);
  dialog.append(header, form);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const confirmed = dialog.returnValue === 'confirm';
      dialog.remove();
      resolve(reason ? (confirmed ? reason.value : null) : confirmed);
    }, { once: true });
    dialog.showModal();
    (reason || cancel).focus();
  });
}

function lineIcon(shape) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg','svg');
  for (const [name,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) icon.setAttribute(name,value);
  const path = document.createElementNS(icon.namespaceURI,'path');
  path.setAttribute('d',shape);
  icon.append(path);
  return icon;
}
function reviewButton(decision, action) {
  const label = t(decision === 'accept' ? 'Approve' : 'Reject');
  const node = element('button', undefined, 'site-icon-button dashboard-review-action');
  node.type = 'button';node.dataset.decision = decision;node.title = label;node.setAttribute('aria-label',label);
  node.append(lineIcon(decision === 'accept' ? 'M7 10H3v11h4zM7 10l5-7a2 2 0 0 1 2 2v4h5a2 2 0 0 1 2 2l-1 8a2 2 0 0 1-2 2H7z' : 'M7 14H3V3h4zM7 14l5 7a2 2 0 0 0 2-2v-4h5a2 2 0 0 0 2-2l-1-8a2 2 0 0 0-2-2H7z'));
  node.addEventListener('click',action);return node;
}
function annotationState(decision) {
  const [state, label, icon] = decision === 'accept' ? ['accepted', 'Approved', 'm5 12 4 4L19 6']
    : decision === 'reject' ? ['rejected', 'Rejected', 'm6 6 12 12M18 6 6 18']
      : ['open', 'Awaiting review', 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'];
  const badge = element('span', t(label), 'dashboard-state dashboard-annotation-state');
  badge.dataset.state = state;
  badge.prepend(lineIcon(icon));
  return badge;
}
function disclosure(key, className, defaultOpen = false) {
  const node = element('details', undefined, className);
  node.dataset.disclosureKey = key;
  node.open = disclosureStates.get(key) ?? defaultOpen;
  node.addEventListener('toggle', () => {
    if (node.isConnected) disclosureStates.set(key, node.open);
  });
  return node;
}
function detail(label, key, defaultOpen) { const node = disclosure(key, undefined, defaultOpen); node.append(element('summary', t(label))); return node; }
function date(value) { return new Date(value).toLocaleString(document.documentElement.lang); }
async function api(endpoint = '', body) {
  const response = await fetch(new URL(`api/dashboard${endpoint}`, root), { credentials: 'same-origin', cache: 'no-store',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  if (response.status === 401) throw Error(t('Your session expired. Sign in again to continue.'));
  const result = await response.json(); if (!response.ok) throw Error(t(result.error || 'Request failed')); return result;
}
async function load({ background = false } = {}) {
  const visit = safetyVisit;
  const overview = await api();
  const changed = JSON.stringify(overview) !== JSON.stringify(data);
  // Stable polling responses must not replace disclosures or in-progress review controls.
  if (background && !changed) return;
  const ids = [...new Set([...overview.books.map(book => book.id),
    ...overview.changes.map(change => change.book_id), ...overview.tasks.map(task => task.book_id),
    ...(overview.intake || []).filter(item => item.own).map(item => item.bookId)].filter(Boolean))];
  const pages = [];
  for (let offset = 0; offset < ids.length; offset += 40) {
    pages.push(catalogue('summaries', { id: ids.slice(offset, offset + 40) }));
  }
  const summaries = await Promise.allSettled(pages);
  const failed = summaries.find(page => page.status === 'rejected');
  if (failed && !background) showToast(failed.reason.message, 'error');
  data = overview;
  loadedSafetyVisit = visit;
  publishedBooks = summaries.flatMap(page => page.status === 'fulfilled' ? page.value.books : []);
  render();
  for (const { duplicateNoticeId } of overview.intake ?? []) {
    if (!duplicateNoticeId || seenDuplicateNotices.has(duplicateNoticeId)) continue;
    seenDuplicateNotices.add(duplicateNoticeId);
    try {
      const notice = 'scriptahub:duplicate:' + duplicateNoticeId;
      if (sessionStorage.getItem(notice)) continue;
      sessionStorage.setItem(notice, '1');
    } catch { /* The in-memory record still prevents repeated notifications on this page. */ }
    showToast(duplicateContributionMessage(document.documentElement.lang), 'info');
  }
  if (!initialViewApplied) {
    initialViewApplied = true;
    const query = new URL(location.href).searchParams;
    const requested = query.get('tab');
    const nestedTab = adminTabs.find(tab => tab.dataset.adminView === requested);
    const tab = nestedTab ? administrationTab : tabs.find(tab => tab.dataset.view === requested);
    if (requested) selectView(tab && !tab.hidden ? tab : tabs[0], nestedTab ? requested : query.get('section') || 'settings', true);
    if (view === 'books' && ['collaborators','requests'].includes(query.get('dialog'))) {
      [...bookList.querySelectorAll(`[data-book-dialog="${query.get('dialog')}"]`)]
        .find(action => action.dataset.bookId === query.get('book'))?.click();
      const url = new URL(location.href);
      url.searchParams.delete('dialog');
      history.replaceState(history.state, '', url);
    }
    syncNotificationTarget();
  }
}
async function refresh({ background = false } = {}) {
  if (refreshing || mutation) return;
  refreshing = true;
  const control = document.querySelector('#refresh'); control.disabled = true;
  const panel = view === 'admin' ? adminContent : content;
  const points = !background && view === 'points' ? dashboardSections.get('points') : null;
  if (!background) panel.setAttribute('aria-busy', 'true');
  try {
    await load({background});
    if (points && view === 'points') await refreshPoints(points);
  } catch (error) { if (!background) showToast(error.message, 'error'); }
  finally { refreshing = false; control.disabled = false; if (!background) panel.setAttribute('aria-busy', 'false'); refreshQueuedSafetyView(); }
}
async function mutate(endpoint, body) {
  if (mutation) return false; mutation = true;
  const panel = view === 'admin' ? adminContent : content;
  const buttons = [...panel.querySelectorAll('button'), ...bookDialogBody.querySelectorAll('button')];
  const controls = new Map(buttons.map(node=>[node,node.disabled]));
  for (const node of controls.keys()) node.disabled = true;
  try {
    const result = await api(endpoint, body);await load();
    const notification = endpoint === '/editions' ? 'New edition requested.'
      : endpoint === '/review' ? result.state === 'accepted'
        ? result.task ? 'Proposal approved and queued.' : 'Proposal approved. Submit a new edition when ready.'
        : 'Proposal rejected.' : endpoint === '/access' && result.state === 'invited'
          ? 'Invitation saved.' : 'Saved.';
    showToast(t(notification), 'success');return true;
  } catch (error) { showToast(error.message, 'error');return false; }
  finally { mutation = false;for (const [node,disabled] of controls) if(node.isConnected) node.disabled = disabled; refreshQueuedSafetyView(); }
}

function card(title, state, subtitle, heading = 'h2') {
  const node = element('article', undefined, 'dashboard-card');
  const header = element('div', undefined, 'dashboard-card-header');
  const copy = element('div', undefined, 'dashboard-card-copy');
  copy.append(element(heading, title));
  if (subtitle) copy.append(element('p', subtitle, 'dashboard-meta'));
  header.append(copy);
  if (state) header.append(element('span', t(state), 'dashboard-state'));
  node.append(header); return node;
}
async function suggest(book) {
  try {
    const { book: published } = await catalogue('book', { id: book.id }).catch(error => {
      if (error.status !== 404) throw error;
      void refresh();
      return {};
    });
    if (!published) {
      showToast(t('Suggestions are available once the book has a published edition.'), 'info');
      return;
    }
    const url = new URL('feedback/index.html', root);
    url.search = new URLSearchParams({ book: published.directory, lang: document.documentElement.lang });
    location.assign(url.href);
  } catch (error) { showToast(error.message, 'error'); }
}
function bookCardHeader(title, bookId, fallbackId = bookId) {
  const node = card(title, null);
  node.classList.add('dashboard-book-card');
  const header = node.querySelector('.dashboard-card-header');
  header.classList.add('dashboard-book-hero');
  const copy = header.querySelector('.dashboard-card-copy');
  const catalogueBook = publishedBooks.find(item => item.id === bookId);
  const presentation = catalogueBook && ScriptaBookView.model(catalogueBook);
  const cover = element('img', undefined, 'dashboard-book-cover');
  cover.alt = '';
  cover.loading = 'lazy';
  cover.decoding = 'async';
  cover.dataset.bookCover = '';
  cover.dataset.bookId = fallbackId;
  if (presentation?.thumbnail) cover.src = presentation.thumbnail;
  header.prepend(cover);
  if (presentation?.category) copy.prepend(element('p', presentation.category, 'eyebrow dashboard-book-category'));
  if (presentation?.subtitle) copy.append(element('p', presentation.subtitle, 'dashboard-book-subtitle'));
  return {node, header, copy, presentation};
}

function bookNotice(status, subtitle, tone = 'info') {
  const notice = element('div', undefined, 'dashboard-book-notice');
  notice.dataset.tone = tone;
  notice.append(element('p', t(status)));
  if (subtitle) notice.append(element('p', subtitle, 'dashboard-meta'));
  return notice;
}

function requestCaption(item) {
  return `${t(requestTypes[item.kind] || 'Library feedback')} · ${date(item.createdAt)}`;
}

function pendingRequestCard(label, state, subtitle, _heading, item) {
  const title = catalogueTitle(item.bookId, item.title || label);
  const {node, header, presentation, copy} = bookCardHeader(title, item.bookId, item.bookId || item.submissionId);
  header.classList.add('dashboard-book-hero-request');
  const notices = element('div', undefined, 'dashboard-book-notices');
  notices.append(bookNotice(state, item.title || item.bookId ? requestCaption(item) : subtitle,
    item.state === 'rejected' ? 'error' : 'info'));
  header.prepend(notices);
  if (presentation?.description) copy.append(element('p', presentation.description, 'dashboard-book-description'));
  return node;
}

function bookCard(book, edition, editionCycle, requests, pending = []) {
  const owner = book.owner === data.user.id;
  const canManage = owner || data.canManageTasks;
  const title = catalogueTitle(book.id, book.title);
  const creation = book.creation, cycle = creation?.cycle;
  const publishedBook = Boolean(book.revision || book.origin === 'catalogue');
  const status = cycle?.phase === 'funding' ? cycleCopy.funding
    : creation?.state === 'running' && creation.publicationQueued ? 'Awaiting publication' : states[creation?.state];
  const origin = t(book.origin === 'catalogue' ? 'Imported book' : 'Created book');
  const {node, header, copy, presentation} = bookCardHeader(title, book.id);
  if (new URL(location.href).searchParams.get('book') === book.id) node.classList.add('dashboard-book-new');
  if (!book.contributionOnly) {
    const meta = element('div', undefined, 'dashboard-meta dashboard-book-meta');
    meta.append(bookOwnership(owner, canManage), element('span', publishedBook
      ? t('Accepted revision {revision} · {origin}', {revision:book.revision, origin})
      : origin));
    copy.append(meta);
  }
  if (presentation?.description) copy.append(element('p', presentation.description, 'dashboard-book-description'));
  const actions = element('div', undefined, 'dashboard-actions');
  if (publishedBook || book.contributionOnly) {
    const link = viewBookLink(book.id);
    if (link) {
      link.classList.add('button', 'button-quiet', 'button-no-icon');
      actions.append(link);
    }
    if (publishedBook && !book.contributionOnly) {
      const suggestChange = button('Propose changes', () => suggest(book));
      suggestChange.classList.add('button-quiet');
      actions.append(suggestChange);
    }
  }
  const editionMessages = edition && (edition.pendingCount > 0 || edition.activeTask || edition.activeAnimation || editionCycle)
    && appendEditionActions(actions, edition, editionCycle, publishedBook ? null : creation?.taskId);
  const notices = element('div', undefined, 'dashboard-book-notices');
  if (!publishedBook && (status || cycle?.phase === 'retryable' || creation?.error)) {
    const notice = element('div', undefined, 'dashboard-book-notice');
    notice.dataset.tone = creation?.error || creation?.state === 'failed' ? 'error'
      : cycle?.phase === 'retryable' ? 'warning' : 'info';
    if (cycle?.phase === 'retryable') addCycleState(notice,cycle,owner || (canManage && cycle.cost === 0),actions);
    else if (status) notice.append(element('p',t(status)));
    if (creation?.error && (cycle?.phase !== 'retryable' || creation.error !== cycle.issue)) {
      notice.append(element('p',creation.error));
    }
    notices.append(notice);
  }
  if (editionMessages) notices.append(editionMessages);
  for (const item of pending) notices.append(bookNotice(pendingStatus(item), requestCaption(item)));
  if (notices.childElementCount) header.prepend(notices);
  if (requests) actions.append(bookDialogAction(book.id, 'requests', 'Editorial requests'));
  if (canManage && !book.contributionOnly) actions.append(bookDialogAction(book.id, 'collaborators', 'Collaborators'));
  if (actions.childElementCount) {
    const controls = element('div', undefined, 'dashboard-book-actions');
    controls.append(actions);
    header.append(controls);
  }

  return node;
}

function bookDialogAction(bookId, kind, label) {
  const opener = button(label, () => {
    bookDialogSelection = {bookId, kind, label};
    if (syncBookDialog()) {
      bookDialog.showModal();
      syncNotificationTarget();
    }
    else bookDialogSelection = null;
  });
  opener.classList.add('button-quiet');
  opener.dataset.bookDialog = kind;
  opener.dataset.bookId = bookId;
  opener.setAttribute('aria-haspopup', 'dialog');
  opener.setAttribute('aria-controls', bookDialog.id);
  return opener;
}

function syncBookDialog() {
  if (!bookDialogSelection) return false;
  const {bookId, kind, label} = bookDialogSelection;
  const book = data.books.find(item => item.id === bookId);
  const requests = kind === 'requests' && data.changes.filter(item => item.book_id === bookId);
  const collaborators = kind === 'collaborators' && book && (data.canManageTasks || book.owner === data.user.id)
    && data.collaborators.filter(item => item.book_id === bookId);
  const invitations = collaborators && (data.collaboratorInvitations || []).filter(item => item.book_id === bookId);
  if (view !== 'books' || (!requests?.length && !collaborators)) {
    bookDialog.close();
    return false;
  }
  const title = catalogueTitle(bookId, book?.title || (requests && requests[0].title));
  const key = JSON.stringify([bookId, kind, title, document.documentElement.lang, requests, collaborators, invitations, data.canManageTasks, data.user.id]);
  if (key === bookDialogContentKey) return true;
  for (const node of bookDialogBody.querySelectorAll('details[data-disclosure-key]')) {
    disclosureStates.set(node.dataset.disclosureKey, node.open);
  }
  const focused = document.activeElement;
  bookDialog.dataset.kind = kind;
  bookDialogTitle.textContent = t(label);
  bookDialogBook.textContent = title;
  if (requests) {
    const list = requestList(requests, {showBookLink:false, showStatus:true, openDetails:true, list:bookDialogBody.firstElementChild});
    if (list.parentElement !== bookDialogBody) bookDialogBody.replaceChildren(list);
  } else {
    bookDialogBody.replaceChildren(collaboratorSection(bookId, collaborators, invitations));
  }
  if (focused && !focused.isConnected) bookDialogClose.focus();
  bookDialogContentKey = key;
  return true;
}

bookDialogClose.addEventListener('click', () => bookDialog.close());
bookDialog.addEventListener('close', () => {
  const previous = bookDialogSelection;
  bookDialogSelection = bookDialogContentKey = null;
  bookDialogBody.replaceChildren();
  syncNotificationTarget();
  if (previous && view === 'books') {
    const opener = [...bookList.querySelectorAll('[data-book-dialog]')]
      .find(node => node.dataset.bookDialog === previous.kind && node.dataset.bookId === previous.bookId);
    (opener || bookSearchInput).focus();
  }
});

function bookOwnership(owner, canManage) {
  const ownership = element('span', undefined, 'dashboard-ownership');
  ownership.title = t(owner ? 'Your book' : canManage ? 'Managed as administrator' : 'Shared with you');
  ownership.setAttribute('role', 'img');
  ownership.setAttribute('aria-label', ownership.title);
  const shape = owner
    ? '<path d="M14 3H5a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h7M3 19a2 2 0 0 0 2 2h6M7 3v7l2-1 2 1V3"/><circle cx="18" cy="13" r="2.5"/><path d="M13 22v-1a5 5 0 0 1 10 0v1"/>'
    : '<path d="M18 11V3H5a2 2 0 0 0-2 2v16a2 2 0 0 1 2-2h10M3 21a2 2 0 0 0 2 2h10M7 3v8l3-2 3 2V3"/><path d="m23 7 5-5a3 3 0 0 1 4 4l-6 6a2 2 0 0 1-3-3l5-5"/><circle cx="22" cy="17" r="2.5"/><circle cx="29" cy="17" r="2.5"/><path d="M17 26v-1a5 5 0 0 1 10 0v1m2-5a5 5 0 0 1 5 4v1"/>';
  ownership.classList.toggle('is-shared', !owner);
  ownership.innerHTML = `<svg viewBox="${owner ? '0 0 26 26' : '0 0 36 28'}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shape}</svg>`;
  return ownership;
}

function collaboratorSection(bookId, collaborators, invitations) {
  const access = element('div', undefined, 'dashboard-book-collaborators');
  access.append(element('p', t('Collaborators can view this book’s editorial requests and propose changes.'), 'dashboard-meta'));
  for (const person of collaborators) {
    const row = element('div', undefined, 'dashboard-collaborator');
    row.append(element('span', person.name || person.email));
    row.append(button('Remove access', async () => {
      if (await confirmAction('Remove access', t('Remove access for {name}?', { name: person.name || person.email }))) void mutate('/access', { bookId, email: person.email, remove: true });
    })); access.append(row);
  }
  for (const invitation of invitations) {
    const row = element('div', undefined, 'dashboard-collaborator');
    const details = element('div');
    details.append(element('span', invitation.email), element('p', t('Invitation pending'), 'dashboard-meta'));
    row.append(details, button('Revoke invitation', async () => {
      if (await confirmAction('Revoke invitation', t('Revoke the invitation for {name}?', { name: invitation.email }))) {
        await mutate('/access', { bookId, email: invitation.email, remove: true, invitationOnly: true });
      }
    }));
    access.append(row);
  }
  const invite = element('form', undefined, 'dashboard-collaborator-form');
  const label = element('label', undefined, 'form-field');
  const input = element('input');
  const hint = element('p', t('People without a ScriptaHub account receive an email invitation.'), 'dashboard-meta');
  hint.id = 'dashboard-collaborator-email-hint';
  input.type = 'email'; input.required = true; input.maxLength = 320;
  input.setAttribute('aria-describedby', hint.id);
  label.append(element('span', t('Account email')), input);
  const add = element('button', t('Add collaborator'), 'button button-no-icon');
  add.type = 'submit';
  invite.append(label, add, hint);
  invite.addEventListener('submit', async event => {
    event.preventDefault();
    if (await mutate('/access', { bookId, email: input.value })) invite.reset();
  });
  access.append(invite);
  return access;
}
const cycleCopy = {
  funding: 'Confirming credits',
  active: 'Processing',
  rewarding: 'Applying reward',
  awaiting_publication: 'Approved, awaiting edition publication',
  published: 'Edition published, applying reward',
  restoring: 'Restoring request and credits',
  retryable: 'Ready to try again',
};
function addCycleState(node, cycle, owner, actions) {
  if (!cycle || !cycleCopy[cycle.phase]) return;
  node.append(element('p', t(cycleCopy[cycle.phase]), 'dashboard-meta'));
  if (cycle.issue) node.append(element('p', cycle.missing ? t('You need {count} more credits.', {count:cycle.missing}) : t(cycle.issue), 'dashboard-meta'));
  if (owner && cycle.missing && data.isBetaVersion !== false) node.append(element('p', t('ScriptaHub is in beta. Contact a platform administrator for additional credits.'), 'dashboard-meta'));
  if (actions && owner && cycle.phase === 'retryable') actions.append(button('Try again', () => void mutate('/retry',{cycleId:cycle.id,attempt:cycle.attempt})));
}
function viewBookLink(bookId) {
  const book = publishedBooks.find(item => item.id === bookId);
  const language = document.documentElement.lang;
  const editions = book?.editions || {};
  const page = editions[language]?.book || editions.en?.book || Object.values(editions).find(edition => edition.book)?.book;
  if (!page) return null;
  const url = new URL(page, root);
  url.searchParams.set('lang', language);
  const link = element('a', t('View book'), 'dashboard-view-book');
  link.href = url.href;
  return link;
}
function changeCard(change, {showBookLink, showStatus, openDetails}) {
  const revision = t('{date} · Based on revision {revision}', {date:date(change.created_at), revision:change.base_revision});
  const subtitle = showStatus ? `${t(requestTypes[change.kind] || 'Other request')} · ${revision}` : revision;
  const node = card(change.author_name || t('Account unavailable'), null, subtitle, 'h3');
  const statuses = element('div', undefined, 'dashboard-change-statuses');
  const current=currentChangeStatus(change);
  node.classList.remove('dashboard-card');
  node.classList.add('dashboard-change-card');node.dataset.state=current.state;
  if (showStatus) statuses.append(element('span', t(current.label), 'dashboard-state'));
  const link = showBookLink && viewBookLink(change.book_id);
  if (link) statuses.append(link);
  if (statuses.childElementCount) node.querySelector('.dashboard-card-header').append(statuses);
  const information = detail('View proposed changes and documents', `change:${change.id}:information`, openDetails);
  let annotations=[];
  try { annotations=JSON.parse(change.payload.metadata.values.annotations || '[]'); } catch { /* Older text contributions have no annotations. */ }
  const editorial = ['manuscript','book-proposal'].includes(change.kind) && change.cycle;
  const canReview = change.state === 'open'
    && (data.canManageTasks || change.owner === data.user.id)
    && (change.kind !== 'animation' || !change.cycle || change.cycle.phase === 'review')
    && (!editorial || (data.canManageTasks && change.cycle.phase === 'review'));
  const retryActions = change.kind === 'animation' ? element('div', undefined, 'dashboard-actions') : null;
  addCycleState(node,change.cycle,change.author === data.user.id
    || (Boolean(change.book_id) && change.cycle?.cost === 0 && (data.canManageTasks || change.owner === data.user.id)), retryActions);
  if (retryActions?.childElementCount) node.append(retryActions);
  const decisions={...(change.payload.annotationDecisions || {})}, selected=new Set();
  if (annotations.length) {
    const controls=element('div',undefined,'dashboard-actions dashboard-annotation-bulk');
    const all=element('input');all.type='checkbox';
    const label=element('label',t('Select all annotations'));label.prepend(all);controls.append(label);
    const checks=[];
    const bulk=decision=>{for(const [id,select] of checks)if(selected.has(id)){decisions[id]=decision;select.value=decision;}};
    if(canReview){controls.append(button('Approve selected',()=>bulk('accept')),button('Reject selected',()=>bulk('reject')));information.append(controls);}
    all.onchange=()=>{for(const [id,,check] of checks){check.checked=all.checked;if(all.checked)selected.add(id);else selected.delete(id);}};
    for(const item of annotations){
      const row = element('article', undefined, 'dashboard-annotation');
      const header = element('header', undefined, 'dashboard-annotation-header');
      const passage = button('View passage', async () => {
        try {
          const { book } = await catalogue('book', { id: change.book_id });
          if(!book)throw Error('This book is not available in the catalogue.');
          const url=globalThis.ScriptaReading.readingUrl(book,item.language,'read',document.documentElement.lang,root);
          const confirm = change.payload.annotationAnchors?.[item.id];
          const anchor = confirm?.revision === change.book_revision ? confirm.anchor : item;
          if(!url||url.searchParams.get('id')!==anchor.edition)throw Error('The annotated edition has changed. Review the original quotation shown here.');
          url.hash=new URLSearchParams({quote:anchor.quote,prefix:anchor.prefix||'',suffix:anchor.suffix||'',start:String(anchor.start)}).toString();
          window.open(url.href,'_blank','noopener');
        }catch(error){showToast(error.message, 'error');}
      });
      passage.classList.add('button-quiet');
      if (change.annotationsToRecheck?.includes(item.id)) {
        header.append(element('strong',t('Needs recheck'),'dashboard-meta'));
        const book = publishedBooks.find(book => book.id === change.book_id);
        if (book && (data.canManageTasks || change.owner === data.user.id)) {
          const url = new URL('feedback/index.html',root);
          url.search = new URLSearchParams({book:book.directory,lang:document.documentElement.lang,mode:'revision',
            recheck:change.id,annotation:item.id});
          const reopen = element('a',t('Select passage in current edition'),'button button-quiet');
          reopen.href = url.href;
          header.append(reopen);
        }
      } else header.append(annotationState(decisions[item.id]), passage);

      const comparison = element('div', undefined, 'dashboard-annotation-comparison');
      const original = element('div', undefined, 'dashboard-annotation-original');
      original.append(element('p', t('Original passage'), 'dashboard-annotation-label'), element('blockquote', item.quote));
      const correction = element('div', undefined, 'dashboard-annotation-correction');
      correction.append(element('p', t('Suggested correction'), 'dashboard-annotation-label'), element('p', item.feedback));
      if (item.sources) correction.append(element('p', item.sources, 'dashboard-meta'));
      comparison.append(original, correction);
      row.append(header, element('p', `${item.section || item.edition} · ${item.kind}`, 'dashboard-meta'), comparison);
      if(canReview){
        const check=element('input');check.type='checkbox';check.onchange=()=>{if(check.checked)selected.add(item.id);else selected.delete(item.id);all.checked=selected.size===annotations.length;all.indeterminate=selected.size>0&&selected.size<annotations.length;};
        const checkLabel = element('label', t('Select annotation'));
        checkLabel.prepend(check);
        const select=element('select');select.setAttribute('aria-label',t('Annotation decision'));
        for(const [value,text]of [['','Awaiting decision'],['accept','Approve'],['reject','Reject']]){const option=element('option',t(text));option.value=value;select.append(option);}
        select.value=decisions[item.id]||'';select.onchange=()=>{decisions[item.id]=select.value;};checks.push([item.id,select,check]);
        const footer = element('div', undefined, 'dashboard-annotation-controls');
        footer.append(checkLabel, select);
        row.append(footer);
      }
      information.append(row);
    }
  }
  const values = change.payload.metadata.values;
  const mixed = annotations.length && hasRevisionInstructions(values);
  let generalReview;
  const facts = element('dl',undefined,'dashboard-contribution-facts');
  const narrative = element('div',undefined,'dashboard-contribution-story');
  const instructionNames = new Set(['audience','purpose','scope','structure','viewpoints','qualityCriteria']);
  for (const [name,value] of Object.entries(values)) {
    if (!value || ['annotations','baseRevision','annotationDraftKey','coverMode'].includes(name)) continue;
    if (name === 'prompt' && values.description && ['book-proposal','manuscript'].includes(change.kind)) continue;
    const label = t(Object.hasOwn(contributionFieldLabels, name) ? contributionFieldLabels[name] : name);
    if (['description','prompt','instructions','feedback','sources','note','request','expectations','coverDescription'].includes(name)) {
      const section = element('section');
      section.append(element('h3',label),element('p',value));
      narrative.append(section);
    } else {
      const row = element('div');
      const content = instructionNames.has(name) ? value.split('; ').join(' · ') : value;
      row.append(element('dt',label),element('dd',content));
      facts.append(row);
    }
  }
  if (facts.childElementCount) information.append(facts);
  if (mixed) {
    narrative.prepend(element('h3', t('General changes')));
    if (canReview) {
      generalReview = element('select');
      generalReview.setAttribute('aria-label', t('Decision on general changes'));
      for (const [value, label] of [['', 'Awaiting decision'], ['accept', 'Approve'], ['reject', 'Reject']]) {
        const option = element('option', t(label));
        option.value = value;
        generalReview.append(option);
      }
      narrative.append(generalReview);
    } else {
      const decision = change.state === 'accepted' ? 'accept' : change.state === 'rejected' ? 'reject' : '';
      narrative.append(annotationState(change.payload.generalDecision || decision));
    }
  }
  if (narrative.childElementCount) information.append(narrative);
  change.payload.files.forEach((file, index) => {
    const link = element('a', file.originalName); link.href = new URL(`api/dashboard/files/${change.id}/${index}`, root);
    const row = element('p'); row.append(link); information.append(row);
  });
  node.append(information);
  if (change.decision_note) node.append(element('p', change.decision_note));
  if (change.processing?.error && change.processing.error !== change.decision_note) {
    node.append(element('p', change.processing.error));
  }
  if (canReview && annotations.length) {
    const actions=element('div',undefined,'dashboard-actions');
    actions.append(button('Finish review',async()=>{
      if(annotations.some(item=>!['accept','reject'].includes(decisions[item.id]))){showToast(t('Approve or reject every annotation before finishing.'), 'error');return;}
      if (generalReview && !generalReview.value) {
        showToast(t('Approve or reject the general changes before finishing.'), 'error');
        generalReview.focus();
        return;
      }
      if(await confirmAction('Finish review', t('Finish this review? Approved changes will wait for a new edition.'))) void mutate('/review',{changeId:change.id,decision:generalReview?.value || 'accept',annotationDecisions:decisions});
    }));node.append(actions);
  } else if (canReview) {
    const actions = element('div', undefined, 'dashboard-actions dashboard-review-actions');
    actions.append(reviewButton('accept', async () => {
      if (await confirmAction('Approve', t('Approve this proposal?'))) void mutate('/review', { changeId: change.id, attempt:change.cycle?.attempt, decision: 'accept' });
    }), reviewButton('reject', async () => {
      const note = await confirmAction('Reject', t('Reason for rejection (optional)'), { askForReason: true });
      if (note !== null) void mutate('/review', { changeId: change.id, attempt:change.cycle?.attempt, decision: 'reject', note });
    })); node.append(actions);
  }
  return node;
}
function catalogueTitle(bookId, fallback) {
  const title = publishedBooks.find(book => book.id === bookId)?.title;
  if (typeof title === 'string') return title || fallback;
  return title?.[document.documentElement.lang] || title?.en || Object.values(title || {}).find(Boolean) || fallback;
}
const taskKinds = { 'book-proposal': 'Book proposal', manuscript: 'Manuscript', edit: 'Edit', fork: 'Derived book', animation: 'Animation', translation: 'Translation', 'librarian-feedback': 'Library feedback' };

function pendingBookCard(item, withCover = false) {
  const title = item.title || t(taskKinds[item.kind]);
  const details = [t(taskKinds[item.kind]), date(item.createdAt)];
  if (item.documentCount) details.push(t('Documents') + ': ' + item.documentCount);
  if (item.bookLanguage) details.push(new Intl.DisplayNames([document.documentElement.lang || 'en'], {type:'language'}).of(item.bookLanguage));
  const subtitle = details.join(' · ');
  if (!withCover) {
    const row = card(title, pendingStatus(item), subtitle);
    row.classList.add('dashboard-task-card');
    return row;
  }
  const { node, header, copy } = bookCardHeader(title, undefined, item.submissionId);
  header.classList.add('dashboard-book-hero-request');
  copy.classList.add('dashboard-pending-copy');
  copy.append(element('p', subtitle, 'dashboard-meta'), element('span', t(pendingStatus(item)), 'dashboard-state'));
  node.dataset.searchTitle = searchableTitle(title);
  return node;
}

function pendingBooks() {
  const admitted = new Set(data.changes.map(change => change.id));
  return (data.intake || []).filter(item => (item.own || data.canManageTasks)
    && isPendingBookRequest(item) && !admitted.has(item.submissionId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function taskCard(task) {
  const node = card(catalogueTitle(task.book_id, task.title), null, `${t(taskKinds[task.kind] || task.kind)} · ${date(task.created_at)}`);
  node.classList.add('dashboard-task-card');
  const header = node.querySelector('.dashboard-card-header');
  if (states[task.state]) {
    const label = task.state === 'running' && task.publicationQueued ? 'Awaiting publication' : states[task.state];
    header.append(element('span', t(label), 'dashboard-state'));
  }
  if (task.state === 'queued') header.append(element('p', t('Waiting for a scheduled or manual processing run.'), 'dashboard-meta dashboard-task-note'));
  const canManage = task.owner === data.user.id || task.requester === data.user.id || data.canManageTasks;
  if (canManage && ['queued', 'running'].includes(task.state)) {
    const queued = task.state === 'queued';
    const label = queued ? 'Cancel task' : 'Stop task';
    const action = button(label, async () => {
      const message = queued ? 'Cancel this queued task? The accepted change remains in history.'
        : 'Request stopping this task? Work already published cannot be undone.';
      if (await confirmAction(label, t(message))) void mutate('/cancel', { taskId: task.id });
    });
    action.classList.add('dashboard-task-action');
    header.append(action);
  }
  if (task.error) node.append(element('p', task.error));
  if (task.result) node.append(element('p', task.result));
  return node;
}

async function requestEdition(bookId) {
  const edition=data.editions.find(item=>item.bookId===bookId);
  if (!edition?.pendingCount || edition.activeTask || mutation) return;
  const cycle = data.editionCycles.findLast(item => item.bookId === bookId);
  if (cycle && (cycle.phase !== 'retryable' || cycle.missing > 0)) return;
  const confirmedCost = cycle?.cost ?? (data.pointsPolicy?.editionCost || 0);
  if (!(await confirmAction('Submit new edition', t('Use {count} credits to create this edition?', {count:confirmedCost})))) return;
  if (cycle) {
    await mutate('/retry', {cycleId:cycle.id,attempt:cycle.attempt});
    return;
  }
  if(!editionSubmissionIds.has(bookId))editionSubmissionIds.set(bookId,newSubmissionId());
  if(await mutate('/editions',{bookId,submissionId:editionSubmissionIds.get(bookId),confirmedCost}))editionSubmissionIds.delete(bookId);
}
function appendEditionActions(actions, edition, cycle, creationTaskId) {
  const messages = element('div', undefined, 'dashboard-book-notice');
  messages.id = `dashboard-edition-status-${edition.bookId}`;
  messages.dataset.tone = cycle?.issue ? (cycle.missing ? 'warning' : 'error') : 'info';
  if (edition.activeAnimation) {
    const animation = edition.activeAnimation;
    const status = animation.publicationQueued ? 'Awaiting publication' : states[animation.state];
    messages.append(element('p', t('Book animation') + ' · ' + t(status), 'dashboard-meta'));
  }
  if (edition.activeTask && edition.activeTask.id !== creationTaskId) {
    const label = edition.activeTask.state === 'running' && edition.activeTask.publicationQueued
      ? 'Awaiting publication' : 'An edition is already pending or running.';
    messages.append(element('p', t(label), 'dashboard-meta'));
  } else if (edition.pendingCount > 0) {
    messages.append(element('p', t('Approved changes awaiting publication: {count}', {count:edition.pendingCount}), 'dashboard-meta'));
  }
  if (!edition.activeTask || cycle?.phase !== 'active') addCycleState(messages, cycle, true);
  const submit = button('Request edition with approved changes', () => void requestEdition(edition.bookId));
  submit.disabled = !edition.pendingCount || Boolean(edition.activeTask || (cycle && cycle.phase !== 'retryable') || cycle?.missing > 0);
  submit.setAttribute('aria-describedby', messages.id);
  if (!submit.disabled) {
    messages.append(element('p', t('Edition cost: {count} credits', {count:cycle?.cost ?? (data.pointsPolicy?.editionCost || 0)}), 'dashboard-meta'));
  }
  if (edition.pendingCount > 0) actions.append(submit);
  return messages.childElementCount ? messages : null;
}

function groupRequests(changes) {
  const groups = new Map();
  for (const change of changes) {
    const key = change.book_id || null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(change);
  }
  return groups;
}

function requestList(requests, {showBookLink = true, showStatus = false, openDetails = false, list} = {}) {
  list ||= element('div', undefined, 'dashboard-change-group-list');
  const existing = new Map([...list.children].map(node => [node.dataset.changeId, node]));
  const rows = requests.map(change => {
    const previous = existing.get(change.id);
    const snapshot = JSON.stringify([change, document.documentElement.lang, data.user.id, data.canManageTasks]);
    if (previous && requestRowSnapshots.get(previous) === snapshot) {
      existing.delete(change.id);
      return previous;
    }
    const row = changeCard(change, {showBookLink, showStatus, openDetails});
    row.dataset.changeId = change.id;
    requestRowSnapshots.set(row, snapshot);
    return row;
  });
  for (const row of existing.values()) row.remove();
  for (const [index, row] of rows.entries()) {
    const atIndex = list.children[index] || null;
    if (row !== atIndex) list.insertBefore(row, atIndex);
  }
  return list;
}

function requestGroup(requests, label, key) {
  const section = disclosure(key, 'dashboard-change-group');
  const header = element('summary', undefined, 'dashboard-change-group-heading');
  const title = element('h2');
  const titleText = element('span', label, 'dashboard-change-group-title');
  const typeCounts = new Map();
  for (const request of requests) {
    const label = requestTypes[request.kind] || 'Other request';
    typeCounts.set(label, (typeCounts.get(label) || 0) + 1);
  }
  const stateCounts = new Map();
  for (const request of requests) {
    const status = currentChangeStatus(request);
    const summary = stateCounts.get(status.state) || {label:status.label,count:0};
    summary.count++;stateCounts.set(status.state,summary);
  }
  const stateSummary = element('span', undefined, 'dashboard-change-group-states');
  const icons = {
    'Create book': '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 3H20v19H6.5A2.5 2.5 0 0 1 4 19.5v-14A2.5 2.5 0 0 1 6.5 3Z"/><path d="M9 9h6m-3-3v6"/>',
    'Book corrections': '<path d="m16 3 5 5-12 12-6 1 1-6L16 3Zm-2 2 5 5"/>',
    'Create derived book': '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><path d="M6 7v10m0-4h6a6 6 0 0 0 6-6"/>',
    'Book animation': '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m10 8 6 4-6 4V8Z"/>',
    'Book translation': '<path d="M3 5h12M9 3v2m4 0c-1 6-5 10-10 12m2-9c2 4 5 7 9 9m0 4 4-10 4 10m-6-4h4"/>',
    'Library feedback': '<path d="M21 11a8 8 0 0 1-8 8H7l-4 3V11a9 9 0 0 1 18 0Z"/><path d="M8 9h8m-8 4h5"/>',
  };
  for (const [label, count] of typeCounts) {
    const type = element('span', undefined, 'dashboard-change-group-type');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');icon.setAttribute('stroke-width', '1.7');
    icon.setAttribute('stroke-linecap', 'round');icon.setAttribute('stroke-linejoin', 'round');
    icon.setAttribute('aria-hidden', 'true');icon.setAttribute('focusable', 'false');
    icon.innerHTML = icons[label] || '<circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3h.01"/>';
    type.append(icon, element('span', `${t(label)}${count > 1 ? ` (${count})` : ''}`));
    stateSummary.append(type);
  }
  for (const state of ['running','stop_requested','failed','open','queued','accepted','completed','rejected','cancelled']) {
    const summary = stateCounts.get(state);if (!summary) continue;
    const indicator = element('span', undefined, 'dashboard-change-group-state');
    indicator.append(element('span',t(summary.label)),element('strong',String(summary.count)));
    indicator.dataset.state = state;indicator.title = `${t(summary.label)}: ${summary.count}`;
    indicator.setAttribute('role','img');indicator.setAttribute('aria-label',indicator.title);
    stateSummary.append(indicator);
  }
  titleText.append(stateSummary);
  title.id = `dashboard-${key.replaceAll(':', '-')}`;
  section.setAttribute('aria-labelledby', title.id);
  const count = element('span', String(requests.length), 'dashboard-change-group-count');
  count.setAttribute('aria-label', `${t('Editorial requests')}: ${requests.length}`);
  count.title = count.getAttribute('aria-label');
  title.append(titleText, count);
  header.append(title);
  section.append(header, requestList(requests));
  return section;
}

const dashboardSections = new Map();
async function refreshPoints(entry) {
  const controller = await entry.ready;
  if (view === 'points') await controller?.refresh();
}

function renderDashboardSection(name, target) {
  let entry = dashboardSections.get(name);
  if (!entry) {
    const node = element('div', undefined, name === 'points' ? 'account-points' : 'account-users dashboard-' + (name === 'users' ? 'users' : 'admin'));
    node.append(element('p', t('Loading dashboard…'), 'dashboard-meta'));
    entry = {node};dashboardSections.set(name,entry);
    const modules = {
      settings: () => import('./account-admin.js?v=book-collaborators-1'),
      sources: () => import('./account-sources.js?v=active-catalogue-1'),
      users: () => import('./account-users.js?v=user-layout-1'),
      points: () => import('./account-points.js?v=shared-dialog-1'),
    };
    const loadModule = modules[name]();
    const creditPurchasesEnabled = data.isBetaVersion === false;
    entry.ready = loadModule.then(module => name === 'settings' ? module.mountAdministration(node, undefined, {creditPurchasesEnabled})
      : name === 'sources' ? module.mountSources(node, api)
        : name === 'users' ? module.mountUsers(node) : module.mountPoints(node, {accountId:data.user.id, creditPurchasesEnabled})).catch(error => {
      node.replaceChildren(element('p', error.message, 'dashboard-meta'));
      dashboardSections.delete(name);
    });
  }
  // Polling and tab switches must not discard pending price or award form input.
  if (target.firstElementChild !== entry.node) target.replaceChildren(entry.node);
}

function renderAdministration() {
  const tab = adminTabs.find(node => node.dataset.adminView === adminView && !node.hidden);
  markSelectedTab(adminTabs, tab);
  adminContent.setAttribute('aria-labelledby', tab.id);
  if (['settings','sources','users'].includes(adminView)) {
    renderDashboardSection(adminView, adminContent);
    return;
  }
  adminContent.replaceChildren();
  if (adminView === 'securityFirewall') {
    const findings = (data.intake || []).filter(item => item.state === 'review' || item.state === 'rejected' || item.holdReason)
      .sort((a, b) => Number(a.state === 'rejected') - Number(b.state === 'rejected') || new Date(b.createdAt) - new Date(a.createdAt));
    adminContent.append(renderSecurityFirewall(findings, {
      element, card, button, mutate, requestTypes, t, date, confirmDecision: confirmAction, loadPreview: api,
    }));
  } else if (adminView === 'reviews') {
    if (!data.changes.length) adminContent.append(element('div', t('No change requests.'), 'dashboard-empty'));
    for (const [bookId, requests] of groupRequests(data.changes)) {
      const label = bookId ? catalogueTitle(bookId, requests[0].title) : t('Library feedback');
      adminContent.append(requestGroup(requests, label, `review:${bookId || 'library'}`));
    }
  } else {
    const pending = pendingBooks();
    for (const item of pending) adminContent.append(pendingBookCard(item));
    if (!pending.length && !data.tasks.length) adminContent.append(element('div', t('No tasks.'), 'dashboard-empty'));
    for (const task of data.tasks) adminContent.append(taskCard(task));
  }
}

function render() {
  const target = view === 'admin' ? adminContent : content;
  for (const node of target.querySelectorAll('details[data-disclosure-key]')) disclosureStates.set(node.dataset.disclosureKey, node.open);
  localize();
  syncBookDialog();
  for (const tab of adminTabs) {
    tab.hidden = ['tasks','reviews'].includes(tab.dataset.adminView) ? !data.canManageTasks : !data.canManageUsers;
  }
  administrationTab.hidden = adminTabs.every(tab => tab.hidden);
  if (!data.canManageUsers) {
    for (const name of ['settings','sources','users']) {
      dashboardSections.get(name)?.node.replaceChildren();
      dashboardSections.delete(name);
    }
  }
  if (administrationTab.hidden) adminContent.replaceChildren();

  if (view === 'admin') {
    if (administrationTab.hidden) {
      selectView(tabs[0]);
    } else if (!adminTabs.some(tab => tab.dataset.adminView === adminView && !tab.hidden)) {
      selectView(administrationTab);
    } else {
      renderAdministration();
    }
  } else if (view === 'points') renderDashboardSection(view, content);
  else renderBooks();
  syncNotificationTarget();
}

function syncNotificationTarget() {
  if (!initialViewApplied) return;
  const query = new URLSearchParams({tab:view});
  let visible = view === 'books' || view === 'points';
  if (view === 'admin' && adminView === 'securityFirewall') {
    visible = loadedSafetyVisit === safetyVisit;
    query.set('section', adminView);
  }
  if (view === 'books') {
    const book = bookDialog.open ? bookDialogSelection?.bookId : new URLSearchParams(location.search).get('book');
    if (book) {
      visible = bookDialog.open || (bookList.parentElement === content
        && [...bookList.children].some(card => !card.hidden && card.dataset.notificationBookId === book));
      query.set('book', book);
    }
  }
  const target = visible ? 'account/dashboard.html?' + query : '';
  const state = document.documentElement.dataset;
  if ((state.notificationTarget || '') === target) return;
  state.notificationTarget = target;
  document.dispatchEvent(new Event('scriptahub:notification-target'));
}

function searchableTitle(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function filterBooks() {
  const terms = searchableTitle(bookSearchInput.value).trim().split(/\s+/).filter(Boolean);
  let matches = 0;
  for (const card of bookList.children) {
    card.hidden = !terms.every(term => card.dataset.searchTitle.includes(term));
    if (!card.hidden) matches++;
  }
  bookSearchStatus.textContent = matches ? '' : t('No books match your search.');
}

function renderBooks() {
  const requestsByBook = groupRequests(data.changes);
  const editions = new Map(data.editions.map(edition => [edition.bookId, edition]));
  const cycles = new Map(data.editionCycles?.map(cycle => [cycle.bookId, cycle]));
  const publishedIds = new Set(publishedBooks.map(book => book.id));
  const books = new Map(data.books.filter(book => {
    if (publishedIds.has(book.id)) return true;
    if (book.origin !== 'created' || book.revision !== 0 || !book.creation) return false;
    if (book.creation.cycle?.phase === 'retryable' &&
        (book.owner === data.user.id || (data.canManageTasks && book.creation.cycle.cost === 0))) return true;
    return data.canManageTasks ? ['queued','running','stop_requested'].includes(book.creation.state)
      : book.creation.state !== 'completed';
  }).map(book => [book.id, book]));

  // The dashboard also returns a contributor's own requests for books outside their workspace list.
  for (const [bookId, requests] of requestsByBook) {
    if (publishedIds.has(bookId) && !books.has(bookId)) books.set(bookId, {id:bookId, title:requests[0].title, contributionOnly:true});
  }
  const libraryRequests = !data.canManageTasks && requestsByBook.get(null);
  const library = libraryRequests && requestGroup(libraryRequests, t('Library feedback'), 'books:library');
  content.querySelector(':scope > [data-security-firewall-intake]')?.remove();
  const pendingCards = pendingBooks().map(item => pendingBookCard(item, true));
  const pendingByBook = new Map(), standalone = [];
  for (const item of data.intake || []) {
    if (!item.own || item.duplicateOf || isPendingBookRequest(item)) continue;
    if (item.bookId && !publishedIds.has(item.bookId)) continue;
    if (!books.has(item.bookId) || item.state === 'rejected') { standalone.push(item); continue; }
    if (!pendingByBook.has(item.bookId)) pendingByBook.set(item.bookId, []);
    pendingByBook.get(item.bookId).push(item);
  }
  const intakeSection = standalone.length ? renderSecurityFirewall(standalone, { element, card: pendingRequestCard, requestTypes, t, date }) : null;
  if (intakeSection) intakeSection.dataset.securityFirewallIntake = '';
  if (!books.size && !pendingCards.length) {
    bookSearchInput.value = '';
    content.replaceChildren(...[intakeSection, library].filter(Boolean));
    if (!content.firstElementChild) content.append(element('div', t('No books yet. Create a book to get started.'), 'dashboard-empty'));
    return;
  }
  const selectedBook = new URL(location.href).searchParams.get('book');
  const orderedBooks = [...books.values()];
  if (selectedBook) orderedBooks.sort((a,b) => Number(b.id === selectedBook) - Number(a.id === selectedBook));

  bookSearchLabel.textContent = t('Search books');
  bookSearchInput.placeholder = t('Book title');
  bookList.replaceChildren(...pendingCards, ...orderedBooks.map(book => {
    const title = catalogueTitle(book.id, book.title);
    const node = bookCard(book, editions.get(book.id), cycles.get(book.id), requestsByBook.get(book.id), pendingByBook.get(book.id));
    node.dataset.searchTitle = searchableTitle(title + ' ' + (book.title || ''));
    node.dataset.notificationBookId = book.id;
    return node;
  }));
  filterBooks();
  if (bookSearch.parentElement !== content) content.replaceChildren(bookSearch, bookSearchStatus, bookList);
  content.querySelector(':scope > .dashboard-change-group')?.remove();
  if (library) content.append(library);
  if (intakeSection) content.prepend(intakeSection);
}

function markSelectedTab(tabList, selected) {
  for (const tab of tabList) {
    tab.setAttribute('aria-selected', String(tab === selected));
    tab.tabIndex = tab === selected ? 0 : -1;
  }
}
function selectView(node, section = adminView, fresh = false) {
  if (node.hidden) return;
  const enteringBooks = data && view !== 'books' && node.dataset.view === 'books';
  const returningToPoints = view !== 'points' && node.dataset.view === 'points' ? dashboardSections.get('points') : null;
  const wasSafetyView = view === 'admin' && adminView === 'securityFirewall';
  view = node.dataset.view;
  const url = new URL(location.href);
  url.searchParams.set('tab', view);
  if (view === 'admin') {
    const tab = adminTabs.find(item => !item.hidden && item.dataset.adminView === section) || adminTabs.find(item => !item.hidden);
    adminView = tab.dataset.adminView;
    url.searchParams.set('section', adminView);
  } else {
    url.searchParams.delete('section');
    content.setAttribute('aria-labelledby', node.id);
  }
  history.replaceState(history.state, '', url);
  markSelectedTab(tabs, node);
  content.hidden = view === 'admin';
  adminPanel.hidden = view !== 'admin';
  const enteringSafety = !fresh && !wasSafetyView && view === 'admin' && adminView === 'securityFirewall';
  if (enteringSafety) {
    safetyVisit++;
    render();
    safetyRefreshQueued = true;
    refreshQueuedSafetyView();
  } else if (enteringBooks && !refreshing && !mutation) {
    content.replaceChildren(element('p', t('Loading dashboard…'), 'dashboard-meta'));
    void refresh();
  } else if (data) render();
  if (returningToPoints) void refreshPoints(returningToPoints).catch(error => showToast(error.message, 'error'));
}
function bindTabs(tabList, select) {
  for (const node of tabList) {
    node.addEventListener('click', () => select(node));
    node.addEventListener('keydown', event => {
      const visible = tabList.filter(tab => !tab.hidden);
      const index = visible.indexOf(node);
      let target;
      if (event.key === 'ArrowRight') target = visible[(index + 1) % visible.length];
      if (event.key === 'ArrowLeft') target = visible[(index + visible.length - 1) % visible.length];
      if (event.key === 'Home') target = visible[0];
      if (event.key === 'End') target = visible.at(-1);
      if (target) { event.preventDefault(); select(target); target.focus(); }
    });
  }
}
bindTabs(tabs, selectView);
bindTabs(adminTabs, tab => { if (view === 'admin' && !tab.hidden) selectView(administrationTab, tab.dataset.adminView); });
document.querySelector('#refresh').addEventListener('click', refresh);
window.addEventListener('focus', () => {
  if (view === 'books' && data?.editionCycles.some(cycle => cycle.phase === 'retryable')) void refresh({background:true});
});
document.addEventListener('scriptahub:points-policy', () => { void api('/points-policy').then(policy => { if(data) data.pointsPolicy=policy; }).catch(error => showToast(error.message,'error')); });
function localize() {
  document.title = `${t('Dashboard')} · ScriptaHub`;
  for (const node of document.querySelectorAll('[data-dashboard-text]')) node.textContent = t(node.dataset.dashboardText);
  for (const node of document.querySelectorAll('[data-dashboard-label]')) node.setAttribute('aria-label', t(node.dataset.dashboardLabel));
  if (data?.canManageTasks) document.querySelector('#dashboard-books-tab').textContent = t('All books');
  document.querySelector('#refresh').title = t('Refresh dashboard');
}
document.addEventListener('scriptahub:language', () => {
  localize();
  if (data) render();
});
localize();
void refresh();

// Keep asynchronous funding, publication and restoration status visible.
setInterval(()=>{
  const activeAdminView = view === 'admin' && ['tasks','reviews'].includes(adminView);
  if (!mutation && !refreshing && data && (view === 'books' || activeAdminView) && document.visibilityState === 'visible'
    && (data.intake?.some(item => isPendingBookRequest(item) && item.state !== 'review')
      || data.editionCycles.some(cycle => cycle.phase !== 'retryable')
      || (view === 'books' && data.books.some(book =>
        ['funding','active','restoring'].includes(book.creation?.cycle?.phase)
        || ['queued','running','stop_requested'].includes(book.creation?.state)))
      || (view === 'books' && data.editions.some(item => item.activeTask || item.activeAnimation))
      || data.changes.some(item => ['funding','active','restoring','published'].includes(item.cycle?.phase))
      || (activeAdminView && data.tasks.some(task => ['queued','running','stop_requested'].includes(task.state))))) void refresh({background:true});
},5000);
