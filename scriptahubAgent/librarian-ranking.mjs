const stopWords = {
  en: "a an and are as at be book books by can do for from how i in is it me my of on or read should that the this to want what which with without would you your",
  fr: "a au aux avec ce ces comment dans de des du en est et je la le les livre livres me mon ou par pour que quel quelle qui sans sur un une vous votre",
  de: "als am an auf aus bei buch bücher das der die ein eine für ich in ist kann mit ohne oder über und von was welche wie zu zum",
  es: "a al como con de del el en es esta este la las libro libros los me mi o para por que qué sin sobre un una y yo",
  pt: "a ao como com da das de do dos e em é este esta eu livro livros me meu o os ou para por que sem sobre um uma",
  it: "a al che come con da dei del della di e è gli i il in io la le libro libri mi o per quale senza su un una",
  ro: "a ai al ale ca care carte cărți ce cine cu cum de despre din este eu fără în la o pe pentru prin să sau un una vreau",
  pl: "a bez co czy dla do i jak jest książka książki mi na o od po przez się ta ten w z za ze",
};

const normalise = (value) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const termsFor = (value, language, removeStops = true) => {
  const terms = normalise(value).split(/\s+/).filter((term) => term.length > 1);
  if (!removeStops) return terms;
  const blocked = new Set(normalise(stopWords[language] || stopWords.en).split(" "));
  const useful = terms.filter((term) => !blocked.has(term));
  return useful;
};
const gramsFor = term => {
  const padded = `^${term}$`;
  return Array.from({ length: padded.length - 2 }, (_, index) => padded.slice(index, index + 3));
};
const ngrams = terms => terms.flatMap(gramsFor);

function documentTerms(book, language) {
  const title = termsFor(book.title?.[language] || book.title?.en, language, false);
  const alternateTitles = Object.entries(book.title || {}).filter(([code]) => code !== language)
    .flatMap(([, value]) => termsFor(value, language, false));
  const aliases = [book.sourceId, ...(book.sourceAliases || [])]
    .flatMap((value) => termsFor(value, language, false));
  const subtitle = termsFor(book.subtitle?.[language] || book.subtitle?.en, language, false);
  const description = termsFor(book.shortDescription?.[language] || book.shortDescription?.en, language, false);
  const category = termsFor(book.category, language, false);
  const keywords = (book.keywords?.[language] || book.keywords?.en || []).flatMap((keyword) => termsFor(keyword, language, false));
  return [[title, 6], [alternateTitles, 5], [aliases, 5], [keywords, 4], [subtitle, 2], [category, 2], [description, 1]];
}

function bm25Index(documents) {
  const frequencies = new Map();
  for (const document of documents) {
    for (const term of document.frequencies.keys()) frequencies.set(term, (frequencies.get(term) || 0) + 1);
  }
  return { documents, frequencies, averageLength: documents.reduce((sum, document) => sum + document.length, 0) / Math.max(1, documents.length) };
}

function buildWordIndex(books, language) {
  return bm25Index(books.map(book => {
    const frequencies = new Map();
    let length = 0, charLength = 0;
    for (const [terms, weight] of documentTerms(book, language)) {
      length += terms.length * weight;
      for (const term of terms) {
        frequencies.set(term, (frequencies.get(term) || 0) + weight);
        charLength += term.length * weight;
      }
    }
    const titleTerms = Object.values(book.title || {}).flatMap(title => termsFor(title, language, false));
    return { book, frequencies, length, charLength, titleTerms };
  }));
}

function buildCharacterIndex(wordDocuments, queryGrams) {
  const grams = new Set(queryGrams);
  const knownGrams = new Map();
  return bm25Index(wordDocuments.map(({ book, frequencies: words, charLength }) => {
    const frequencies = new Map();
    for (const [term, weight] of words) {
      let matching = knownGrams.get(term);
      if (!matching) {
        matching = gramsFor(term).filter(gram => grams.has(gram));
        knownGrams.set(term, matching);
      }
      for (const gram of matching) frequencies.set(gram, (frequencies.get(gram) || 0) + weight);
    }
    return { book, frequencies, length: charLength };
  }));
}

function bm25(index, queryTerms) {
  const k1 = 1.35;
  const b = .72;
  const queryFrequency = new Map();
  queryTerms.forEach((term) => queryFrequency.set(term, (queryFrequency.get(term) || 0) + 1));
  const total = index.documents.length;
  return index.documents.map((document) => {
    let score = 0;
    queryFrequency.forEach((queryCount, term) => {
      const termFrequency = document.frequencies.get(term) || 0;
      if (!termFrequency) return;
      const documentFrequency = index.frequencies.get(term) || 0;
      const inverseFrequency = Math.log(1 + (total - documentFrequency + .5) / (documentFrequency + .5));
      const saturation = termFrequency * (k1 + 1) / (termFrequency + k1 * (1 - b + b * document.length / index.averageLength));
      score += inverseFrequency * saturation * (1 + Math.log(queryCount));
    });
    return { book: document.book, score };
  });
}

function matchedKeywords(book, queryTerms, language) {
  const query = new Set(queryTerms);
  return (book.keywords?.[language] || book.keywords?.en || []).map((keyword) => {
    const terms = termsFor(keyword, language, false);
    const strength = terms.reduce((score, term) => score + (query.has(term) ? 2 : queryTerms.some((queryTerm) => term.length > 3 && queryTerm.length > 3 && (term.startsWith(queryTerm) || queryTerm.startsWith(term))) ? 1 : 0), 0);
    return { keyword, strength };
  }).filter((item) => item.strength > 0).sort((left, right) => right.strength - left.strength || left.keyword.localeCompare(right.keyword)).slice(0, 6).map((item) => item.keyword);
}

function oneEditApart(left, right) {
  if (left.length < 5 || right.length < 5 || Math.abs(left.length - right.length) > 1 || left === right) return false;
  let a = 0, b = 0, edits = 0;
  while (a < left.length && b < right.length) {
    if (left[a] === right[b]) { a += 1; b += 1; continue; }
    if (++edits > 1) return false;
    if (left.length >= right.length) a += 1;
    if (right.length >= left.length) b += 1;
  }
  return edits + Number(a < left.length || b < right.length) <= 1;
}

export function createBookRanker(books) {
  const byLanguage = new Map();
  return function rankBooks(query, language) {
    const queryTerms = termsFor(query, language);
    if (!queryTerms.length) return [];
    let words = byLanguage.get(language);
    if (!words) {
      words = buildWordIndex(books, language);
      byLanguage.set(language, words);
    }
    const queryGrams = ngrams(queryTerms);
    const wordScores = bm25(words, queryTerms);
    const characterScores = bm25(buildCharacterIndex(words.documents, queryGrams), queryGrams);
    return wordScores.map((result, index) => {
      const { titleTerms, frequencies } = words.documents[index];
      const titleExact = queryTerms.some(term => titleTerms.includes(term));
      const titleTypo = !titleExact && queryTerms.some(term => titleTerms.some(candidate => oneEditApart(term, candidate)));
      return { ...result, score: result.score + characterScores[index].score * .055 + (titleExact ? 8 : titleTypo ? 5 : 0),
        exactScore: result.score, terms: frequencies };
    })
      .filter(result => result.exactScore > 0 || queryTerms.some(term => [...result.terms.keys()].some(candidate => oneEditApart(term, candidate))))
      .sort((left, right) => right.score - left.score || String(left.book.title?.[language] || left.book.title?.en).localeCompare(String(right.book.title?.[language] || right.book.title?.en)))
      .slice(0, 10).map(({ book, score }) => ({ book, score, keywords: matchedKeywords(book, queryTerms, language) }));
  };
}
