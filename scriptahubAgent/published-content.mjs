import crypto from 'node:crypto';
import { normalizeContentBook } from './content-v2.mjs';

const catalogueCache = new Map();
const bookCache = new Map();

async function expandContentIndex(entry, { allowLocal, signal, fetchImpl }) {
  const index = entry.collection;
  if (index.schemaVersion !== 2) throw new Error('Content repositories must use catalogue schema 2: ' + entry.source.url);
  if (!Array.isArray(index.books) || index.bookCount !== index.books.length) throw new Error('Invalid content index');
  const ids = new Set();
  for (const reference of index.books) {
    if (!reference || !/^bk-[a-z0-9]+$/.test(reference.id || '') || ids.has(reference.id) || !/^[a-f0-9]{64}$/.test(reference.sha256 || '')) throw new Error('Invalid or duplicate content index entry');
    ids.add(reference.id);
    safeRelative(reference.path);
    if (!/^books\/[a-z0-9]+(?:-[a-z0-9]+)*\/book\.json$/.test(reference.path)) throw new Error('Content metadata path must be books/<name>/book.json');
  }
  const documents = new Array(index.books.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(6, index.books.length) }, async () => {
    while (cursor < index.books.length) {
      const position = cursor++, reference = index.books[position];
      const baseUrl = reference.baseUrl ? publicBase(reference.baseUrl, allowLocal) : entry.baseUrl;
      const url = publishedFileUrl(baseUrl, reference.path);
      const cacheKey = url.href + '\0' + reference.sha256;
      let cached = bookCache.get(cacheKey);
      if (!cached) {
        const timeout = AbortSignal.timeout(60000);
        const requestUrl = new URL(url);
        if (requestUrl.hostname === 'raw.githubusercontent.com') requestUrl.searchParams.set('version', reference.sha256);
        const response = await fetchImpl(requestUrl, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store', headers: { 'cache-control': 'no-cache' } });
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Book metadata request failed: ${reference.id} HTTP ${response.status}`); }
        const text = await responseText(response, 16 * 1024 * 1024);
        if (crypto.createHash('sha256').update(text).digest('hex') !== reference.sha256) throw new Error(`Book metadata checksum mismatch: ${reference.id}`);
        const document = JSON.parse(text);
        const book = normalizeContentBook(document);
        if (document.id !== reference.id) throw new Error('Book metadata identity mismatch');
        if (document.contentDirectory && document.contentDirectory !== reference.path.slice(0, -'/book.json'.length)) throw new Error('Book content directory differs from its metadata path');
        cached = { document, book };
        bookCache.set(cacheKey, cached);
        if (bookCache.size > 512) bookCache.delete(bookCache.keys().next().value);
      }
      documents[position] = { ...cached, baseUrl };
    }
  }));
  return { ...entry, documents };
}

export function safeRelative(value, prefix = '') {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || value.startsWith('/') || value.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error(`Unsafe catalogue path: ${String(value)}`);
  }
  if (prefix && !value.startsWith(`${prefix}/`)) throw new Error(`Path is outside ${prefix}: ${value}`);
  return value;
}

export function publishedFileUrl(baseUrl, relative) {
  safeRelative(relative);
  return new URL(relative.split('/').map(encodeURIComponent).join('/'), baseUrl);
}

export async function responseText(response, limit = 128 * 1024 * 1024) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body || []) {
    bytes += chunk.length;
    if (bytes > limit) throw new Error('Published metadata exceeds the size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function publicBase(value, allowLocal) {
  const url = new URL(value);
  if ((url.protocol !== 'https:' && !(allowLocal && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) {
    throw new Error('Content baseUrl must be a public HTTPS directory URL');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

export function parseSourceUrl(value, { allowLocal = false } = {}) {
  const hint = 'Use an HTTPS GitHub repository URL or a direct catalogue URL';
  let url;
  try { url = new URL(value); } catch { throw new Error(hint); }
  if ((url.protocol !== 'https:' && !(allowLocal && url.protocol === 'http:'))
    || url.username || url.password || url.search || url.hash) throw new Error(hint);
  if (url.hostname === 'github.com') {
    if (url.port || url.protocol !== 'https:') throw new Error(hint);
    const root = /^\/([\w-]+)\/([\w.-]+)\/?$/.exec(url.pathname);
    if (root) {
      const repository = root[2].replace(/\.git$/, '');
      if (!repository || repository === '.' || repository === '..') throw new Error(hint);
      return { url, repository: root[1] + '/' + repository };
    }
    const blob = /^\/([\w.-]+)\/([\w.-]+)\/blob\/(.+\/collection\.json)$/.exec(url.pathname);
    if (!blob) throw new Error(hint);
    url.hostname = 'raw.githubusercontent.com';
    url.pathname = `/${blob[1]}/${blob[2]}/${blob[3]}`;
  }
  if (!url.pathname.endsWith('/collection.json')) throw new Error(hint);
  return { url };
}

async function resolveSource(configured, { allowLocal, signal, fetchImpl }, seen) {
  if (typeof configured !== 'string' && !allowLocal) throw new Error('Sources must be HTTPS URL strings');
  const source = typeof configured === 'string' ? { url: configured } : { ...configured };
  const configuredUrl = source.url || new URL('collection.json', source.baseUrl).href;
  let { url, repository } = parseSourceUrl(configuredUrl, { allowLocal });
  if (repository) {
    const timeout = AbortSignal.timeout(60000);
    const response = await fetchImpl(new URL(`https://api.github.com/repos/${repository}`), {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Could not find the default branch for ${repository} (HTTP ${response.status})`);
    }
    const { default_branch: branch } = JSON.parse(await responseText(response));
    if (typeof branch !== 'string' || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(branch)
      || branch.includes('..') || branch.split('/').includes('.')) {
      throw new Error(`Invalid default branch for ${repository}`);
    }
    url = new URL(`https://raw.githubusercontent.com/${repository}/${branch}/collection.json`);
  }
  source.url = url.href;
  source.id = url.href;
  if (seen.has(url.href)) throw new Error('Duplicate source URL');
  const baseUrl = new URL('.', url).href;
  const cached = catalogueCache.get(url.href);
  const headers = { 'cache-control': 'no-cache', ...(cached ? { 'if-none-match': cached.etag } : {}) };
  const requestUrl = new URL(url);
  // Required for GitHub edge caches that ignore Cache-Control: no-cache.
  if (requestUrl.hostname === 'raw.githubusercontent.com') requestUrl.searchParams.set('check', String(Date.now()));
  const timeout = AbortSignal.timeout(60000);
  const response = await fetchImpl(requestUrl, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store', headers });
  let revision, collection;
  if (response.status === 304 && cached) {
    ({ revision, collection } = cached);
  } else {
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Catalogue request failed: ${url.href} HTTP ${response.status}`); }
    const text = await responseText(response);
    revision = crypto.createHash('sha256').update(text).digest('hex');
    collection = JSON.parse(text);
    catalogueCache.delete(url.href);
    if (response.headers.has('etag')) {
      catalogueCache.set(url.href, { etag: response.headers.get('etag'), revision, collection });
      if (catalogueCache.size > 8) catalogueCache.delete(catalogueCache.keys().next().value);
    }
  }
  return expandContentIndex({ source, baseUrl, revision, collection, configuredUrl }, { allowLocal, signal, fetchImpl });
}

export async function resolveSources(config, { allowLocal = false, signal, fetchImpl = fetch, onSkip } = {}) {
  if (config.schemaVersion !== 1 || !Array.isArray(config.repositories)) throw new Error('Invalid sources.json');
  const seen = new Set();
  const ids = new Set();
  const resolved = [];
  for (const configured of config.repositories) {
    signal?.throwIfAborted();
    try {
      const entry = await resolveSource(configured, { allowLocal, signal, fetchImpl }, seen);
      for (const { document } of entry.documents) {
        if (ids.has(document.id)) throw new Error(`Duplicate book ID: ${document.id}`);
      }
      seen.add(entry.source.url);
      for (const { document } of entry.documents) ids.add(document.id);
      resolved.push(entry);
    } catch (error) {
      signal?.throwIfAborted();
      if (!onSkip) throw error;
      onSkip(configured, error);
    }
  }
  return resolved;
}

export function sourceState(resolved) {
  return crypto.createHash('sha256').update(JSON.stringify(resolved.map(({ source, revision }) =>
    ({ url: source.url, revision })))).digest('hex');
}
