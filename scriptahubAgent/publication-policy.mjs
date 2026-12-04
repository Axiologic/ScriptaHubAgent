import {translationOutcome} from './translation-outcome.mjs';
import { isDeepStrictEqual } from 'node:util';
import { packagePath, publicationError as fail, sha256 } from './publication-transfer.mjs';
import { validateContentBook } from './content-v2.mjs';
import { validateCatalogueKeywords } from './catalogue-keywords.mjs';
import { gitObjectId } from './publication-git.mjs';

// The catalogue URL, not an executor-supplied remote, selects the Git destination.
export function publicationTarget(catalogue, branch) {
  const url = new URL(catalogue);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) fail('Unsupported publication catalogue');
  const match = url.hostname === 'github.com' ? /^\/([\w.-]+)\/([\w.-]+)\/blob\/(.+)$/.exec(url.pathname)
    : url.hostname === 'raw.githubusercontent.com' ? /^\/([\w.-]+)\/([\w.-]+)\/(.+)$/.exec(url.pathname) : null;
  if (!match || !match[3].startsWith(branch + '/')) fail('Publication requires a configured GitHub catalogue URL with the selected branch');
  const collection = packagePath(match[3].slice(branch.length + 1));
  if (!collection.endsWith('collection.json') || collection.split('/').at(-1) !== 'collection.json') fail('Invalid catalogue path');
  return { remote: `https://github.com/${match[1]}/${match[2]}.git`, branch, collection,
    root: collection.includes('/') ? collection.slice(0, collection.lastIndexOf('/') + 1) : '' };
}

function preserveEditionHistory(previous, candidate, bookId) {
  if (!previous || previous.metadata?.id !== bookId || candidate.metadata?.id !== bookId
    || previous.history?.bookId !== bookId || candidate.history?.bookId !== bookId
    || !Array.isArray(previous.history.editions) || !Array.isArray(candidate.history.editions)) fail('A verified existing edition history is required for edits',409);
  const byId = new Map();
  for (const edition of candidate.history.editions) {
    if (!edition || typeof edition.id !== 'string' || !edition.id || byId.has(edition.id)) fail('Invalid or duplicate edition history entry');
    byId.set(edition.id,edition);
  }
  for (const edition of previous.history.editions) {
    if (!isDeepStrictEqual(edition,byId.get(edition.id))) fail('Publication cannot remove or rewrite a previous edition',409);
  }
  if (previous.history.currentEdition && !candidate.history.currentEdition) fail('Publication cannot remove the current edition reference',409);
  if (candidate.metadata.currentEdition && candidate.metadata.currentEdition !== candidate.history.currentEdition) fail('Book metadata and history disagree on the current edition');
  if (candidate.history.currentEdition && !byId.has(candidate.history.currentEdition)) fail('Current edition is missing from its history');
  for (const [name,value] of Object.entries(previous.history)) {
    if (!['editions','currentEdition'].includes(name) && !isDeepStrictEqual(value,candidate.history[name])) fail('Publication cannot rewrite edition history metadata',409);
  }
  // Existing resource aliases can be referenced by historical editions. New
  // editions add aliases; they must not redirect or discard the old mappings.
  for (const [name,value] of Object.entries(previous.resources || {})) {
    if (candidate.resources?.[name] !== value) fail('Publication cannot remove or remap a previous edition resource',409);
  }
}
function preserveEditionFormats(previous, candidate) {
  for (const [language,formats] of Object.entries(previous || {})) {
    for (const key of Object.keys(formats)) {
      if (typeof candidate?.[language]?.[key] !== 'string' || !candidate[language][key]) fail('Publication cannot remove an existing edition language or format',409);
    }
  }
}
export function previousEditionPaths(collection, book, document, target, language) {
  const legacy = collection.schemaVersion === 1;
  const metadata = legacy ? book : document.metadata;
  const resolve = value => {
    const file = legacy ? value : document.resources?.[value];
    return file ? target.root + packagePath(file) : undefined;
  };
  const edition = metadata.editions?.[language];
  return {html:resolve(edition?.fullContent), pdf:resolve(edition?.pdf), cover:resolve(metadata.coverUrl?.[language])};
}

export function checkPublicationPackage(manifest, target, bytes, oldCollection, previousDocument, previousBlobs = new Map()) {
  const parse = name => {
    const value = bytes.get(name);
    if (!value) fail(`Missing package file: ${name}`);
    try { return JSON.parse(value.toString('utf8')); } catch { fail(`Invalid package JSON: ${name}`); }
  };
  const collection = parse(target.collection);
  if (![1,2].includes(collection.schemaVersion) || (oldCollection && collection.schemaVersion !== oldCollection.schemaVersion)
    || !Array.isArray(collection.books) || collection.bookCount !== collection.books.length) fail('Invalid catalogue schema or book count');
  const ids = collection.books.map(book => book.id);
  if (ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length || !ids.includes(manifest.bookId)) fail('Invalid catalogue identities');
  const editing = manifest.taskType === 'scriptahub.edit';
  const fork = manifest.taskType === 'scriptahub.fork';
  const generated = fork || manifest.taskType === 'scriptahub.book-proposal';
  if(generated && [...bytes.keys()].some(name=>/\.docx?$/i.test(name))) fail('Generated books cannot publish DOCX intermediates');
  const checkArtwork = (metadata, resolve) => {
    translationOutcome(manifest.validation?.translationOutcome,{languages:Object.keys(metadata.editions || {})});
    if (manifest.coverRequired) for (const language of Object.keys(metadata.editions || {})) {
      if (!metadata.coverUrl?.[language] || !metadata.thumbnailUrl?.[language]) fail('Each published language requires its cover and thumbnail');
    }
    for (const field of ['coverUrl', 'thumbnailUrl']) for (const value of Object.values(metadata[field] || {})) {
      const name = resolve(value);
      if (!name || !bytes.get(name)?.length) fail('Missing or unrelated book artwork');
      if (manifest.coverSourceHash && sha256(bytes.get(name)) !== manifest.coverSourceHash) fail('Use the uploaded cover image unchanged for the cover and thumbnail');
    }
  };
  const requireForkSource = source => {
    if (fork && (!manifest.source || !isDeepStrictEqual(source,manifest.source))) fail('The derived book must preserve the verified source edition and attribution');
  };
  const hasGeneratedEdition = (editions, resourcePath) => Object.values(editions || {}).some(edition => {
    if (!edition?.fullContent) return false;
    const pdf = edition.pdf ? bytes.get(resourcePath(edition.pdf)) : null;
    const html = bytes.get(resourcePath(edition.fullContent));
    return (!edition.pdf || pdf?.subarray(0,5).toString()==='%PDF-') && Boolean(html?.toString('utf8').trim());
  });
  const checkGeneratedPdfs = (editions, resolve) => {
    if (!generated) return;
    const downloads = new Set();
    for (const [language, edition] of Object.entries(editions || {})) {
      if (!edition.pdf) {
        if (manifest.validation?.requirePdf) fail('Missing download PDF for ' + language);
        continue;
      }
      const name = resolve(edition.pdf);
      if (!name?.endsWith('/' + language + '/book.pdf') || bytes.get(name)?.subarray(0,5).toString() !== '%PDF-') {
        fail('Invalid download PDF for ' + language);
      }
      downloads.add(name);
    }
    if ([...bytes.keys()].some(name => /\.pdf$/i.test(name) && !downloads.has(name))) {
      fail('Generated books can publish only their declared download PDFs');
    }
  };
  const checkEditedEdition = (metadata, history, resolve, resolveHistory) => {
    const current = history.editions.find(entry => entry.id === history.currentEdition);
    if (!current || previousDocument.history.editions.some(entry => entry.id === current.id)) fail('Publish a distinct new edition');
    const languages = Object.keys(metadata.editions || {});
    const exports = manifest.validation?.pdfExports || {};
    if (!languages.length || Object.keys(exports).length !== languages.length) fail('Edited editions require evidence for every language PDF');
    for (const language of languages) {
      const {pdf, fullContent} = metadata.editions[language];
      const pdfPath = resolve(pdf), htmlPath = resolve(fullContent);
      const pdfBytes = pdfPath && bytes.get(pdfPath), htmlBytes = htmlPath && bytes.get(htmlPath);
      const evidence = exports[language];
      if (!pdfBytes || pdfBytes.subarray(0,5).toString() !== '%PDF-' || !htmlBytes?.length
        || (evidence?.reused !== true && !pdfPath.endsWith('/' + current.id + '/' + language + '/book.pdf'))
        || evidence?.sha256 !== sha256(pdfBytes) || evidence?.sourceSha256 !== sha256(htmlBytes)
        || resolveHistory(current.pdf?.[language]) !== pdfPath
        || resolveHistory(current.readers?.[language]?.fullContent) !== htmlPath) {
        fail('The edition requires a new PDF exported from its current HTML for ' + language);
      }
      const cover = metadata.coverUrl?.[language];
      const coverPath = cover && resolve(cover);
      if (evidence.reused === true) {
        const previous = previousEditionPaths(oldCollection,previousBook,previousDocument,target,language);
        const sameBlob = (original, candidate) => original && candidate
          && previousBlobs.get(original) === gitObjectId('blob',candidate);
        if (manifest.editionCoverMode || pdfPath !== previous.pdf || !sameBlob(previous.html,htmlBytes) || !sameBlob(previous.pdf,pdfBytes)
          || !sameBlob(previous.cover,bytes.get(coverPath))) fail('PDF reuse requires the original PDF, reader and cover for ' + language);
      }
      if ((cover && resolveHistory(current.covers?.[language]) !== coverPath)
        || (manifest.coverSourceHash && evidence.coverSha256 !== manifest.coverSourceHash)
        || (manifest.editionCoverMode === 'generate' && (!coverPath?.includes('/' + current.id + '/')
          || !bytes.get(coverPath)?.length || evidence.coverSha256 !== sha256(bytes.get(coverPath))))) {
        fail('The edition history and PDF must match the approved cover for ' + language);
      }
    }
  };
  const previousBook = oldCollection?.books?.find(book => book.id === manifest.bookId);
  if (editing && !previousBook) fail('The edited book must already exist at this destination',409);
  if (oldCollection) {
    if (!Array.isArray(oldCollection.books) || (!editing && previousBook)) fail('The book already exists at this destination', 409);
    const other = collection.books.filter(book => book.id !== manifest.bookId);
    if (!isDeepStrictEqual(other, oldCollection.books.filter(book => !editing || book.id !== manifest.bookId))) fail('Publication cannot alter other books');
    for (const [key,value] of Object.entries(oldCollection)) {
      if (!['books','bookCount','keywords'].includes(key) && !isDeepStrictEqual(collection[key], value)) fail('Publication cannot alter catalogue configuration');
    }
    if (Object.keys(collection).some(key => !Object.hasOwn(oldCollection,key) && !['books','bookCount','keywords'].includes(key))) fail('Unexpected catalogue field');
  } else if (collection.schemaVersion !== 2 || collection.books.length !== 1) fail('A new catalogue must use schema 2 and contain only the claimed book');
  try { validateCatalogueKeywords(collection); }
  catch (error) { fail(error.message, 400); }

  const book = collection.books.find(book => book.id === manifest.bookId);
  if (editing && (book.directory !== previousBook.directory || book.path !== previousBook.path)) fail('An edit cannot relocate the book');
  let allowed;
  if (collection.schemaVersion === 1) {
    const directory = packagePath(book.directory);
    if (!directory.startsWith('books/') || !directory.endsWith('/' + manifest.bookId)) fail('Book directory does not match the claimed task');
    const full = target.root + directory + '/';
    const metadata=parse(full+'manifest.json'),history=parse(full+'editions.json');
    requireForkSource(metadata.provenance?.fork);
    if (metadata.id !== manifest.bookId) fail('Book manifest identity mismatch');
    if (editing) {
      preserveEditionHistory(previousDocument,{metadata,history},manifest.bookId);
      preserveEditionFormats(previousBook.editions,book.editions);
      preserveEditionFormats(previousDocument.metadata.editions,metadata.editions);
    }
    for (const edition of Object.values(book.editions || {})) for (const value of Object.values(edition)) {
      if (typeof value !== 'string') fail('Invalid edition resource');
      const name = target.root + packagePath(value);
      if (!name.startsWith(full) || !bytes.has(name)) fail('Missing or unrelated edition resource');
    }
    checkArtwork(book, value => {
      const name = target.root + packagePath(value);
      if (!name.startsWith(full)) fail('Missing or unrelated book artwork');
      return name;
    });
    if (editing) {
      const resolve = value => value && target.root + packagePath(value);
      const relative = value => value && full + packagePath(value);
      checkEditedEdition(book, history, resolve, relative);
      for (const [language, edition] of Object.entries(book.editions)) {
        if (relative(metadata.editions?.[language]?.pdf) !== resolve(edition.pdf)
          || relative(metadata.editions?.[language]?.fullContent) !== resolve(edition.fullContent)
          || relative(metadata.coverUrl?.[language]) !== resolve(book.coverUrl?.[language])
          || relative(metadata.thumbnailUrl?.[language]) !== resolve(book.thumbnailUrl?.[language])) fail('Book manifest and catalogue resources disagree for ' + language);
      }
    }
    checkGeneratedPdfs(book.editions, value => target.root + packagePath(value));
    if (generated && !hasGeneratedEdition(book.editions, value => target.root + packagePath(value))) {
      fail('A generated book requires full HTML; any declared PDF must be a valid PDF');
    }
    allowed = name => name.startsWith(full);
  } else {
    const metadataPath = target.root + packagePath(book.path);
    const metadata = parse(metadataPath);
    let document;
    try { document = validateContentBook(metadata); }
    catch (error) { fail(error.message); }
    requireForkSource(document.provenance?.fork);
    if (editing) {
      preserveEditionHistory(previousDocument,document,manifest.bookId);
      preserveEditionFormats(previousDocument.metadata.editions,document.metadata.editions);
    }
    if (editing && !Object.values(document.resources).every(value => Object.values(previousDocument.resources || {}).includes(value) || (target.root + packagePath(value)).startsWith(metadataPath.slice(0,metadataPath.lastIndexOf('/')+1)))) fail('Edited resources must stay inside the book directory');
    if (document.id !== manifest.bookId || sha256(bytes.get(metadataPath)) !== book.sha256) fail('Book metadata integrity mismatch');
    if (document.contentDirectory && target.root + document.contentDirectory + '/book.json' !== metadataPath) fail('Book metadata path mismatch');
    checkArtwork(document.metadata, value => document.resources[value] && target.root + packagePath(document.resources[value]));
    if (editing) {
      const resolve = value => document.resources[value] && target.root + packagePath(document.resources[value]);
      checkEditedEdition(document.metadata, document.history, resolve, resolve);
    }
    checkGeneratedPdfs(document.metadata.editions, value => document.resources[value] && target.root + packagePath(document.resources[value]));
    const resources = new Set(Object.values(document.resources).map(value => target.root + packagePath(value)));
    for (const name of resources) if (!bytes.has(name)) fail(`Missing book resource: ${name}`);
    if (generated && !hasGeneratedEdition(document.metadata.editions, value => target.root + packagePath(document.resources[value]))) {
      fail('A generated book requires full HTML; any declared PDF must be a valid PDF');
    }
    allowed = name => name === metadataPath || resources.has(name);
  }
  for (const name of bytes.keys()) if (name !== target.collection && !allowed(name)) fail(`File is outside the claimed book: ${name}`, 403);
  if (generated && !fork && manifest.sourceHashes.length) fail('A book proposal cannot replace an uploaded source manuscript');
  if (fork && manifest.sourceHashes.some(hash => [...bytes.values()].some(value => sha256(value) === hash))) fail('Publish the derived edition without copying the source HTML as a separate resource');
  if (!editing && !generated && !manifest.sourceHashes.some(hash => [...bytes.values()].some(value => sha256(value) === hash))) fail('The package does not contain the verified source manuscript');
  return collection;
}

export function verifyCatalogueBranch(catalogue, branch, refs) {
  const candidates = refs.split('\n').map(line => line.split('\t')[1]).filter(ref => ref?.startsWith('refs/heads/'))
    .map(ref => ref.slice('refs/heads/'.length)).filter(candidate => {
      try { publicationTarget(catalogue,candidate); return true; } catch { return false; }
    }).sort((a,b) => b.length - a.length);
  if (candidates.length && candidates[0] !== branch) fail('The selected branch does not match the configured catalogue reference',403);
}
