import {contentPath, validateContentBook} from './content-book-schema.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {withExecutionLock} from './anchored-files.mjs';
import {guardRemoteBackups} from './remote-skill.mjs';
import {atomicFile, atomicJson, insideRun, publicationDestination, verifySourceAudit} from './workflow-checks.mjs';
import {artworkFields, artworkPath, artworkRequirement} from './publication-artwork.mjs';
import {localRenderingFiles} from './publication-files.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const safePath = value => typeof value === 'string' && value.split('/').every(part => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part));
const summaryMarker = /<meta\b(?=[^>]*\sname\s*=\s*["']summary-generator["'])(?=[^>]*\scontent\s*=\s*["']comprehensivesummary-skill["'])[^>]*>/i;

export function applyManuscriptPresentation(html, values) {
  const options = [
    values?.readerLayout === 'reflow' && 'reflow',
    values?.readerTypography === 'readable' && 'readable'
  ].filter(Boolean);
  if (!options.length) return html;
  const marker = '<meta name="scriptahub-reader-presentation" content="' + options.join(' ') + '">';
  const content = html.replace(/<meta\b[^>]*\bname\s*=\s*["']scriptahub-reader-presentation["'][^>]*>/gi,'');
  return /<\/head\s*>/i.test(content) ? content.replace(/<\/head\s*>/i, closing => marker + closing) : marker + content;
}

function withBookPackage({executionId, directory, collectionPath, editions}, operation) {
  if (!/^tasks\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(directory ?? '') || !safePath(collectionPath)
      || path.posix.basename(collectionPath) !== 'collection.json' || !Object.keys(editions ?? {}).length) throw Error('Provide the task, catalogue path and staged editions');
  return withExecutionLock(process.cwd(), executionId, async root => {
    await guardRemoteBackups(root, executionId);
    const read = async name => fs.readFile(await insideRun(name));
    const readJson = async name => JSON.parse(await read(name));
    const claim = (await readJson(directory + '/run-state/claimed.json')).task;
    if (claim?.executionId !== executionId || !['scriptahub.book-proposal','scriptahub.fork','scriptahub.manuscript'].includes(claim.type)) {
      throw Error('Reading routes require the matching new-book claim');
    }
    const pkg = directory + '/package';
    const destination = await publicationDestination(directory,executionId);
    if (collectionPath !== path.posix.join(destination.contentRoot,'collection.json')) {
      throw Error('The package differs from the selected publication destination');
    }
    const catalogue = pkg + '/' + collectionPath;
    const collection = await readJson(catalogue);
    const book = collection.books.find(book => book.id === claim.bookId);
    if (!book || collection.schemaVersion !== 2) throw Error('The schema 2 catalogue must contain the claimed book');
    const base = path.posix.dirname(catalogue);
    if (!safePath(book.path) || !/^books\/[a-z0-9]+(?:-[a-z0-9]+)*\/book\.json$/.test(book.path)) throw Error('Invalid book metadata path');
    const file = base + '/' + book.path;
    const document = await readJson(file);
    const metadata = document.metadata;
    if (!metadata || (metadata.id && metadata.id !== book.id) || (document.id && document.id !== book.id)) {
      throw Error('Book metadata belongs to another book');
    }
    metadata.id = book.id;
    const bookRoot = path.posix.dirname(file);
    const bookRelative = path.posix.relative(base, bookRoot);
    const saveBook = async () => {
      const saved = await atomicJson(file, document);
      book.sha256 = saved.sha256;
      await atomicJson(catalogue, collection);
    };
    return operation({claim, read, bookRoot, bookRelative, document, metadata, saveBook});
  });
}

function readingLanguage(language) {
  if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(language)) throw Error('Invalid edition language');
}

export async function stageBookReaders(input) {
  const {directory, editions} = input;
  return withBookPackage(input, async ({read, bookRoot, bookRelative, document, saveBook}) => {
    const prefix = directory + '/';
    const sources = new Map(), staged = {};
    async function addSource(name) {
      contentPath(name);
      const relative = name.slice(prefix.length);
      if (!name.startsWith(prefix) || !/^(?:sources|editorial|translations)\//.test(relative)) {
        throw Error('Reader resource leaves the current book sources: ' + name);
      }
      if (sources.has(name)) return sources.get(name);
      const bytes = await read(name);
      const file = {path:'reader/' + relative, bytes, sha256:sha256(bytes)};
      sources.set(name, file);
      if (/\.(?:html?|xhtml|css|svg)$/i.test(name)) {
        for (const dependency of localRenderingFiles(name, bytes.toString('utf8'), {strict:true})) {
          await addSource(dependency);
        }
      }
      return file;
    }
    for (const [language, reading] of Object.entries(editions)) {
      readingLanguage(language);
      staged[language] = {};
      for (const role of ['fullContent', 'comprehensiveSummary']) {
        const source = reading?.[role];
        if (!safePath(source?.path) || !/\.html?$/i.test(source.path) || !/^[a-f0-9]{64}$/.test(source.sha256 ?? '')) {
          throw Error('Provide the accepted ' + role + ' path and SHA-256 for ' + language);
        }
        const file = await addSource(source.path);
        if (file.sha256 !== source.sha256) throw Error('Accepted ' + role + ' changed for ' + language);
        staged[language][role] = file.path;
      }
    }

    const handoff = JSON.parse(await read(directory + '/run-state/handoff.json')).context;
    const original = handoff?.editorialSource;
    const originalAudit = handoff?.sourceAudits?.[original?.language];
    if (handoff?.sourceKind === 'generated' && originalAudit
        && editions[original.language]?.fullContent?.path === original.path) {
      // The generated audit also knows about CSS URLs that a markup scan cannot
      // discover, such as escaped URLs or string URLs in image-set().
      const evidence = await verifySourceAudit(directory, original, originalAudit, null);
      const sourceRoot = path.posix.dirname(original.path) + '/';
      for (const {file, sha256: expected} of evidence.inputs) {
        const name = path.relative(process.cwd(), file).split(path.sep).join('/');
        if (file === evidence.baseline || !name.startsWith(sourceRoot)) continue;
        if ((await addSource(name)).sha256 !== expected) throw Error('Audited reader resource changed: ' + name);
      }
    }

    document.resources ??= {};
    document.resourceChecksums ??= {};
    for (const file of sources.values()) {
      // Mirror the paths within the task. Relative links still work after
      // publication, and all editions referencing the file share one copy.
      const published = bookRelative + '/' + file.path;
      await atomicFile(bookRoot + '/' + file.path, file.bytes);
      document.resources[file.path] = published;
      document.resourceChecksums[published] = file.sha256;
    }
    await saveBook();
    return {status:'staged', editions:staged, fileCount:sources.size};
  });
}

export async function prepareReadingRoutes(input) {
  const {editions} = input;
  return withBookPackage(input, async ({claim, read, bookRoot, bookRelative, document, metadata, saveBook}) => {
    const artwork = artworkRequirement(claim);
    const languages = Object.keys(editions);
    const matchesLanguages = saved => Object.keys(saved ?? {}).every(language => languages.includes(language));
    if (!matchesLanguages(metadata.editions)) throw Error('Provide resources for each included edition');
    const chosen = {};
    for (const [language, input] of Object.entries(editions)) {
      readingLanguage(language);
      const {fullContent:full, comprehensiveSummary:short} = input;
      const landing = language + '/book.html';
      if (!safePath(full) || !safePath(short) || full === short || full === landing || short === landing) throw Error('Stage the reader and summary at distinct HTML paths for ' + language);
      const readerFile = bookRoot + '/' + full;
      let fullBytes = await read(readerFile);
      if (claim.type === 'scriptahub.manuscript') {
        const original = fullBytes.toString('utf8');
        const presented = applyManuscriptPresentation(original,claim.values);
        if (presented !== original) {
          fullBytes = Buffer.from(presented);
          await atomicFile(readerFile,fullBytes);
        }
      }
      const shortBytes = await read(bookRoot + '/' + short);
      if (!fullBytes.length || !summaryMarker.test(shortBytes.toString('utf8'))) throw Error('Stage the comprehensive summary and full reader for ' + language);
      const {shortDescription, aboutBook} = input;
      if (typeof shortDescription !== 'string' || !shortDescription.trim() || !Array.isArray(aboutBook) || !aboutBook.length
          || aboutBook.some(text => typeof text !== 'string' || !text.trim())) throw Error('Provide the accepted description and presentation for ' + language);
      const routes = {book:landing, fullContent:full, shortContent:short};
      const files = [[full, fullBytes], [short, shortBytes]];
      if (input.pdf !== undefined) {
        const filename = language + '/book.pdf';
        if (input.pdf !== filename) throw Error('Stage the download PDF at ' + filename);
        const pdf = await read(bookRoot + '/' + filename);
        if (pdf.subarray(0,5).toString() !== '%PDF-') throw Error('Invalid download PDF for ' + language);
        routes.pdf = filename;
        files.push([filename, pdf]);
      }
      const pictures = {};
      if (artwork.required || input.cover !== undefined || input.thumbnail !== undefined) {
        for (const [role, filename] of Object.entries({cover:input.cover, thumbnail:input.thumbnail ?? input.cover})) {
          if (!artworkPath(filename)) throw Error('Provide a staged ' + role + ' image for ' + language);
          const bytes = await read(bookRoot + '/' + filename);
          if (!bytes.length || (artwork.sourceHash && sha256(bytes) !== artwork.sourceHash)) {
            throw Error('Invalid ' + role + ' image for ' + language);
          }
          pictures[role] = filename;
          files.push([filename, bytes]);
        }
      }
      metadata.editions ??= {};
      metadata.editions[language] = {...metadata.editions[language], ...routes};
      (metadata.shortDescription ??= {})[language] = shortDescription;
      (metadata.aboutBook ??= {})[language] = aboutBook;
      for (const [role, filename] of Object.entries(pictures)) {
        (metadata[artworkFields[role]] ??= {})[language] = filename;
      }
      document.resources ??= {};
      document.resourceChecksums ??= {};
      for (const [filename, bytes] of files) {
        const resource = bookRelative + '/' + filename;
        document.resources[filename] = resource;
        document.resourceChecksums[resource] = sha256(bytes);
      }
      chosen[language] = {fullContent:bookRoot + '/' + full, shortContent:bookRoot + '/' + short};
    }
    document.schemaVersion = 2;
    document.id = claim.bookId;
    document.contentDirectory = bookRelative;
    const currentEdition = 'edition-1';
    const readers = Object.fromEntries(languages.map(language => {
      const {fullContent, shortContent} = metadata.editions[language];
      return [language,{fullContent,shortContent}];
    }));
    const pdf = Object.fromEntries(languages.filter(language => metadata.editions[language].pdf)
      .map(language => [language,metadata.editions[language].pdf]));
    const first = document.history?.editions?.find?.(edition => edition.id === currentEdition);
    const publishedAt = claim.createdAt?.slice(0,10) || first?.publishedAt;
    if (claim.publicationLicence === 'CC0-1.0') metadata.license = claim.publicationLicence;
    metadata.currentEdition = currentEdition;
    document.history = {
      schemaVersion:1,bookId:claim.bookId,currentEdition,editions:[{
        ...first,id:currentEdition,number:1,...(publishedAt && {publishedAt}),
        readers,pdf,covers:metadata.coverUrl ?? {},contributors:first?.contributors ?? [],
      }],
    };
    validateContentBook(document);
    await saveBook();
    return {status:'prepared', editions:chosen};
  });
}
