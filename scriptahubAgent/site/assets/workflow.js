import { creationDraft } from './create-draft.js';
import { i18n, currentLanguage as language } from './i18n/languages.js';
import { text, annotationError, backToContribution, createFieldLabels, descriptionCopy, backLabels, submitLabels, proposalLabels, creationCopy, bookLanguageLabels, revisionLabels, changeCoverLabels, editionLanguageLabels } from './i18n/locales/workflow.js';
import { instructionPickerCopy, instructionDialogHelp, instructionPreviewCopy, instructionHints, instructionLabels, instructionOptions, coverCopy, coverOptions, coverUploadCopy } from './i18n/locales/book-options.js';
(() => {
  "use strict";

  const siteRoot = new URL("../", import.meta.url);
  const supportedLanguages = globalThis.ScriptaSiteLanguages || globalThis.SCRIPTA_COLLECTION?.supportedLanguages;
  const root = document.querySelector("[data-workflow-content]");
  if (!supportedLanguages || !root) return;
  const embeddedContext = document.getElementById("book-context");
  const directory = new URLSearchParams(location.search).get("book");
  let book = embeddedContext ? JSON.parse(embeddedContext.textContent) :
    globalThis.SCRIPTA_COLLECTION?.books?.find(item => item.directory === directory || item.id === document.body.dataset.animationBook);

  const instructionFields = ["audience", "purpose", "scope", "structure", "viewpoints", "qualityCriteria"];

  const escape = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  const params = () => new URLSearchParams(location.search);
  const activeBook = () => book;
  const field = (label, name, type = "text", wide = false, placeholder = "", required = false, extraClass = "") => `<label class="form-field${wide ? " form-field-wide" : ""}${extraClass ? ` ${extraClass}` : ""}"><span>${escape(label)}</span><input type="${type}" name="${name}" placeholder="${escape(placeholder)}"${required ? " required" : ""}></label>`;
  const textarea = (label, name, placeholder, required = false, extraClass = "", maxLength) => `<label class="form-field form-field-wide${extraClass ? ` ${extraClass}` : ""}"><span>${escape(label)}</span><textarea name="${name}" placeholder="${escape(placeholder)}"${maxLength ? ` maxlength="${maxLength}"` : ""}${required ? " required" : ""}></textarea></label>`;
  const coverFields = ["coverStyle", "coverPalette", "coverComposition"];
  const pickerFields = [...instructionFields, ...coverFields];
  // Empty selections intentionally mean automatic art direction based on the book.
  function coverUpload(lang, panelId) {
    const upload = coverUploadCopy[lang];
    return `<div class="cover-upload">
        <span class="form-file-label" id="${panelId}-cover-image-label">${escape(upload[0])}</span>
        <label class="form-file-field cover-upload-picker"><input class="form-file-input" type="file" name="coverImage" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" aria-labelledby="${panelId}-cover-image-label" aria-describedby="${panelId}-cover-image-hint ${panelId}-cover-image-status"><span class="form-file-picker"><span id="${panelId}-cover-image-hint" class="form-file-hint">${escape(upload[9])}</span><span class="form-file-button"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8.5 12.8 14 7.3a3.2 3.2 0 0 1 4.5 4.5l-7.1 7.1a5 5 0 0 1-7.1-7.1l7.5-7.5"/></svg>${escape(upload[2])}</span></span></label>
        <div class="cover-upload-feedback">
          <div class="cover-upload-preview" hidden><img alt="${escape(upload[4])}"><span data-cover-filename></span></div>
          <p id="${panelId}-cover-image-status" class="cover-upload-status" role="status"></p>
          <button type="button" class="cover-upload-remove" hidden>${escape(upload[3])}</button>
        </div>
      </div>`;
  }
  function bookCover(lang, panelId) {
    const copy = coverCopy[lang];
    const upload = coverUploadCopy[lang];
    return bookInstructions(copy[0], copy.slice(2, 5), lang, {
      fields: coverFields, idPrefix: panelId, options: coverOptions[lang].map(row => row.split(";")), hints: copy.slice(5, 8), cover: true,
      note: upload[1], description: textarea(copy[8], "coverDescription", copy[9], false, "cover-description-field", 4000),
      upload: coverUpload(lang, panelId),
    });
  }

  function bindCoverUpload(form, lang) {
    const input = form.elements.coverImage;
    if (!input) return;
    const copy = coverUploadCopy[lang];
    const upload = input.closest('.cover-upload');
    const preview = upload.querySelector('.cover-upload-preview');
    const image = preview.querySelector('img');
    const filename = preview.querySelector('[data-cover-filename]');
    const status = upload.querySelector('[role="status"]');
    const remove = upload.querySelector('.cover-upload-remove');
    const generated = form.querySelectorAll('[data-cover-generated]');
    const note = form.querySelector('.create-cover-field .cover-note');
    const coverMode = form.elements.coverMode;
    const defaultMode = coverMode.defaultValue;
    const uploadedMessage = defaultMode ? copy[5] : copy[4];
    const refreshValidity = () => form.dispatchEvent(new Event('input'));
    let previewUrl, version = 0;
    function setUploadedMode(uploaded) {
      for (const section of generated) {
        section.hidden = uploaded;
        for (const control of section.querySelectorAll('input, textarea, button')) {
          if (uploaded) {
            if (control.type === 'checkbox') control.checked = false;
            else if (control.matches('input, textarea')) control.value = '';
          }
          control.disabled = uploaded;
        }
        if (uploaded) {
          for (const dialog of section.querySelectorAll('dialog[open]')) dialog.close();
          for (const choices of section.querySelectorAll('.instruction-choices')) choices.dispatchEvent(new Event('change', {bubbles:true}));
        }
      }
      if (note) note.textContent = uploaded ? uploadedMessage : copy[1];
    }
    function clearPreview() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = undefined;
      image.removeAttribute('src');
      preview.hidden = true;
    }
    async function update() {
      const current = ++version;
      clearPreview();
      const file = input.files[0];
      coverMode.value = defaultMode;
      setUploadedMode(false);
      remove.hidden = !file;
      status.textContent = '';
      input.setCustomValidity(file ? copy[8] : '');
      refreshValidity();
      if (!file) return;
      status.textContent = copy[8];
      let url;
      try {
        const policy = await import(new URL('assets/submission-policy.js', siteRoot));
        if (current !== version) return;
        policy.validateCoverImage(file);
        const { inspectFileHeader } = await import(new URL('assets/inputGuard.js', siteRoot));
        await inspectFileHeader(file, true);
        if (current !== version) return;
        url = URL.createObjectURL(file);
        previewUrl = url;
        image.src = url;
        await image.decode();
        if (current !== version) return;
        filename.textContent = file.name;
        preview.hidden = false;
        status.textContent = uploadedMessage;
        input.setCustomValidity('');
        coverMode.value = 'upload';
        setUploadedMode(true);
      } catch {
        if (current !== version) return;
        clearPreview();
        const message = file.size > 10_000_000 ? copy[7] : copy[6];
        status.textContent = message;
        input.setCustomValidity(message);
      } finally {
        if (current === version) refreshValidity();
      }
    }
    input.addEventListener('change', update);
    remove.addEventListener('click', () => { input.value = ''; update(); input.focus(); });
    form.addEventListener('reset', () => queueMicrotask(update));
    const observer = new MutationObserver(() => {
      if (!upload.isConnected) { version++; clearPreview(); observer.disconnect(); }
    });
    observer.observe(root, {childList:true, subtree:true});
  }

  function bookInstructions(title, labels, lang, config = {}) {
    const options = config.options || instructionOptions[lang];
    const names = config.fields || instructionFields;
    const hints = config.hints || instructionHints[lang];
    const [done, close, , custom, add] = instructionPickerCopy[lang];
    const fields = names.map((name, index) => {
      const id = `${config.idPrefix || "book"}-instruction-${name}`;
      const label = escape(labels[index]);
      const choices = options[index].map(option => `<label class="instruction-choice"><input type="checkbox" name="${name}" value="${escape(option)}"><span>${escape(option)}</span></label>`).join("");
      return `<div class="instruction-picker" data-instruction-picker="${name}" data-instruction-hint="${escape(hints[index])}">
        <span id="${id}-label" class="instruction-caption">${label}</span>
        <button type="button" class="instruction-trigger" aria-haspopup="dialog" aria-controls="${id}-dialog" aria-expanded="false" aria-labelledby="${id}-label ${id}-trigger"><span id="${id}-trigger">${escape(hints[index])}</span><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></button>
        <div class="instruction-preview" hidden>
          <ul class="instruction-pills" aria-labelledby="${id}-label"></ul>
          <button type="button" class="instruction-view-all" aria-haspopup="dialog" aria-controls="${id}-dialog" hidden>${escape(instructionPreviewCopy[lang][0])}</button>
        </div>
        <dialog class="site-dialog instruction-dialog" id="${id}-dialog" aria-labelledby="${id}-title" aria-describedby="${id}-help">
          <header class="site-dialog-header"><div><h2 id="${id}-title">${label}</h2><p class="instruction-selection-count" role="status" aria-live="polite"></p></div><button type="button" class="site-icon-button site-dialog-close" aria-label="${escape(close)}" autofocus></button></header>
          <div class="instruction-dialog-body">
            <p class="instruction-dialog-help" id="${id}-help">${escape(instructionDialogHelp[lang][name])}</p>
            <div class="instruction-choices" role="group" aria-labelledby="${id}-title">${choices}</div>
            <div class="instruction-custom">
              <label class="form-field"><span>${escape(custom)}</span><input type="text" maxlength="200"></label>
              <button type="button" class="instruction-add">${escape(add)}</button>
            </div>
          </div>
          <footer class="site-dialog-footer site-dialog-actions"><button type="button" class="workflow-submit instruction-done">${escape(done)}</button></footer>
        </dialog>
      </div>`;
    });
    const content = `<div class="create-instructions-grid">${fields.join("")}</div>${config.cover ? "" : config.description || ""}`;
    const coverLayout = config.cover ? `<div class="create-cover-layout"><div class="create-cover-description" data-cover-generated>${config.description || ""}</div><div class="cover-choice-divider" data-cover-generated aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M4 12h16M8 8l-4 4 4 4m8-8 4 4-4 4"/></svg></div>${config.upload || ""}<div class="create-cover-preferences" data-cover-generated>${content}</div></div>` : "";
    return `<fieldset class="${config.cover ? "create-cover-field" : "create-instructions-field"} create-instructions"><legend>${escape(title)}</legend><div class="create-instructions-body">${config.note ? `<p class="workflow-note cover-note">${escape(config.note)}</p>` : ""}${config.cover ? coverLayout : content}</div></fieldset>`;
  }
  function bindInstructionPickers(form, lang, saved = {}) {
    const [, , remove] = instructionPickerCopy[lang];
    for (const picker of form.querySelectorAll("[data-instruction-picker]")) {
      const name = picker.dataset.instructionPicker;
      const panel = picker.querySelector("dialog");
      const trigger = picker.querySelector(".instruction-trigger");
      const pills = picker.querySelector(".instruction-pills");
      const preview = picker.querySelector(".instruction-preview");
      const more = picker.querySelector(".instruction-view-all");
      const count = picker.querySelector(".instruction-selection-count");
      const caption = trigger.querySelector("span");
      const hint = picker.dataset.instructionHint;
      const [viewAll, selectedLabel] = instructionPreviewCopy[lang];
      let opener = trigger;
      function fitPreview() {
        const items = [...pills.children];
        for (const item of items) item.hidden = false;
        more.hidden = true;
        if (!items.length || !preview.clientWidth) return;
        const widths = items.map(item => item.offsetWidth);
        const totalWidth = widths.reduce((sum, width) => sum + width, 0) + Math.max(0, items.length - 1) * 6;
        if (items.length <= 3 && totalWidth <= preview.clientWidth) return;
        more.textContent = `${viewAll} (+${items.length})`;
        more.hidden = false;
        const available = Math.max(0, preview.clientWidth - more.offsetWidth - 8);
        let used = 0, visible = 0;
        items.forEach((item, index) => {
          const width = widths[index] + (visible ? 6 : 0);
          if (visible >= 3 || used + width > available) item.hidden = true;
          else { used += width; visible++; }
        });
        more.textContent = `${viewAll} (+${items.length - visible})`;
      }
      const menu = panel.querySelector(".instruction-choices");
      const choices = [...menu.querySelectorAll("input")];
      const customInput = panel.querySelector(".instruction-custom input");
      const addButton = panel.querySelector(".instruction-add");
      function appendChoice(value) {
        const row = menu.firstElementChild.cloneNode(true);
        const choice = row.querySelector("input");
        choice.value = value;
        choice.checked = true;
        row.querySelector("span").textContent = value;
        choices.push(choice);
        menu.append(row);
        return choice;
      }
      const prior = saved[name];
      if (typeof prior === "string" && prior) {
        const selected = prior.split("; ");
        for (const value of selected) {
          const choice = choices.find(choice => choice.value === value) || appendChoice(value);
          choice.checked = true;
        }
      }

      function render() {
        const selected = choices.filter(choice => choice.checked);
        preview.hidden = !selected.length;
        caption.textContent = selected.length ? `${hint} (${selected.length})` : hint;
        count.textContent = `${selected.length} ${selectedLabel}`;
        pills.replaceChildren(...selected.map(choice => {
          const pill = document.createElement("li");
          const caption = document.createElement("span");
          const button = document.createElement("button");
          caption.textContent = choice.value;
          button.type = "button";
          button.textContent = "×";
          button.setAttribute("aria-label", `${remove}: ${choice.value}`);
          button.addEventListener("click", () => {
            choice.checked = false;
            choice.dispatchEvent(new Event("change", { bubbles: true }));
            trigger.focus();
          });
          pill.title = choice.value;
          pill.append(caption, button);
          return pill;
        }));
        fitPreview();
      }
      function open(event) {
        if (panel.open) return;
        opener = event?.currentTarget || trigger;
        panel.showModal();
        trigger.setAttribute("aria-expanded", "true");
      }
      function addCustom() {
        const value = customInput.value.trim();
        if (!value) return;
        const key = value.toLocaleLowerCase(lang);
        const choice = choices.find(item => item.value.toLocaleLowerCase(lang) === key) || appendChoice(value);
        choice.checked = true;
        customInput.value = "";
        choice.dispatchEvent(new Event("change", { bubbles: true }));
      }
      addButton.addEventListener("click", () => { addCustom(); customInput.focus(); });
      customInput.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        if (!event.isComposing) addCustom();
      });
      trigger.addEventListener("click", open);
      more.addEventListener("click", open);
      if (typeof ResizeObserver === "function") {
        const observer = new ResizeObserver(() => {
          if (picker.isConnected) fitPreview();
          else observer.disconnect();
        });
        observer.observe(picker);
      }
      document.fonts?.ready.then(() => { if (picker.isConnected) fitPreview(); });
      panel.querySelector(".site-dialog-close").addEventListener("click", () => panel.close());
      panel.querySelector(".instruction-done").addEventListener("click", () => { addCustom(); panel.close(); });
      panel.addEventListener("click", event => { if (event.target === panel) panel.close(); });
      panel.addEventListener("close", () => {
        trigger.setAttribute("aria-expanded", "false");
        (opener.hidden ? trigger : opener).focus({ preventScroll: true });
      });
      menu.addEventListener("change", render);
      form.addEventListener("reset", () => queueMicrotask(render));
      render();
    }
  }
  const pageHero = (kicker, title, lead = "") => `<section class="workflow-hero"><div><p class="eyebrow">${escape(kicker)}</p><h1 title="${escape(title)}">${escape(title)}</h1></div>${lead ? `<p class="lead">${escape(lead)}</p>` : ""}</section>`;
  const backToBook = (book, lang) => {
    const href = book && ScriptaBookView.model(book, lang).href;
    return href ? `<nav class="workflow-back"><a class="button button-quiet" href="${escape(href)}">${escape(backLabels[lang])}</a></nav>` : "";
  };
  const bookWorkflowHeader = (title, book, lang) => `<div class="book-workflow-header"><p class="eyebrow">${escape(title)}</p>${backToBook(book, lang)}</div>`;
  const workflowCover = (presentation, className) => `<img class="${className}" data-book-cover data-book-id="${escape(presentation.id)}" ${presentation.thumbnail ? `src="${escape(presentation.thumbnail)}"` : ""} alt="" decoding="async">`;
  const agreementTerms = (words) => `<p>${escape(words.contractIntro)}</p><ol>${words.contractItems.map(item => `<li>${escape(item)}</li>`).join("")}</ol><a href="https://creativecommons.org/publicdomain/zero/1.0/" target="_blank" rel="noopener noreferrer">${escape(words.contractLink)}</a>`;
  function prepareContributionForm(form, lang) {
    const words=text[lang], section=document.createElement('section');
    section.className='inline-contribution-agreement';
    section.innerHTML=`<details><summary>${escape(words.contractTitle)}</summary><div class="contribution-agreement">${agreementTerms(words)}</div></details><label class="contract-accept"><input type="checkbox" data-contract-accept required><span>${escape(words.contractAccept)}</span></label>`;
    const button=form.querySelector('button[type="submit"]');
    form.insertBefore(section,form.querySelector('.create-form-footer, .animation-contribution-actions') || button);
    button.textContent=submitLabels[lang];
    ScriptaContributionBridge.bindFormValidity(form);
  }

  const bookContext = (book, lang, words) => {
    if (!book) return `<aside class="workflow-context"><p>${escape(words.missingBook)}</p></aside>`;
    return ScriptaBookView.markup(book, {variant: "context", language: lang, actionLabel: words.back});
  };
  const compactBookContext = (book, lang, words, showDescription = true) => {
    if (!book) return `<aside class="workflow-context"><p>${escape(words.missingBook)}</p></aside>`;
    return ScriptaBookView.markup(book, {variant: "compact-context", language: lang, actionLabel: words.back, showDescription});
  };

  const draftPrefix = "scripta-contribution-draft:";
  function readDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(draftPrefix + params().get("draft")));
      if (!draft || typeof draft.subject !== "string" || !Array.isArray(draft.lines) || !Array.isArray(draft.files) || !draft.values || typeof draft.values !== "object") return null;
      const back = new URL(draft.returnUrl);
      if (back.origin !== siteRoot.origin || !back.pathname.startsWith(siteRoot.pathname) || Date.now() - draft.createdAt > 86400000) return null;
      return draft;
    } catch { return null; }
  }
  function restoreDraft(form) {
    const draft = readDraft();
    if (!draft) return;
    const back = new URL(draft.returnUrl);
    if (back.pathname !== location.pathname || back.searchParams.get("book") !== params().get("book")) return;
    const hasInstructionPickers = form.querySelector(".create-instructions");
    for (const [name, value] of Object.entries(draft.values)) {
      if (hasInstructionPickers && pickerFields.includes(name)) continue;
      const input = form.elements.namedItem(name);
      if (input && input.type !== "file" && name !== 'coverMode') input.value = value;
    }
    form._draftFiles = draft.files;
    return draft.values;
  }
  async function submitContribution(subject, lines, lang, form, expectedNames = [], data, kind) {
    if(!form.reportValidity())return;
    const status=form.querySelector('[data-workflow-status]'),button=form.querySelector('button[type="submit"]');
    const accepted=form.querySelector('[data-contract-accept]')?.checked===true;
    if(!accepted)return;
    try {
      let files=[...(form.elements.documents?.files || [])];
      if(!files.length && expectedNames.length) files=await ScriptaContributionBridge.loadDraftFiles(params().get('draft'),expectedNames);
      const values=Object.fromEntries([...(data || new FormData(form))].filter(([,value])=>typeof value==='string'));
      const coverInput = form.elements.coverImage;
      const coverImage = coverInput && !coverInput.matches(':disabled') ? coverInput.files[0] : undefined;
      const submitted=await ScriptaContributionBridge.submitContribution({subject,lines,values,language:lang,returnUrl:location.href,agreementAccepted:accepted,coverImage,kind},files,status,button);
      if(submitted && params().get('draft')) {
        sessionStorage.removeItem(draftPrefix+params().get('draft'));
        await ScriptaContributionBridge.deleteDraftFiles(params().get('draft')).catch(()=>{});
      }
      return submitted;
    } catch(error) {status.textContent=await ScriptaContributionBridge.submissionError(error.message);return false;}
  }
  // This URL remains a read-only destination for existing agreement links.
  // Contributions are submitted exclusively from their original form.
  function renderAgreement(lang) {
    const words=text[lang],draft=readDraft();
    document.title=`${words.contractTitle} · ScriptaHub`;
    root.innerHTML=`${pageHero("ScriptaHub",words.contractTitle)}${draft?`<nav class="workflow-back"><a class="button button-quiet" href="${escape(draft.returnUrl)}">${escape(backToContribution[lang])}</a></nav>`:''}<section class="agreement-page"><div class="contribution-agreement">${agreementTerms(words)}</div></section>`;
  }

  function creationData(form, lang) {
    const data = new FormData(form);
    const description = String(data.get("description") || "").trim();
    if (data.has("description")) data.set("description", description);
    const sections = pickerFields.flatMap((name, index) => {
      const value = data.getAll(name).join("; ");
      if (!value) return [];
      data.set(name, value);
      return index < instructionFields.length ? [`${instructionLabels[lang][index]}:\n${value}`] : [];
    });
    if (data.get('coverMode') === 'upload') {
      for (const name of [...coverFields, 'coverDescription']) data.delete(name);
    } else data.set("coverDescription", String(data.get("coverDescription") || "").trim());
    if (data.has("description")) data.set("prompt", [description, ...sections].join("\n\n"));
    return data;
  }
  const costNotice = (form, lang, key) => {
    const copy = creationCopy[lang] || creationCopy.en;
    const notice = form.querySelector('[data-creation-cost]');
    let cost;
    async function load() {
      form.dataset.contributionReady = 'false';
      form.updateContributionState?.();
      notice.textContent = copy.loading;
      try {
        const response = await fetch(new URL('api/dashboard/points-policy',siteRoot),{cache:'no-store'});
        if (!response.ok) throw Error();
        cost = (await response.json())[key];
        if (!Number.isSafeInteger(cost) || cost < 0) throw Error();
        const [generate, suggest, single, plural, few] = copy.costs;
        const unit = i18n.plural(lang, cost, { one: single, few, other: plural });
        notice.textContent = (key === 'animationCost' ? suggest : generate) + ': ' + cost + ' ' + unit;
        form.dataset.contributionReady = 'true';
      } catch {
        cost = undefined;
        notice.textContent = copy.unavailable;
      }
      form.updateContributionState?.();
    }
    void load();
    return {value: () => cost, load};
  };
  const creationForm = (contents, label, lang, attrs = '') =>
    `<section class="workflow-layout create-workflow-layout" ${attrs}><form class="workflow-form create-workflow-form" data-workflow-form><div class="form-grid create-form-grid">${contents}</div><div class="create-form-footer"><p class="workflow-note">${escape(ScriptaContributionBridge.note(lang))}</p><button class="workflow-submit" type="submit">${escape(label)}</button></div><p class="workflow-status" data-workflow-status aria-live="polite"></p></form></section>`;
  const sourceDocuments = (lang, id, required = false) => `<label class="form-file-field">
    <input class="form-file-input" type="file" name="documents" accept=".pdf,.docx" multiple${required ? ' required' : ''} aria-labelledby="${id}-file-label" aria-describedby="${id}-file-formats">
    <span class="manuscript-file-caption">
      <span class="form-file-label" id="${id}-file-label">${escape(text[lang].files)}${required ? '<span class="required-indicator" aria-hidden="true"> *</span>' : ''}</span>
      <span class="form-file-hint" id="${id}-file-formats">PDF, DOCX</span>
    </span>
    <span class="form-file-picker">${escape(createFieldLabels[lang].chooseFiles)}</span>
    <span class="form-file-selection" data-file-selection aria-live="polite"></span>
  </label>`;

  function showSelectedDocuments(form) {
    const documents = form.elements.documents;
    const selection = form.querySelector('[data-file-selection]');
    documents.addEventListener('change', () => {
      const list = document.createElement('ul');
      for (const file of documents.files) {
        const item = document.createElement('li');
        item.textContent = file.name;
        list.append(item);
      }
      selection.replaceChildren(...(list.childElementCount ? [list] : []));
    });
  }

  function renderCreate(lang) {
    const draft = creationDraft(root);
    const words = text[lang], copy = creationCopy[lang] || creationCopy.en, fields = createFieldLabels[lang];
    const [descriptionLabel, descriptionHint] = descriptionCopy[lang];
    const kinds = ['manuscript','book-proposal'];
    const covers = kind => `<input type="hidden" name="coverMode" value="generate"><section class="create-cover-panel">${bookCover(lang,kind)}</section>`;
    const select = (name, label, options, {selected, fieldClass = ''} = {}) => `<label class="form-field${fieldClass ? ' ' + fieldClass : ''}"><span>${escape(label)}</span><select name="${name}">${options.map(([value,caption]) => `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(caption)}</option>`).join('')}</select></label>`;
    const manuscript = `<div class="create-book-brief">
      ${field(copy.displayedTitle,"titles","text",false,fields.titleHint,false,"create-title-field")}
      ${sourceDocuments(lang, 'manuscript', true)}
      ${select('readerLayout',copy.layout,[['source',copy.sourceLayout],['reflow',copy.reflow]])}
      ${select('readerTypography',copy.typography,[['source',copy.sourceType],['readable',copy.readable]])}
    </div>
      ${covers('manuscript')}`;
    const prompt = `<div class="create-book-brief">
      ${field(fields.title,"titles","text",false,fields.titleHint,false,"create-title-field")}
      ${select('bookLanguage', bookLanguageLabels[lang], supportedLanguages.map(({code,name}) => [code,name]), {selected:lang,fieldClass:'create-language-field'})}
      ${textarea(descriptionLabel,"description",descriptionHint,true,"create-description-field")}
    </div>
      <section class="create-preferences-panel">${bookInstructions(words.prompt,instructionLabels[lang],lang)}</section>${covers('book-proposal')}<p class="workflow-note create-cost" data-creation-cost role="status"></p>`;
    document.title = `${copy.title} · ScriptaHub`;
    const choices = [[copy.manuscript,copy.manuscriptHint,'<path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6"/>'],
      [copy.prompt,copy.promptHint,'<path d="M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z"/>']];
    root.innerHTML = `<section class="workflow-hero"><h1>${escape(copy.title)}</h1></section><div class="create-methods">${choices.map(([title,hint,icon],index) =>
      `<button type="button" class="create-method" data-method="${kinds[index]}" aria-controls="create-${kinds[index]}" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg><span><strong>${escape(title)}</strong><span>${escape(hint)}</span></span></button>`).join('')}</div>
      ${creationForm(manuscript,copy.sendManuscript,lang,'id="create-manuscript" data-create-mode="manuscript" hidden')}
      ${creationForm(prompt,copy.sendPrompt,lang,'id="create-book-proposal" data-create-mode="book-proposal" hidden')}`;
    const cards = [...root.querySelectorAll('[data-method]')];
    const sections = [...root.querySelectorAll('[data-create-mode]')];
    function selectMode(kind) {
      for (const card of cards) card.setAttribute('aria-expanded',String(card.dataset.method === kind));
      for (const section of sections) section.hidden = section.dataset.createMode !== kind;
    }
    for (const card of cards) card.onclick = () => selectMode(card.dataset.method);
    for (const section of sections) {
      const kind = section.dataset.createMode, form = section.querySelector('form');
      bindInstructionPickers(form,lang);
      bindCoverUpload(form,lang);
      prepareContributionForm(form,lang);
      form.querySelector('[type="submit"]').textContent = kind === 'manuscript' ? copy.sendManuscript : copy.sendPrompt;
      const cost = kind === 'book-proposal' ? costNotice(form,lang,'promptBookCost') : null;
      if (form.elements.documents) showSelectedDocuments(form);
      draft.restore(section);
      form.addEventListener('submit',async event => {
        event.preventDefault();
        if (section.hidden || form.dataset.contributionReady === 'false') return;
        const data = creationData(form,lang);
        if (cost) data.set('confirmedCost',String(cost.value()));
        const picker = document.querySelector('[data-language-select]');
        if (picker) picker.disabled = true;
        let received;
        try { received = await submitContribution(words.createSubject,[],lang,form,[],data,kind); }
        finally { if (picker) picker.disabled = false; }
        if (!received?.duplicateOf && (received?.bookId || received?.state === 'waiting_for_input_guard')) {
          const destination = new URL('account/dashboard.html',siteRoot);
          destination.search = new URLSearchParams({lang,tab:'books',...(received.bookId ? { book:received.bookId } : {})});
          location.assign(destination.href);
        } else if (cost && form.dataset.refreshContributionCost === 'true') {
          delete form.dataset.refreshContributionCost;
          await cost.load();
        }
      });
    }
    selectMode(draft.active || 'manuscript');
  }

  function renderFork(lang) {
    const book = activeBook(), labels = proposalLabels[lang], fields = createFieldLabels[lang];
    const header = bookWorkflowHeader(labels[0], book, lang);
    if (!book) { root.innerHTML = `${header}<p class="workflow-message">${escape(text[lang].missingBook)}</p>`; return; }
    document.title = `${labels[0]} · ScriptaHub`;
    const inputs = field(fields.title,"titles","text",true,fields.titleHint,false,"create-title-field")
      + textarea(labels[2],"prompt",labels[3],true,"create-instructions-field")
      + '<p data-creation-cost class="workflow-note" role="status"></p>';
    root.innerHTML = header + `<p class="fork-guidance">${escape(labels[1])}</p>`
      + `<div class="fork-source">${compactBookContext(book,lang,text[lang],false)}</div>`
      + creationForm(inputs,submitLabels[lang],lang);
    const form = root.querySelector('form');
    restoreDraft(form);
    prepareContributionForm(form,lang);
    const cost = costNotice(form,lang,'forkCost');
    form.onsubmit = async event => {
      event.preventDefault();
      if (cost.value() === undefined) return;
      const data = new FormData(form);
      data.set('sourceEdition',book.currentEdition || book.animation?.edition || 'edition-1');
      data.set('confirmedCost',String(cost.value()));
      await submitContribution('ScriptaHub derived book proposal',[`Source book ID: ${book.id}`],lang,form,[],data);
      if (form.dataset.refreshContributionCost === 'true') {
        delete form.dataset.refreshContributionCost;
        await cost.load();
      }
    };
  }

  function renderRevisionProposal(book, lang) {
    const words = text[lang];
    const [title, annotate, general, generalHint] = revisionLabels[lang];
    const header = bookWorkflowHeader(title, book, lang);
    if (!book) { root.innerHTML = `${header}<p class="workflow-message">${escape(words.missingBook)}</p>`; return; }
    document.title = `${title} · ScriptaHub`;
    const presentation = ScriptaBookView.model(book, lang);
    const reader = ScriptaReading.readingUrl(book, lang, 'read', lang, siteRoot);
    const bookLanguage = reader?.searchParams.get('language')
      || (book.editions?.[lang] ? lang : book.editions?.en ? 'en' : Object.keys(book.editions || {})[0]) || lang;
    const annotations = reader ? `<button type="button" class="button button-quiet button-no-icon revision-annotation-trigger" aria-expanded="false" aria-controls="revision-annotation-editor">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16l4-4h8m-2-6 6-6 3 3-6 6-4 1 1-4Z"/></svg>
        <span>${escape(annotate)} <span data-annotation-count aria-live="polite"></span></span>
        <svg class="revision-annotation-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>` : '';
    const inputs = `<section class="create-cover-panel">
      <label class="contract-accept"><input type="checkbox" data-replace-cover aria-controls="revision-cover-options"> <span>${escape(changeCoverLabels[lang])}</span></label>
      <fieldset id="revision-cover-options" class="revision-cover-options" hidden disabled>
        <input type="hidden" name="coverMode" value="generate">
        ${bookCover(lang, 'revision')}
      </fieldset>
    </section>
    <div class="create-book-brief">
      ${textarea(general, 'feedback', generalHint, false, 'create-description-field', 16000)}
      ${textarea(words.sources, 'sources', words.sourcesHint, false, 'revision-sources-field', 16000)}
      <div class="revision-documents">
        ${sourceDocuments(lang, 'revision')}
        ${annotations}
      </div>
      ${reader ? '<div id="revision-annotation-editor" data-annotation-editor hidden></div>' : ''}
    </div>`;
    const cover = workflowCover(presentation, "revision-current-cover");
    const description = presentation.description ? `<p class="revision-hero-description">${escape(presentation.description)}</p>` : '';
    root.innerHTML = header + `<section class="workflow-hero revision-hero">${cover}<div class="revision-hero-copy">
      <h1 title="${escape(presentation.title)}">${escape(presentation.title)}</h1>${description}
    </div></section>`
      + creationForm(inputs, submitLabels[lang], lang);
    const form = root.querySelector('form');
    showSelectedDocuments(form);
    const changeCover = form.querySelector('[data-replace-cover]');
    const coverOptions = form.querySelector('#revision-cover-options');
    changeCover.addEventListener('change', () => {
      coverOptions.disabled = coverOptions.hidden = !changeCover.checked;
    });
    function updateReady() {
      form.dataset.contributionReady = String(Boolean(form.elements.feedback.value.trim() || form.elements.annotations?.value || changeCover.checked));
    }
    form.addEventListener('input', updateReady);
    form.addEventListener('change', updateReady);
    updateReady();
    prepareContributionForm(form, lang);
    bindInstructionPickers(form, lang);
    bindCoverUpload(form, lang);
    const editor = root.querySelector('[data-annotation-editor]');
    if (editor) {
      const trigger = form.querySelector('.revision-annotation-trigger');
      trigger.addEventListener('click', () => {
        const opening = editor.hidden;
        editor.hidden = !opening;
        trigger.setAttribute('aria-expanded', String(opening));
      });
      import('./suggest.js?v=book-styles-1').then(({renderSuggest}) => {
        if (editor.isConnected) return renderSuggest({root:editor,form,book,lang,siteRoot,words});
      }).catch(() => { editor.textContent = annotationError[lang]; });
    }
    form.onsubmit = async event => {
      event.preventDefault();
      updateReady();
      if (form.dataset.contributionReady === 'false') return;
      const data = creationData(form, lang);
      if (!changeCover.checked) data.delete('coverDescription');
      const received = await submitContribution(words.feedbackSubject, [`Book ID: ${book.id}`], form.dataset.annotationLanguage || bookLanguage, form, [], data, 'edit');
      if (!received?.duplicateOf && (received?.bookId || received?.state === 'waiting_for_input_guard')) {
        const destination = new URL('account/dashboard.html', siteRoot);
        destination.search = new URLSearchParams({lang, tab:'books', ...(received.bookId ? { book:received.bookId } : {})});
        location.assign(destination.href);
      }
    };
  }

  async function renderAnnotationRecheck(book,lang) {
    const [{dashboardText}, {renderSuggest}] = await Promise.all([
      import('./dashboard-copy.js'), import('./suggest.js?v=book-styles-1'),
    ]);
    const t = key => dashboardText(lang,key);
    const title = t('Confirm correction');
    root.innerHTML = bookWorkflowHeader(title,book,lang);
    const status = document.createElement('p');
    status.className = 'workflow-status';
    status.setAttribute('role','status');
    root.append(status);
    const endpoint = new URL('api/dashboard/recheck-annotation',siteRoot);
    const changeId = params().get('recheck'), annotationId = params().get('annotation');
    const request = async (url,options) => {
      const response = await fetch(url,{credentials:'same-origin',cache:'no-store',...options});
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(t(result.error || 'Request failed'));
      return result;
    };
    try {
      const lookup = new URL(endpoint);
      lookup.search = new URLSearchParams({changeId,annotationId});
      const {bookId,item} = await request(lookup);
      if (!book || book.id !== bookId) throw Error(text[lang].missingBook);
      const form = document.createElement('form');
      form.className = 'workflow-form create-workflow-form';
      const editor = document.createElement('section');
      form.append(editor);
      root.append(form);
      await renderSuggest({root:editor,form,book,lang,siteRoot,words:text[lang],recheck:{
        item,
        async confirm(selection,revision) {
          await request(endpoint,{method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({changeId,annotationId,selection,revision})});
          const destination = new URL('account/dashboard.html',siteRoot);
          destination.search = new URLSearchParams({lang,tab:'books',book:bookId,dialog:'requests'});
          location.assign(destination.href);
        }
      }});
    } catch (error) {
      status.textContent = error.message;
    }
  }

  function renderFeedback(lang, animation = false) {
    if (!animation) {
      if (params().has('recheck')) void renderAnnotationRecheck(activeBook(),lang);
      else renderRevisionProposal(activeBook(), lang);
      return;
    }
    const labels = proposalLabels[lang];
    const existing = Boolean(activeBook()?.animation);
    const words = {...text[lang], feedbackTitle: labels[existing ? 6 : 4], promise: labels[existing ? 7 : 5], feedback: labels[8], feedbackHint: labels[9], feedbackSubject: existing ? "ScriptaHub animation improvement" : "ScriptaHub animation proposal"};
    const book = activeBook();
    if (!document.body.dataset.animationBook) document.title = `${words.feedbackTitle} · ScriptaHub`;
    const embedded = Boolean(document.body.dataset.animationBook);
    const bookTitle = book ? ScriptaBookView.model(book, lang).title : "";
    const animationContext = book ? ScriptaBookView.markup(book, {variant: "compact-context", language: lang, showTitle: false, showCategory: true, scrollDescription: true}) : "";
    root.classList.add("animation-contribution");
    root.innerHTML = `${embedded ? `<h2>${escape(words.feedbackTitle)}</h2>` : bookWorkflowHeader(words.feedbackTitle, book, lang)}
      <section class="workflow-layout animation-contribution-layout">
        ${bookTitle ? `<h${embedded ? 3 : 2} class="book-workflow-title">${escape(bookTitle)}</h${embedded ? 3 : 2}>` : ""}
        ${animationContext ? `<div class="animation-book-reminder">${animationContext}</div>` : ""}
        <form class="workflow-form" data-workflow-form>
          <p class="animation-contribution-question">${escape(words.promise)}</p>
          <div class="form-grid animation-contribution-fields">
            ${textarea(words.feedback, "feedback", words.feedbackHint, true)}
            ${textarea(words.sources, "sources", words.sourcesHint)}
          </div>
          <div class="animation-contribution-actions">
            ${book ? '<p class="animation-contribution-cost" data-creation-cost role="status"></p>' : ''}
            <button class="workflow-submit" type="submit"${book ? "" : " disabled"}>${escape(submitLabels[lang])}</button>
          </div>
          <p class="workflow-status" data-workflow-status aria-live="polite"></p>
        </form>
      </section>`;
    const form = root.querySelector("form");
    restoreDraft(form);
    form.dataset.contributionReady=String(Boolean(book));
    prepareContributionForm(form,lang);
    const cost = book ? costNotice(form,lang,'animationCost') : null;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (!book || cost?.value() === undefined || !form.reportValidity()) return;
      const data = new FormData(form);
      data.set('confirmedCost',String(cost.value()));
      const lines = [
        `Book ID: ${book.id}`, `Book: ${book.title[lang] || book.title.en}`, `Book directory: ${book.directory}`, `Edition language: ${lang}`,
        `Contribution type: ${existing ? "Animation improvement" : "Animation proposal"}`,
        `Animation source edition: ${book.animation?.edition || "Not yet produced"}`, `Animation file: ${book.animation?.shf || "None"}`,
        "PROPOSED CHANGE / FEEDBACK", data.get("feedback") || "", "", "SOURCES / CONTEXT", data.get("sources") || "",
      ];
      await submitContribution(`${words.feedbackSubject}: ${book.title[lang] || book.title.en}`, lines, lang, form, [], data, 'animation');
      if (form.dataset.refreshContributionCost === 'true') {
        delete form.dataset.refreshContributionCost;
        await cost.load();
      }
    });
  }

  function editionDownloads(book, edition, lang) {
    const words = text[lang], readingWords = ScriptaReading.labels[lang];
    const languages = [...new Set([...Object.keys(edition.pdf || {}), ...Object.keys(edition.readers || {})])]
      .filter(code => edition.pdf?.[code] || Object.values(edition.readers?.[code] || {}).some(Boolean));
    if (!languages.length) return '';
    const selected = languages.includes(lang) ? lang : languages.includes('en') ? 'en' : languages[0];
    const languageName = code => supportedLanguages.find(item => item.code === code)?.name || code;
    const selector = languages.length > 1
      ? `<select data-edition-language aria-label="${escape(editionLanguageLabels[lang])}">${languages.map(code =>
        `<option value="${escape(code)}"${code === selected ? ' selected' : ''}>${escape(languageName(code))}</option>`).join('')}</select>`
      : `<span class="workflow-note">${escape(languageName(selected))}</span>`;
    const path = file => `../${escape(book.directory)}/${escape(file)}`;
    const actions = languages.map(code => {
      const pdf = edition.pdf?.[code];
      const downloads = pdf ? `<a href="${path(pdf)}" download="${escape(ScriptaReading.pdfDownloadName(ScriptaBookView.model(book, code).title, edition.number))}">${escape(words.download)}</a>` : '';
      const readers = Object.entries(edition.readers?.[code] || {}).filter(([, file]) => file).map(([format, file]) =>
        `<a href="${path(file)}">${escape(format === 'shortContent' ? readingWords.short : readingWords.full)}</a>`).join('');
      return `<div class="edition-language-actions" data-edition-actions="${escape(code)}"${code === selected ? '' : ' hidden'}>${downloads}${readers}</div>`;
    }).join('');
    return `<div class="edition-downloads">${selector}${actions}</div>`;
  }

  async function renderEditions(lang) {
    const words = text[lang];
    const book = activeBook();
    const presentation = book && ScriptaBookView.model(book, lang);
    const bookTitle = presentation?.title;
    const header = bookWorkflowHeader(words.editionsTitle, book, lang);
    document.title = `${words.editionsTitle} · ${bookTitle || "ScriptaHub"}`;
    if (!book) {
      root.innerHTML = `${header}<p class="workflow-message">${escape(words.missingBook)}</p>`;
      return;
    }
    root.innerHTML = `${header}<h2 class="book-workflow-title">${escape(bookTitle)}</h2><section class="editions-list" data-editions-list><p class="workflow-message">…</p></section>`;
    const list = root.querySelector("[data-editions-list]");
    try {
      const response = await fetch(`../${book.directory}/book.json`);
      if (!response.ok) throw new Error(String(response.status));
      const {history} = await response.json();
      if (!list.isConnected) return;
      list.innerHTML = [...history.editions].sort((a, b) => Number(b.number) - Number(a.number)).map((edition) => {
        const preparing = edition.status === "preparing";
        const isCurrent = edition.id === history.currentEdition;
        const current = preparing ? `<span class="publication-status">${escape(globalThis.ScriptaReading.preparationLabels[lang])}</span>` : isCurrent ? `<span class="edition-date">${escape(words.current)}</span>` : "";
        const label = edition.label?.[lang] || edition.label?.en || `Edition ${edition.number}`;
        const changes = edition.changes?.[lang] || edition.changes?.en || "";
        const date = preparing ? "" : edition.datePrecision === "year" ? edition.publishedAt.slice(0, 4) : new Intl.DateTimeFormat(lang, { dateStyle: "long" }).format(new Date(`${edition.publishedAt}T12:00:00`));
        const coverPath = edition.covers?.[lang] || edition.covers?.en || Object.values(edition.covers || {}).find(Boolean);
        const coverUrl = coverPath ? `../${book.directory}/${coverPath}` : isCurrent ? presentation.thumbnail : '';
        const cover = `<img class="edition-history-cover" data-book-cover data-book-id="${escape(book.id)}" ${coverUrl ? `src="${escape(coverUrl)}"` : ""} alt="${escape(`${bookTitle} · ${label}`)}" loading="lazy">`;
        return `<article class="edition-card">${cover}
          <div class="edition-card-details">
            <div class="edition-card-toolbar">
              <div class="edition-card-meta">${current}${date ? `<time class="edition-date" datetime="${escape(edition.publishedAt)}">${escape(date)}</time>` : ""}</div>
              ${editionDownloads(book, edition, lang)}
            </div>
            <h3>${escape(label)}</h3>
            <p class="edition-changes"><strong>${escape(words.changes)}:</strong> ${escape(changes)}</p>
          </div>
        </article>`;
      }).join("");
      list.addEventListener('change', ({target}) => {
        if (!target.matches('[data-edition-language]')) return;
        for (const actions of target.parentElement.querySelectorAll('[data-edition-actions]')) {
          actions.hidden = actions.dataset.editionActions !== target.value;
        }
      });
    } catch {
      list.innerHTML = `<p class="workflow-message">${escape(words.loadError)}</p>`;
    }
  }

  const contributionLink = (name, href) => {
    try { const url = new URL(href); if (!["https:", "http:"].includes(url.protocol)) return escape(name); return `<a href="${escape(url.href)}" rel="noopener noreferrer">${escape(name)}</a>`; }
    catch { return escape(name); }
  };
  function contributionDescription(value) {
    return (Array.isArray(value) ? value : [value || ""]).map(part => typeof part === "string" ? escape(part) : contributionLink(part.label, part.url)).join("");
  }
  function contributionCard(release, lang) {
    const label = release.label?.[lang] || release.label?.en || release.edition;
    const entries = release.entries.map(entry => `<li class="contributor-entry">
      <strong>${contributionLink(entry.name, entry.url)}</strong>
      <p>${contributionDescription(entry.description?.[lang] || entry.description?.en)}</p>
    </li>`).join("");
    return `<article class="contribution-edition" data-contribution-edition="${escape(release.edition)}">
      <h3>${escape(label)}</h3>
      <ul class="contribution-entries" role="list">${entries}</ul>
    </article>`;
  }

  async function renderCollaborators(lang) {
    const [{dashboardText}, {creditedEditions, revealCollaboratorManagement}] = await Promise.all([
      import(new URL("assets/dashboard-copy.js", siteRoot)),
      import(new URL("assets/book-collaborators.js", siteRoot)),
    ]);
    const book = activeBook(), words = text[lang], title = dashboardText(lang, "Collaborators");
    const presentation = book && ScriptaBookView.model(book, lang);
    const bookTitle = presentation?.title;
    const header = bookWorkflowHeader(title, book, lang);
    document.title = `${title} · ${bookTitle || "ScriptaHub"}`;
    if (!book) { root.innerHTML = `${header}<p class="workflow-message">${escape(words.missingBook)}</p>`; return; }
    const releases = creditedEditions(book).sort((a,b) => Number(b.number) - Number(a.number));
    const credits = releases.map(release => contributionCard(release, lang)).join("");
    root.innerHTML = `${header}
      <div class="collaborators-book">
        ${workflowCover(presentation, "collaborators-cover")}
        <div class="collaborators-book-copy">
          <h1 class="book-workflow-title">${escape(bookTitle)}</h1>
          ${presentation.description ? `<p class="collaborators-description">${escape(presentation.description)}</p>` : ""}
        </div>
      </div>
      <section class="contributors-list" aria-labelledby="published-contributions">
        <div class="contributors-heading">
          <h2 id="published-contributions">${escape(dashboardText(lang, "Published contributions"))}</h2>
          <a class="button button-quiet" data-manage-book-collaborators hidden>${escape(dashboardText(lang, "Manage collaborator access"))}</a>
        </div>
        ${credits
          ? `<p class="contributors-scope">${escape(dashboardText(lang, "People and organizations credited in each published edition."))}</p>${credits}`
          : `<p class="contributors-scope">${escape(dashboardText(lang, "No published contributions listed."))}</p>`}
      </section>`;
    void revealCollaboratorManagement(root.querySelector("[data-manage-book-collaborators]"), siteRoot, book.id, lang);
  }

  function renderTranslation(lang) {
    const reading = globalThis.ScriptaReading;
    const words = reading.labels[lang];
    const book = activeBook();
    document.title = `${words.title} · ScriptaHub`;
    if (!book) {
      root.innerHTML = `${pageHero("ScriptaHub", words.title, words.lead)}<p class="workflow-message">${escape(words.missing)}</p><a class="button" href="../index.html?lang=${lang}">ScriptaHub</a>`;
      return;
    }
    const target = reading.locale(params().get("target") || lang);
    const format = reading.formatName(params().get("format"));
    root.innerHTML = `${backToBook(book, lang)}${pageHero("ScriptaHub", words.title, words.lead)}<section class="workflow-layout"><form class="workflow-form" data-translation-form><div class="form-grid"><label class="form-field"><span>${escape(words.target)}</span><select name="target">${supportedLanguages.map(({ code, name }) => `<option value="${code}"${code === target ? " selected" : ""}>${escape(name)}</option>`).join("")}</select></label><label class="form-field"><span>${escape(words.format)}</span><select name="format"><option value="read"${format === "read" ? " selected" : ""}>${escape(words.full)}</option><option value="short"${format === "short" ? " selected" : ""}>${escape(words.short)}</option></select></label>${textarea(words.note, "note", "")}</div><div data-translation-available hidden><p>${escape(words.available)}</p><a class="button" data-translation-read>${escape(words.read)}</a></div><button class="workflow-submit" type="submit">${escape(submitLabels[lang])}</button><p class="workflow-note" data-translation-mail-note>${escape(ScriptaContributionBridge.note(lang))}</p><p class="workflow-status" data-workflow-status aria-live="polite"></p></form>${bookContext(book, lang, { ...text[lang], back: words.back })}</section>`;
    const form = root.querySelector("[data-translation-form]");
    restoreDraft(form);
    prepareContributionForm(form,lang);
    const update = () => {
      const data = new FormData(form);
      const selected = data.get("target");
      const selectedFormat = data.get("format");
      const present = reading.available(book, selected, selectedFormat);
      form.querySelector("[data-translation-available]").hidden = !present;
      form.querySelector('[type="submit"]').hidden = present;
      form.querySelector("[data-translation-mail-note]").hidden = present;
      form.querySelector(".inline-contribution-agreement").hidden = present;
      const availableUrl = present ? reading.readingUrl(book, selected, selectedFormat, lang, new URL("../", location.href)) : null;
      if (availableUrl) form.querySelector("[data-translation-read]").href = availableUrl.href;
      else form.querySelector("[data-translation-read]").removeAttribute("href");
      const url = new URL(location.href);
      url.searchParams.set("target", selected);
      url.searchParams.set("format", selectedFormat);
      history.replaceState({}, "", url);
    };
    form.querySelectorAll("select").forEach((select) => select.addEventListener("change", update));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const data = new FormData(form);
      if (reading.available(book, data.get("target"), data.get("format"))) { update(); return; }
      submitContribution(`ScriptaHub translation request: ${book.title.en}`, [`Book ID: ${book.id}`, `Target language: ${data.get("target")}`, `Reading format: ${data.get("format")}`, `Source edition: ${book.currentEdition || "current"}`, `Note: ${data.get("note") || ""}`], lang, form);
    });
    update();
  }

  function render(lang = language()) {
    const page = document.body.dataset.workflowPage;
    root.toggleAttribute('data-revision-workflow', page === 'feedback' && !document.body.dataset.animationBook);
    document.body.toggleAttribute("data-book-workflow", ["feedback","editions","contributors","translate","fork","animation-request","agreement"].includes(page));
    if (page === "agreement") renderAgreement(lang);
    else if (page === "animation-request" || document.body.dataset.animationBook) renderFeedback(lang, true);
    else if (page === "contributors") void renderCollaborators(lang);
    else if (page === "fork") renderFork(lang);
    else if (page === "translate") renderTranslation(lang);
    else if (page === "create") renderCreate(lang);
    else if (page === "feedback") renderFeedback(lang);
    else renderEditions(lang);
  }

  const initialize = () => {
    document.addEventListener("scriptahub:language", event => render(event.detail.language));
    render();
  };
  if (!directory || book || document.body.dataset.workflowPage === "create") initialize();
  else import(new URL("assets/catalogue-client.js", siteRoot))
    .then(({ catalogue }) => catalogue("book", { directory }))
    .then(result => { book = result.book; })
    .catch(error => console.error(error))
    .finally(initialize);
})();
