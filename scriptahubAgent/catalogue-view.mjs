import { createHash, randomInt, randomUUID } from 'node:crypto';
import { LANGUAGES } from './content-book-schema.mjs';
import { createBookRanker } from './librarian-ranking.mjs';
import { shelves, label, local, normalise, shelfFor } from './site/assets/library-shelves.js';

const pageSize = 24;
const featureCount = 12;
const languages = Object.entries(LANGUAGES).map(([code, name]) => ({ code, name }));
const searchable = value => normalise(value).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

function translated(values, language) {
  const value = values?.[language] || values?.en || Object.values(values || {}).find(Boolean);
  return value == null ? {} : { [language]: value };
}

function bookLink(book, language) {
  const editions = book.editions || {};
  const link = editions[language]?.book || editions.en?.book || Object.values(editions).find(edition => edition.book)?.book;
  return link ? { [language]: { book: link } } : {};
}

function card(book, lang) {
  const { id, category, directory } = book;
  return { id, category, directory,
    title: translated(book.title, lang), subtitle: translated(book.subtitle, lang),
    shortDescription: translated(book.shortDescription, lang), publicationLabel: translated(book.publicationLabel, lang),
    coverUrl: translated(book.coverUrl, lang), thumbnailUrl: translated(book.thumbnailUrl, lang),
    keywords: { [lang]: (book.keywords?.[lang] || []).slice(0, 5) },
    editions: bookLink(book, lang),
  };
}

function bookSummary(book) {
  const { id, directory, title, subtitle, category, coverUrl, thumbnailUrl, shortDescription, editions, currentEdition, sourceId, sourceAliases, contentFormat } = book;
  return { id, directory, title, subtitle, category, coverUrl, thumbnailUrl, shortDescription, editions, currentEdition, sourceId, sourceAliases, contentFormat };
}

function listEntry(book, lang) {
  const { id, title, subtitle, category, coverUrl, thumbnailUrl, editions } = card(book, lang);
  return { id, title, subtitle, category, coverUrl, thumbnailUrl, editions };
}

function page(items, offset, project, cursorFor, size = pageSize) {
  const end = offset + size;
  return { total: items.length, next: end < items.length ? cursorFor(end) : null, books: items.slice(offset, end).map(project) };
}

export function createCatalogueRecommendations(books) {
  const rankBooks = createBookRanker(books);
  return function recommendations(query, language) {
    const lang = Object.hasOwn(LANGUAGES, language) ? language : 'en';
    return rankBooks(query, lang).map(({ book, score, keywords: matched }) =>
      ({ book: card(book, lang), score, keywords: matched }));
  };
}

export function createCatalogueView(books, keywords = {}) {
  const generation = randomUUID();
  const cursorFor = offset => `${generation}:${offset}`;
  const byId = new Map(books.map(book => [book.id, book]));
  const byDirectory = new Map(books.map(book => [book.directory, book]));
  const assigned = books.map(book => ({ book, shelf: shelfFor(book) }));
  const featured = [...books];
  for (let index = featured.length - 1; index > 0; index--) {
    const swap = randomInt(index + 1);
    [featured[index], featured[swap]] = [featured[swap], featured[index]];
  }

  function respond(req, res, url) {
    const kind = url.searchParams.get('view');
    const requestedLanguage = url.searchParams.get('lang');
    const lang = Object.hasOwn(LANGUAGES, requestedLanguage) ? requestedLanguage : 'en';
    const query = (url.searchParams.get('q') || '').trim();
    const keywordId = url.searchParams.get('keyword');
    const cursor = url.searchParams.get('cursor');
    const [requestedGeneration, position] = cursor?.split(':') || [];
    const offset = cursor ? Number(position) : 0;
    if (cursor && requestedGeneration !== generation) {
      res.writeHead(409, { 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: 'Catalogue changed. Reload the results.' }));
      return;
    }
    if (!Number.isSafeInteger(offset) || offset < 0) {
      res.writeHead(400, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    const terms = keywords[lang] || [];
    const project = book => card(book, lang);
    let result;

    if (kind === 'book') {
      const book = byId.get(url.searchParams.get('id')) || byDirectory.get(url.searchParams.get('directory'));
      if (book) result = { book, supportedLanguages: languages };
    } else if (kind === 'reader') {
      const match = byDirectory.get(url.searchParams.get('directory'));
      if (match) {
        const { id, directory, title, editions, currentEdition, contentFormat } = match;
        result = { book: { id, directory, title, editions, currentEdition, contentFormat }, supportedLanguages: languages };
      }
    } else if (kind === 'home') {
      result = { books: featured.slice(offset, offset + featureCount).map(project),
        next: offset + featureCount < featured.length ? cursorFor(offset + featureCount) : null,
        keywords: offset ? [] : terms.slice(0, 320) };
    } else if (kind === 'keyword') {
      const keyword = terms.find(term => term.id === keywordId);
      result = keyword ? { keyword, ...page(books.filter(book => book.keywordIds?.includes(keywordId)), offset, project, cursorFor) }
        : { keyword: null, total: 0, next: null, books: [] };
    } else if (kind === 'search') {
      const needle = searchable(query);
      const matches = needle ? books.filter(book => [...Object.values(book.title || {}), book.sourceId, ...(book.sourceAliases || []),
        book.subtitle?.[lang], book.shortDescription?.[lang], ...(book.keywords?.[lang] || [])].some(value => searchable(value).includes(needle))) : [];
      result = { keywords: query ? terms.filter(term => normalise(term.label).includes(normalise(query))).slice(0, 8) : [],
        ...page(matches, offset, project, cursorFor) };
    } else if (kind === 'listing') {
      const needle = normalise(query);
      const selectedShelf = url.searchParams.get('shelf');
      const groups = shelves.map(shelf => {
        const matches = assigned.filter(item => item.shelf === shelf[0]).map(item => item.book).filter(book => !needle ||
          normalise([local(book.title, lang), ...Object.values(book.title || {}), local(book.subtitle, lang),
            local(book.shortDescription, lang), ...(book.keywords?.[lang] || []), label(shelf, lang)].join(' ')).includes(needle));
        matches.sort((a, b) => local(a.title, lang).localeCompare(local(b.title, lang), lang));
        return { shelf: shelf[0], matches };
      }).filter(group => group.matches.length);
      result = { total: groups.reduce((count, group) => count + group.matches.length, 0),
        shelves: groups.filter(group => !selectedShelf || group.shelf === selectedShelf).map(({ shelf, matches }) =>
          ({ id: shelf, ...page(matches, offset, book => listEntry(book, lang), cursorFor, selectedShelf ? pageSize : 8) })) };
    } else if (kind === 'summaries') {
      const ids = new Set(url.searchParams.getAll('id'));
      result = { books: [...ids].map(id => byId.get(id)).filter(Boolean).map(bookSummary) };
    }

    if (!result) { res.writeHead(404, { 'cache-control': 'no-store' }); res.end(); return; }
    const body = JSON.stringify(result);
    const etag = '"' + createHash('sha256').update(body).digest('hex') + '"';
    const headers = { 'cache-control': 'no-cache', etag, 'content-type': 'application/json; charset=utf-8' };
    if (req.headers['if-none-match']?.split(/\s*,\s*/).includes(etag)) { res.writeHead(304, headers); res.end(); return; }
    res.writeHead(200, { ...headers, 'content-length': Buffer.byteLength(body) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  return { respond };
}
