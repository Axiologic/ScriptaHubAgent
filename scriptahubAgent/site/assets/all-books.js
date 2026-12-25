import { currentLanguage as language } from './i18n/languages.js';
import { ui } from './i18n/locales/all-books.js';
import { moreLabels, errorLabels } from './i18n/locales/common.js';
import { catalogue } from './catalogue-client.js';
import { shelfLabel, local } from './library-shelves.js';

(() => {
  "use strict";
  const host = document.querySelector("[data-all-books]");
  if (!host) return;
  let pending;

  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));

  function bookMarkup(book, language, categoryLabel) {
    const path = book.editions?.[language]?.book || book.editions?.en?.book || Object.values(book.editions || {}).find(edition => edition.book)?.book;
    const href = path ? new URL(`../${path}?lang=${language}`, location.href).href : "";
    const artwork = local(book.thumbnailUrl, language) || local(book.coverUrl, language);
    const thumbnail = artwork ? new URL(`../${artwork}`, location.href).href : "";
    const details = [local(book.subtitle, language), categoryLabel].filter(Boolean).join(" · ");
    return `<article class="library-item"><a href="${escape(href)}" tabindex="-1" aria-hidden="true"><img data-book-cover data-book-id="${escape(book.id)}" ${thumbnail ? `src="${escape(thumbnail)}"` : ""} alt="" loading="lazy"></a><div><h3><a href="${escape(href)}">${escape(local(book.title, language))}</a></h3><p>${escape(details)}</p></div></article>`;
  }

  function render(language) {
    const words = ui[language] || ui.en;
    document.title = `${words[0]} · ScriptaHub`;
    document.documentElement.lang = language;
    const prior = host.querySelector("input")?.value || "";
    host.innerHTML = `<header class="library-heading"><h1>${escape(words[0])}</h1><p>${escape(words[1])}</p></header><div class="library-controls"><input class="library-search" type="search" aria-label="${escape(words[2])}" placeholder="${escape(words[2])}" value="${escape(prior)}"><details class="library-category-picker"${matchMedia("(max-width: 600px)").matches ? "" : " open"}><summary>${escape(words[6])}</summary><nav class="library-categories" aria-label="${escape(words[6])}"></nav></details></div><p class="library-count" aria-live="polite"></p><div class="library-sections"></div>`;
    const input = host.querySelector("input");
    const categories = host.querySelector(".library-categories");
    categories.addEventListener("click", event => { if (event.target.closest("a") && matchMedia("(max-width: 600px)").matches) categories.closest("details").open = false; });
    const sections = host.querySelector(".library-sections");
    const count = host.querySelector(".library-count");
    const draw = async (request, q) => {
      try {
        const data = await catalogue("listing", { lang: language, q }, request.signal);
        if (request.signal.aborted) return;
        categories.innerHTML = data.shelves.map(({id, total}) =>
          `<a href="#${id}">${escape(shelfLabel(id, language))}<small>${total}</small></a>`).join("");
        count.textContent = `${data.total} ${words[3]} ${data.shelves.length} ${words[4]}`;
        sections.replaceChildren();
        if (!data.total) {
          sections.innerHTML = `<p class="library-empty">${escape(words[5])}</p>`;
          return;
        }
        for (const group of data.shelves) {
          const categoryLabel = shelfLabel(group.id, language);
          const section = document.createElement("section");
          section.className = "library-section";
          section.id = group.id;
          section.innerHTML = `<h2>${escape(categoryLabel)}</h2><div class="library-list"></div>`;
          sections.append(section);
          const list = section.querySelector(".library-list");
          const appendPage = ({ books, next }) => {
            list.insertAdjacentHTML("beforeend", books.map(book => bookMarkup(book, language, categoryLabel)).join(""));
            if (next === null) return;
            const more = document.createElement("button");
            more.type = "button";
            more.className = "button button-quiet";
            more.textContent = moreLabels[language];
            more.onclick = async () => {
              more.disabled = true;
              try {
                const update = await catalogue("listing", { lang: language, q, shelf: group.id, cursor: next }, request.signal);
                if (request.signal.aborted) return;
                const page = update.shelves[0];
                if (page) appendPage(page);
                more.remove();
              } catch (error) {
                if (request.signal.aborted) return;
                if (error.status === 409) { requestListing(); return; }
                count.textContent = errorLabels[language];
                more.disabled = false;
              }
            };
            section.append(more);
          };
          appendPage(group);
        }
      } catch (error) {
        if (!request.signal.aborted) count.textContent = errorLabels[language];
      } finally {
        if (!request.signal.aborted) sections.removeAttribute("aria-busy");
      }
    };
    let delay;
    const requestListing = (debounce = false) => {
      clearTimeout(delay);
      pending?.abort();
      const request = pending = new AbortController();
      const q = input.value.trim();
      sections.setAttribute("aria-busy", "true");
      if (debounce) delay = setTimeout(() => !request.signal.aborted && draw(request, q), 180);
      else void draw(request, q);
    };
    input.addEventListener("input", () => requestListing(true));
    requestListing();
  }
  document.addEventListener("scriptahub:language", event => render(event.detail.language));
  render(language());
})();
