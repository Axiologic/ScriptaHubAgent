import { currentLanguage } from './i18n/languages.js';
import { text, backLabels, agreement } from './i18n/locales/librarian-feedback.js';
(() => {
  "use strict";

  const root = document.querySelector("[data-librarian-content]");
  if (!root) return;

  const escape = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);

  function render(language = currentLanguage()) {
    const words = text[language];
    const draft = root.querySelector("form");
    const initialQuery = new URLSearchParams(location.hash.slice(1)).get("request") || "";
    const request = draft?.elements.request.value ?? initialQuery;
    const expectations = draft?.elements.expectations.value ?? "";
    const back = initialQuery ? `index.html?lang=${language}${location.hash}` : `../index.html?lang=${language}#ask-librarian`;
    document.title = `${words.title} · ScriptaHub`;
    document.querySelector('meta[name="description"]')?.setAttribute("content", words.lead);
    root.innerHTML = `
      <section class="workflow-hero workflow-hero-compact">
        <div>
          <h1>${escape(words.title)}</h1>
          <p class="lead">${escape(words.lead)}</p>
        </div>
        <div class="workflow-back"><a class="button button-quiet" href="${escape(back)}">${escape(backLabels[language])}</a></div>
      </section>
      <section class="workflow-layout create-workflow-layout">
        <form class="workflow-form create-workflow-form" data-librarian-form>
          <div class="form-grid create-book-brief librarian-feedback-fields">
            <label class="form-field"><span>${escape(words.request)}<span class="required-indicator" aria-hidden="true"> *</span></span><textarea name="request" required placeholder="${escape(words.requestHint)}">${escape(request)}</textarea></label>
            <label class="form-field"><span>${escape(words.expectations)}<span class="required-indicator" aria-hidden="true"> *</span></span><textarea name="expectations" required placeholder="${escape(words.expectationsHint)}">${escape(expectations)}</textarea></label>
          </div>
          <div class="create-form-footer">
            <div>
              <label class="contract-accept"><input type="checkbox" name="agreement" required${draft?.elements.agreement.checked ? " checked" : ""}><span>${escape(agreement[language])} · <a href="../agreement/index.html?lang=${language}">ScriptaHub</a></span></label>
              <p class="workflow-status" data-librarian-status aria-live="polite"></p>
            </div>
            <button class="workflow-submit" type="submit">${escape(words.send)}</button>
          </div>
        </form>
      </section>`;
    root.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (!form.reportValidity()) return;
      const data = new FormData(form);
      const values = Object.fromEntries([...data].filter(([key]) => key !== 'agreement'));
      const status = root.querySelector('[data-librarian-status]');
      try {
        form.dataset.submissionId ||= await ScriptaContributionBridge.newSubmissionId();
        const metadata = {submissionId: form.dataset.submissionId, kind:'librarian-feedback', agreementVersion:await ScriptaContributionBridge.agreementVersion(), agreementAccepted:true, values, language};
        await globalThis.ScriptaContributionBridge.submitDirect(metadata, [], status, form.querySelector('button[type=submit]'));
      } catch (error) { status.textContent = error.message; }
    });
  }

  document.addEventListener("scriptahub:language", (event) => render(event.detail.language));
  render();
})();
