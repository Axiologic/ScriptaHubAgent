import { combineCollections } from './catalogue-keywords.mjs';
export { combineCollections } from './catalogue-keywords.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolveSources, safeRelative, sourceState } from './published-content.mjs';
import { normalizeContentBook } from './content-v2.mjs';
export { resolveSources, safeRelative, sourceState } from './published-content.mjs';

const codeDir = path.dirname(fileURLToPath(import.meta.url));
async function hashSiteFiles(root, relative, hash) {
  const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const name = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) await hashSiteFiles(root, name, hash);
    else if (entry.isFile()) {
      hash.update(name).update('\0');
      hash.update(await fs.readFile(path.join(root, name)));
    } else throw new Error(`Unsupported site source: ${name}`);
  }
}

export async function snapshotFingerprint(config) {
  const hash = crypto.createHash('sha256');
  const { syncIntervalSeconds, summaryReadingMinutes, publication, ...contentConfig } = config;
  hash.update('http-content-v5\0').update(JSON.stringify(contentConfig)).update('\0');
  await hashSiteFiles(path.join(codeDir, 'site'), '', hash);
  return hash.digest('hex');
}


export async function resolveCatalogueForSync(config, options = {}) {
  const failures = [];
  const resolved = await resolveSources(config, {
    ...options,
    onSkip(source, error) {
      failures.push(error);
      console.error(`ScriptaHub skipped repository ${source}: ${error.message}`);
    },
  });
  if (failures.length && !resolved.length) {
    throw new AggregateError(failures, 'No configured repository could be synchronized: ' + failures[0].message);
  }
  return {resolved, skipped:failures.length};
}

export async function buildSnapshot({ configPath = process.env.SCRIPTA_CONFIG || path.join(codeDir, 'sources.json'), dataDir = process.env.SCRIPTA_DATA_DIR || path.join(codeDir, 'data'), allowLocal = false, config: suppliedConfig, resolved: suppliedResolved, signal } = {}) {
  const config = suppliedConfig || JSON.parse(await fs.readFile(path.join(dataDir, 'sources.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return fs.readFile(configPath, 'utf8');
  }));
  const resolved = suppliedResolved || (await resolveCatalogueForSync(config, { allowLocal, signal })).resolved;
  const fingerprint = await snapshotFingerprint(config);
  const sources = sourceState(resolved);
  const snapshots = path.join(dataDir, 'snapshots');
  const generation = crypto.randomUUID();
  const staging = path.join(snapshots, generation);
  const site = path.join(staging, 'site');
  await fs.mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    await fs.cp(path.join(codeDir, 'site'), site, { recursive: true });
    const books = [];
    const remoteBooks = [];
    const seenBooks = new Set();
    for (const { documents } of resolved) {
      signal?.throwIfAborted();
      for (const { document, baseUrl, book = normalizeContentBook(document) } of documents) {
        if (seenBooks.has(book.id)) throw new Error(`Duplicate book ID: ${book.id}`);
        seenBooks.add(book.id);
        remoteBooks.push({ directory: book.directory, baseUrl, book, document });
        books.push(book);
      }
    }
    const collection = combineCollections(books);
    const weights = new Map(collection.keywords.en.map(keyword => [keyword.id, keyword.count]));
    for (const route of remoteBooks) route.keywordWeights = Object.fromEntries(route.book.keywordIds.map(id => [id, weights.get(id)]));
    await fs.writeFile(path.join(site, 'collection.json'), JSON.stringify(collection, null, 2) + '\n');
    await fs.writeFile(path.join(site, 'collection.js'), `globalThis.SCRIPTA_COLLECTION = ${JSON.stringify(collection)};\n`);
    await fs.writeFile(path.join(staging, 'remote-books.json'), JSON.stringify({ schemaVersion: 2, books: remoteBooks }) + '\n');
    const activeTemp = path.join(dataDir, 'active.tmp');
    const repositoryCatalogues = resolved.map(entry => [entry.configuredUrl, entry.source.url]);
    await fs.writeFile(activeTemp, JSON.stringify({ schemaVersion: 2, generation, fingerprint, sources, repositoryCatalogues }) + '\n');
    await fs.rename(activeTemp, path.join(dataDir, 'active.json'));
    return { generation, bookCount: books.length, site };
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function activeSite(dataDir = process.env.SCRIPTA_DATA_DIR || path.join(codeDir, 'data')) {
  const { schemaVersion, generation } = JSON.parse(await fs.readFile(path.join(dataDir, 'active.json'), 'utf8'));
  if (schemaVersion !== 2) throw new Error('The active catalogue needs a schema 2 snapshot');
  if (!/^[0-9a-f-]{36}$/.test(generation)) throw new Error('Invalid active generation');
  return path.join(dataDir, 'snapshots', generation, 'site');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildSnapshot().then(result => console.log(JSON.stringify(result)), error => { console.error(error); process.exitCode = 1; });
}
