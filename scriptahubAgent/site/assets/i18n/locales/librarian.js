import { shared } from '../shared.js';
export const text = {
  en: { allBooks: shared["All Books"].en, kicker: "AI Librarian", results: (count) => `${count} ${count === 1 ? "recommendation" : "recommendations"}`, score: "match", keywords: "Matched ideas", details: shared["View Book"].en, feedback: "Help improve these recommendations" },
  fr: { allBooks: shared["All Books"].fr, kicker: "Bibliothécaire IA", results: (count) => `${count} recommandation${count > 1 ? "s" : ""}`, score: "correspondance", keywords: "Idées correspondantes", details: shared["View Book"].fr, feedback: "Améliorer ces recommandations" },
  de: { allBooks: shared["All Books"].de, kicker: "KI-Bibliothekar", results: (count) => `${count} Empfehlung${count === 1 ? "" : "en"}`, score: "Treffer", keywords: "Passende Ideen", details: shared["View Book"].de, feedback: "Diese Empfehlungen verbessern" },
  es: { allBooks: shared["All Books"].es, kicker: "Bibliotecario IA", results: (count) => `${count} recomendación${count === 1 ? "" : "es"}`, score: "coincidencia", keywords: "Ideas relacionadas", details: shared["View Book"].es, feedback: "Ayuda a mejorar estas recomendaciones" },
  pt: { allBooks: shared["All Books"].pt, kicker: "Bibliotecário IA", results: (count) => `${count} recomendação${count === 1 ? "" : "ões"}`, score: "correspondência", keywords: "Ideias relacionadas", details: shared["View Book"].pt, feedback: "Ajude a melhorar estas recomendações" },
  it: { allBooks: shared["All Books"].it, kicker: "Bibliotecario IA", results: (count) => `${count} raccomandazion${count === 1 ? "e" : "i"}`, score: "corrispondenza", keywords: "Idee corrispondenti", details: shared["View Book"].it, feedback: "Aiuta a migliorare questi consigli" },
  ro: { allBooks: shared["All Books"].ro, kicker: "Bibliotecarul AI", results: (count) => `${count} ${count === 1 ? "recomandare" : "recomandări"}`, score: "potrivire", keywords: "Idei potrivite", details: shared["View Book"].ro, feedback: "Ajută-ne să îmbunătățim recomandările" },
  pl: { allBooks: shared["All Books"].pl, kicker: "Bibliotekarz AI", results: (count) => `${count} rekomendacj${count === 1 ? "a" : "i"}`, score: "dopasowanie", keywords: "Pasujące idee", details: shared["View Book"].pl, feedback: "Pomóż ulepszyć rekomendacje" },
};

export const noMatch = {
  en: "No books match this question yet. Try another subject or browse the full library.",
  fr: "Aucun livre ne correspond encore à cette question. Essayez un autre sujet ou parcourez la bibliothèque.",
  de: "Zu dieser Frage passt noch kein Buch. Versuchen Sie ein anderes Thema oder stöbern Sie in der Bibliothek.",
  es: "Todavía no hay libros para esta pregunta. Prueba otro tema o explora la biblioteca.",
  pt: "Ainda não há livros para esta pergunta. Experimente outro tema ou explore a biblioteca.",
  it: "Non ci sono ancora libri per questa domanda. Prova un altro argomento o esplora la biblioteca.",
  ro: "Nu există încă o carte potrivită pentru această întrebare. Încearcă alt subiect sau răsfoiește biblioteca.",
  pl: "Nie ma jeszcze książek pasujących do tego pytania. Spróbuj innego tematu lub przejrzyj bibliotekę.",
};

export const unavailable = {
  en: "Recommendations couldn't be loaded. Try again or browse the full library.",
  fr: "Impossible de charger les recommandations. Réessayez ou parcourez la bibliothèque.",
  de: "Die Empfehlungen konnten nicht geladen werden. Versuchen Sie es erneut oder stöbern Sie in der Bibliothek.",
  es: "No se pudieron cargar las recomendaciones. Inténtalo de nuevo o explora la biblioteca.",
  pt: "Não foi possível carregar as recomendações. Tente novamente ou explore a biblioteca.",
  it: "Impossibile caricare i consigli. Riprova o esplora la biblioteca.",
  ro: "Recomandările nu s-au putut încărca. Încearcă din nou sau răsfoiește biblioteca.",
  pl: "Nie udało się wczytać rekomendacji. Spróbuj ponownie lub przejrzyj bibliotekę.",
};
