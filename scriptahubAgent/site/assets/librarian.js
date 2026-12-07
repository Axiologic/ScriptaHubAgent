(() => {
  "use strict";

  const root = document.querySelector("[data-librarian-content]");
  if (!root) return;
  const client = import(new URL("catalogue-client.js", document.currentScript.src));
  let pending;

  const text = {
    en: { kicker: "AI Librarian", results: (count) => `${count} ${count === 1 ? "recommendation" : "recommendations"}`, score: "match", keywords: "Matched ideas", details: "View Book", feedback: "Help improve these recommendations", feedbackNote: "Tell us what the Librarian understood well or missed." },
    fr: { kicker: "Bibliothécaire IA", results: (count) => `${count} recommandation${count > 1 ? "s" : ""}`, score: "correspondance", keywords: "Idées correspondantes", details: "Voir le livre", feedback: "Améliorer ces recommandations", feedbackNote: "Dites-nous ce que le bibliothécaire a bien compris ou oublié." },
    de: { kicker: "KI-Bibliothekar", results: (count) => `${count} Empfehlung${count === 1 ? "" : "en"}`, score: "Treffer", keywords: "Passende Ideen", details: "Buch ansehen", feedback: "Diese Empfehlungen verbessern", feedbackNote: "Sagen Sie uns, was der Bibliothekar richtig verstanden oder übersehen hat." },
    es: { kicker: "Bibliotecario IA", results: (count) => `${count} recomendación${count === 1 ? "" : "es"}`, score: "coincidencia", keywords: "Ideas relacionadas", details: "Ver libro", feedback: "Ayuda a mejorar estas recomendaciones", feedbackNote: "Cuéntanos qué entendió bien el Bibliotecario o qué pasó por alto." },
    pt: { kicker: "Bibliotecário IA", results: (count) => `${count} recomendação${count === 1 ? "" : "ões"}`, score: "correspondência", keywords: "Ideias relacionadas", details: "Ver livro", feedback: "Ajude a melhorar estas recomendações", feedbackNote: "Conte-nos o que o Bibliotecário entendeu bem ou deixou escapar." },
    it: { kicker: "Bibliotecario IA", results: (count) => `${count} raccomandazion${count === 1 ? "e" : "i"}`, score: "corrispondenza", keywords: "Idee corrispondenti", details: "Vedi il libro", feedback: "Aiuta a migliorare questi consigli", feedbackNote: "Dicci che cosa il Bibliotecario ha capito bene o non ha colto." },
    ro: { kicker: "Bibliotecarul AI", results: (count) => `${count} ${count === 1 ? "recomandare" : "recomandări"}`, score: "potrivire", keywords: "Idei potrivite", details: "Vezi cartea", feedback: "Ajută-ne să îmbunătățim recomandările", feedbackNote: "Spune-ne ce a înțeles bine Bibliotecarul și ce i-a scăpat." },
    pl: { kicker: "Bibliotekarz AI", results: (count) => `${count} rekomendacj${count === 1 ? "a" : "i"}`, score: "dopasowanie", keywords: "Pasujące idee", details: "Zobacz książkę", feedback: "Pomóż ulepszyć rekomendacje", feedbackNote: "Powiedz nam, co Bibliotekarz dobrze zrozumiał, a co pominął." },
  };
  const noMatch = {
    en: "No books match this question yet. Try another subject or browse the full library.",
    fr: "Aucun livre ne correspond encore à cette question. Essayez un autre sujet ou parcourez la bibliothèque.",
    de: "Zu dieser Frage passt noch kein Buch. Versuchen Sie ein anderes Thema oder stöbern Sie in der Bibliothek.",
    es: "Todavía no hay libros para esta pregunta. Prueba otro tema o explora la biblioteca.",
    pt: "Ainda não há livros para esta pergunta. Experimente outro tema ou explore a biblioteca.",
    it: "Non ci sono ancora libri per questa domanda. Prova un altro argomento o esplora la biblioteca.",
    ro: "Nu există încă o carte potrivită pentru această întrebare. Încearcă alt subiect sau răsfoiește biblioteca.",
    pl: "Nie ma jeszcze książek pasujących do tego pytania. Spróbuj innego tematu lub przejrzyj bibliotekę.",
  };

  const escape = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
  const currentLanguage = () => text[document.documentElement.lang] ? document.documentElement.lang : "en";
  function resultMarkup(result, index, maximum, language, words) {
    const book = result.book;
    const relevance = maximum > 0 ? Math.max(1, Math.round(result.score / maximum * 100)) : 0;
    const matched = result.keywords.length ? result.keywords : (book.keywords?.[language] || book.keywords?.en || []).slice(0, 3);
    return ScriptaBookView.markup(book, {variant: "librarian", language, rank: index + 1,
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
      results = [];
      console.error(error);
    } finally {
      if (!request.signal.aborted) root.removeAttribute("aria-busy");
    }
    if (request.signal.aborted) return;
    const maximum = results[0]?.score || 0;
    const feedbackParams = new URLSearchParams({ lang: language });
    const feedbackRequest = query ? `#${new URLSearchParams({ request: query }).toString()}` : "";
    document.title = `${words.kicker} · ScriptaHub`;
    ScriptaBookView.unmount(root);
    root.innerHTML = `<section class="librarian-results librarian-results-page" aria-live="polite"><header><div><p class="eyebrow">${escape(words.results(results.length))}</p><h1>“${escape(query)}”</h1></div></header><div class="librarian-results-list">${results.length ? results.map((result, index) => resultMarkup(result, index, maximum, language, words)).join("") : `<p>${escape(noMatch[language])} <a href="../all-books/index.html?lang=${language}">${escape(language === "ro" ? "Toate cărțile" : "All Books")}</a></p>`}</div><div class="librarian-results-help"><a class="librarian-feedback-link" href="feedback.html?${feedbackParams.toString()}${feedbackRequest}"><span>${escape(words.feedback)}</span><small>${escape(words.feedbackNote)}</small></a></div></section>`;
    ScriptaBookView.mount(root);
  }

  addEventListener("popstate", () => render());
  document.addEventListener("scriptahub:language", (event) => render(event.detail.language));
  addEventListener("hashchange", () => render());
  render();
})();
