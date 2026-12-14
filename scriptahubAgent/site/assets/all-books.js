import { catalogue } from './catalogue-client.js';
import { shelfLabel, local } from './library-shelves.js';

(() => {
  "use strict";
  const host = document.querySelector("[data-all-books]");
  if (!host) return;
  let pending;

  const ui = {
    en: ["All Books", "Browse the complete library by subject. Every book appears in one shelf; use search to find a title or idea across all shelves.", "Search books, subjects or ideas", "books across", "shelves", "No books match your search.", "Categories"],
    fr: ["Tous les livres", "Parcourez toute la bibliothèque par sujet. Chaque livre figure dans un rayon ; cherchez un titre ou une idée dans tous les rayons.", "Rechercher un livre, un sujet ou une idée", "livres dans", "rayons", "Aucun livre ne correspond à cette recherche.", "Catégories"],
    de: ["Alle Bücher", "Entdecken Sie die gesamte Bibliothek nach Themen. Jedes Buch steht in einem Regal; die Suche erfasst alle Regale.", "Bücher, Themen oder Ideen suchen", "Bücher in", "Regalen", "Keine Bücher gefunden.", "Kategorien"],
    es: ["Todos los libros", "Explora toda la biblioteca por temas. Cada libro aparece en una sección; la búsqueda abarca todas.", "Buscar libros, temas o ideas", "libros en", "secciones", "No hay libros que coincidan.", "Categorías"],
    pt: ["Todos os livros", "Explore toda a biblioteca por assunto. Cada livro aparece numa secção; a pesquisa abrange todas.", "Pesquisar livros, temas ou ideias", "livros em", "secções", "Nenhum livro corresponde à pesquisa.", "Categorias"],
    it: ["Tutti i libri", "Esplora tutta la biblioteca per argomento. Ogni libro compare in una sezione; la ricerca le comprende tutte.", "Cerca libri, argomenti o idee", "libri in", "sezioni", "Nessun libro corrisponde alla ricerca.", "Categorie"],
    ro: ["Toate cărțile", "Răsfoiește întreaga bibliotecă pe teme. Fiecare carte are un raft; căutarea acoperă toate rafturile.", "Caută cărți, subiecte sau idei", "cărți în", "rafturi", "Nicio carte nu corespunde căutării.", "Categorii"],
    pl: ["Wszystkie książki", "Przeglądaj całą bibliotekę według tematów. Każda książka należy do jednej kategorii; wyszukiwarka obejmuje wszystkie.", "Szukaj książek, tematów lub pomysłów", "książek w", "kategoriach", "Brak pasujących książek.", "Kategorie"],
  };
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const moreLabels = { en: "Show more", ro: "Arată mai multe", fr: "Afficher plus", de: "Mehr anzeigen",
    es: "Mostrar más", pt: "Mostrar mais", it: "Mostra altro", pl: "Pokaż więcej" };
  const errorLabels = { en: "The library could not be loaded.", ro: "Biblioteca nu s-a putut încărca.",
    fr: "La bibliothèque n’a pas pu être chargée.", de: "Die Bibliothek konnte nicht geladen werden.",
    es: "No se pudo cargar la biblioteca.", pt: "Não foi possível carregar a biblioteca.",
    it: "Non è stato possibile caricare la biblioteca.", pl: "Nie udało się wczytać biblioteki." };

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
  const language = () => ui[document.documentElement.lang] ? document.documentElement.lang : "en";
  document.addEventListener("scriptahub:language", event => render(event.detail.language));
  render(language());
})();
