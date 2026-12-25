import { currentLanguage } from './i18n/languages.js';
import { text, noMatch, unavailable } from './i18n/locales/librarian.js';
(() => {
  "use strict";

  const root = document.querySelector("[data-librarian-content]");
  if (!root) return;
  const client = import(new URL("catalogue-client.js?v=librarian-get-1", import.meta.url));
  let pending;

  const escape = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  function resultMarkup(result, maximum, language, words) {
    const book = result.book;
    const relevance = maximum > 0 ? Math.max(1, Math.round(result.score / maximum * 100)) : 0;
    const matched = result.keywords.length ? result.keywords : (book.keywords?.[language] || book.keywords?.en || []).slice(0, 3);
    return ScriptaBookView.markup(book, {variant: "librarian", language,
      relevance, scoreLabel: words.score, keywords: matched, keywordsLabel: words.keywords});
  }

  async function render(language = currentLanguage()) {
    const words = text[language];
    const query = new URLSearchParams(location.hash.slice(1)).get("request")?.trim() || "";
    pending?.abort();
    if (!query) {
      location.replace(`../index.html?lang=${language}#ask-librarian`);
      return;
    }
    const request = pending = new AbortController();
    let results;
    root.setAttribute("aria-busy", "true");
    try {
      const { librarianRecommendations } = await client;
      ({ results } = await librarianRecommendations(query, language, request.signal));
    } catch (error) {
      if (request.signal.aborted) return;
      console.error(error);
    } finally {
      if (!request.signal.aborted) root.removeAttribute("aria-busy");
    }
    if (request.signal.aborted) return;
    const maximum = results?.[0]?.score || 0;
    const feedbackParams = new URLSearchParams({ lang: language });
    const feedbackRequest = query ? `#${new URLSearchParams({ request: query }).toString()}` : "";
    document.title = `${words.kicker} · ScriptaHub`;
    ScriptaBookView.unmount(root);
    root.innerHTML = `
      <section class="workflow-hero workflow-hero-compact">
        <div>
          <p class="eyebrow">${escape(words.kicker)}</p>
          <h1>“${escape(query)}”</h1>
          ${results ? `<p class="lead" role="status">${escape(words.results(results.length))}</p>` : ""}
        </div>
        <a class="button button-quiet" href="feedback.html?${feedbackParams.toString()}${escape(feedbackRequest)}">${escape(words.feedback)}</a>
      </section>
      <div class="librarian-results-list">
        ${results?.length ? results.map(result => resultMarkup(result, maximum, language, words)).join("") :
          `<p class="workflow-message"${results ? "" : ' role="alert"'}>${escape(results ? noMatch[language] : unavailable[language])} <a href="../all-books/index.html?lang=${language}">${escape(words.allBooks)}</a></p>`}
      </div>`;
    ScriptaBookView.mount(root);
  }

  addEventListener("popstate", () => render());
  document.addEventListener("scriptahub:language", (event) => render(event.detail.language));
  addEventListener("hashchange", () => render());
  render();
})();
