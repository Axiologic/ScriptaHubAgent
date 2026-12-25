import { translations } from './i18n/locales/workflow-bridge.js';
(() => {
  'use strict';
  const policy = import(new URL('submission-policy.js?v=duplicate-receipt-1', import.meta.url));
  const inputGuard = import(new URL('inputGuard.js?v=input-guard-1', import.meta.url));
  const lang = () => document.documentElement?.lang || new URL(location.href).searchParams.get('lang') || 'en';
  async function submissionError(message) {
    if (!message || lang() === 'en') return message;
    try {
      const { dashboardText, contributionFieldLabels } = await import(new URL('assets/dashboard-copy.js', root));
      const control = 'Remove unsupported control characters from the field:';
      if (message.startsWith(control)) {
        const field = message.slice(control.length).trim();
        return dashboardText(lang(), control) + ' ' + dashboardText(lang(), contributionFieldLabels[field] || field);
      }
      const suffix = message.indexOf(' (');
      const key = suffix < 0 ? message : message.slice(0, suffix);
      return dashboardText(lang(), key) + message.slice(key.length);
    } catch { return message; }
  }
  const words = () => translations[lang()] || translations.en;
  const dbName = 'scriptahub-agent-uploads';
  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('files');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  async function retrieve(key) {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readonly');
        const request = tx.objectStore('files').get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  }
  async function remove(key) {
    const db = await database();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('files', 'readwrite');
        tx.objectStore('files').delete(key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  }
  const root = new URL('../', import.meta.url);
  async function loadDraftFiles(key, expectedNames) {
    const files=await retrieve(key);
    if(!Array.isArray(files)||files.length!==expectedNames.length||files.some((file,index)=>file.name!==expectedNames[index])) throw new Error('The draft documents are no longer available. Select them again before submitting.');
    (await policy).validateDocuments(files);
    return files;
  }
  function contributionKind(draft, count) {
    const source = new URL(draft.returnUrl).pathname;
    if (source.includes('/fork/')) return 'fork';
    if (source.includes('/create/')) return count ? 'manuscript' : 'book-proposal';
    if (source.includes('/translate/')) return 'translation';
    if (source.includes('/animation-request/') || source.includes('/Animation/')) return 'animation';
    return 'edit';
  }
  function bookId(draft) {
    const line = draft.lines.find(value => /^(?:Book ID|Source book ID):\s*/.test(value));
    return line?.split(':').slice(1).join(':').trim() || undefined;
  }
  const sending = new WeakSet();
  function bindFormValidity(form) {
    for(const field of form.querySelectorAll('[required]')) {
      const label=field.closest('label')?.querySelector('span');
      if(label&&!label.querySelector('.required-indicator')) {
        const marker=document.createElement('span');marker.className='required-indicator';marker.textContent=' *';marker.setAttribute('aria-hidden','true');label.append(marker);
      }
    }
    const button=form.querySelector('button[type="submit"]');
    const update=()=>{
      const valid=[...form.elements].every(field=>!field.willValidate||(field.validity.valid&&(!field.required||typeof field.value!=='string'||field.value.trim().length>0)));
      button.disabled=!valid||form.dataset.contributionReady==='false'||sending.has(button)||button.dataset.submissionComplete==='true';
    };
    form.updateContributionState=update;
    form.addEventListener('input',update);form.addEventListener('change',update);
    form.addEventListener('reset',()=>queueMicrotask(update));
    update();return update;
  }
  async function submitDirect(metadata, files, status, button, coverImage, returnReceipt = false) {
    if (sending.has(button) || button.dataset.submissionComplete === 'true') return false;
    sending.add(button);
    button.disabled = true;
    status.textContent = words()[0];
    let received;
    try {
      (await policy).validateDocuments(files);
      if (coverImage) (await policy).validateCoverImage(coverImage);
      const { inspectFormText, inspectFileHeader } = await inputGuard;
      inspectFormText(metadata.values);
      if (metadata.values?.annotations) {
        for (const item of JSON.parse(metadata.values.annotations)) inspectFormText(item);
      }
      for (const file of files) await inspectFileHeader(file);
      if (coverImage) await inspectFileHeader(coverImage, true);
      const body = new FormData();
      body.set('metadata', JSON.stringify(metadata));
      for (const file of files) body.append('documents', file, file.name);
      if (coverImage) body.set('coverImage', coverImage, coverImage.name);
      const response = await fetch(new URL('api/submissions', root), { method: 'POST', credentials: 'same-origin', body });
      received = await response.json();
      if (!response.ok) throw new Error(received.error || `Upload failed (${response.status})`);
      status.textContent = words()[1];
      if (received.duplicateOf) {
        status.textContent = (await policy).duplicateContributionMessage(lang());
      } else if (received.state === 'waiting_for_input_guard') {
        status.textContent = words()[3];
      }
      if (received.duplicateOf || received.cycle || received.state === 'waiting_for_input_guard') {
        const link = document.createElement('a');
        const language = lang();
        const query = { lang: language, ...(metadata.kind === 'animation' && { tab: 'books', book: metadata.bookId, dialog: 'requests' }),
          ...(received.duplicateOf && received.bookId && { tab: 'books', book: received.bookId, dialog: 'requests' }) };
        link.href = new URL('account/dashboard.html?' + new URLSearchParams(query), root);
        link.textContent = words()[4];
        status.append(' · ',link);
      }
      button.dataset.submissionComplete = 'true';
      try { if (metadata.values?.annotationDraftKey?.startsWith('scriptahub:suggest:')) sessionStorage.removeItem(metadata.values.annotationDraftKey); } catch { /* A confirmed submission stays successful even if local draft cleanup is unavailable. */ }
      return returnReceipt ? received : true;
    } catch (error) {
      if (error.message === 'The points cost has changed. Review it before continuing.' && button.form) {
        button.form.dataset.refreshContributionCost = 'true';
        delete button.dataset.submissionId;
      }
      status.textContent = error.message === 'The points cost has changed. Review it before continuing.'
        ? words()[5]
        : await submissionError(error.message);
      button.disabled = false;
      return false;
    } finally { sending.delete(button);button.form?.updateContributionState?.(); }
  }
  async function submitContribution(draft,files,status,button) {
    if(draft.agreementAccepted!==true)throw new Error('Contribution agreement is required');
    const submissionPolicy=await policy;
    button.dataset.submissionId ||= submissionPolicy.newSubmissionId();
    const metadata={submissionId:button.dataset.submissionId,kind:draft.kind || contributionKind(draft,files.length),agreementVersion:submissionPolicy.contributionAgreementVersion,agreementAccepted:true,values:draft.values,language:draft.language ?? lang(),...(bookId(draft)?{bookId:bookId(draft)}:{})};
    if (['fork','animation'].includes(metadata.kind) || (metadata.kind === 'book-proposal' && metadata.values.confirmedCost !== undefined)) {
      metadata.values = {...metadata.values};
      metadata.confirmedCost = Number(metadata.values.confirmedCost);
      delete metadata.values.confirmedCost;
    }
    return submitDirect(metadata,files,status,button,draft.coverImage,Boolean(draft.kind));
  }
  globalThis.ScriptaContributionBridge = {submissionError,bindFormValidity,loadDraftFiles,deleteDraftFiles:remove,submitContribution,submitDirect,
    newSubmissionId:async()=>(await policy).newSubmissionId(),
    agreementVersion:async()=>(await policy).contributionAgreementVersion,
    note:language=>(translations[language]||translations.en)[2]};
  let account;
  let accountRequired = false;
  fetch(new URL('api/session', root), { credentials: 'same-origin' })
    .then(response => response.ok ? response.json() : null)
    .then(result => { account = result?.user; if (!account) requireLogin(); })
    .catch(() => requireLogin());
  function requireLogin() {
    if (!location.pathname.includes('/books/')) return;
    accountRequired = true;
    for (const form of document.querySelectorAll('.workflow-form')) {
      const button = form.querySelector('button[type=submit]');
      if (button) button.disabled = true;
      if (form.querySelector('.workflow-account')) continue;
      const notice = document.createElement('p');
      notice.className = 'workflow-account';
      const link = document.createElement('a');
      link.href = `/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
      link.textContent = words()[6];
      notice.append(link);
      form.prepend(notice);
    }
  }
  // The source shell still contains email wording. The agent shows its actual delivery method.
  const observer = new MutationObserver(() => {
    if (!account && accountRequired) requireLogin();
    for (const note of document.querySelectorAll('.workflow-form > .workflow-note, .create-form-footer .workflow-note, .agreement-page .workflow-note')) {
      if (note.dataset.agentCopy) continue;
      note.textContent = words()[2];
      note.dataset.agentCopy = 'true';
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
