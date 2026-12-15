import {translationOutcome} from './translation-outcome.mjs';
import { isDeepStrictEqual } from 'node:util';
import { packagePath, publicationError as fail, sha256 } from './publication-transfer.mjs';
import { validateContentBook } from './content-v2.mjs';
import { gitObjectId } from './publication-git.mjs';
import {missingEditionFormat, readingEditionEntries} from './content-book-schema.mjs';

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
export function previousEditionPaths(document, target, language) {
  const {metadata, resources} = document;
  const resolve = value => resources[value] ? target.root + packagePath(resources[value]) : undefined;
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
  if (collection.schemaVersion !== 2 || (oldCollection && oldCollection.schemaVersion !== 2)
    || !Array.isArray(collection.books) || collection.bookCount !== collection.books.length) fail('Publication requires catalogue schema 2 with a valid book count');
  const ids = collection.books.map(book => book.id);
  if (ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length || !ids.includes(manifest.bookId)) fail('Invalid catalogue identities');
  const animation = manifest.taskType === 'scriptahub.animation';
  const editing = animation || manifest.taskType === 'scriptahub.edit';
  const fork = manifest.taskType === 'scriptahub.fork';
  const generated = fork || manifest.taskType === 'scriptahub.book-proposal';
  if(generated && [...bytes.keys()].some(name=>/\.docx?$/i.test(name))) fail('Generated books cannot publish DOCX intermediates');
  const checkArtwork = (metadata, resolve) => {
    translationOutcome(manifest.validation?.translationOutcome,{languages:Object.keys(metadata.editions || {})});
    const coverLanguages = new Set((editing ? readingEditionEntries(metadata.editions)
      : Object.entries(metadata.editions || {})).map(([language]) => language));
    if (manifest.coverRequired) for (const language of coverLanguages) {
      if (!metadata.coverUrl?.[language] || !metadata.thumbnailUrl?.[language]) fail('Each published language requires its cover and thumbnail');
    }
    for (const field of ['coverUrl', 'thumbnailUrl']) for (const [language,value] of Object.entries(metadata[field] || {})) {
      const name = resolve(value);
      if (!name || !bytes.get(name)?.length) fail('Missing or unrelated book artwork');
      if (manifest.coverSourceHash && (!editing || coverLanguages.has(language))
        && sha256(bytes.get(name)) !== manifest.coverSourceHash) fail('Use the uploaded cover image unchanged for the cover and thumbnail');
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
        if (fork || manifest.validation?.requirePdf) fail('Missing download PDF for ' + language);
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
    const languages = readingEditionEntries(metadata.editions).map(([language])=>language);
    const exports = manifest.validation?.pdfExports || {};
    if (!languages.length || Object.keys(exports).length !== languages.length
      || languages.some(language => !Object.hasOwn(exports,language))) fail('Edited editions require evidence for every language PDF');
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
        const previous = previousEditionPaths(previousDocument,target,language);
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
      if (!['books','bookCount'].includes(key) && !isDeepStrictEqual(collection[key], value)) fail('Publication cannot alter catalogue configuration');
    }
    if (Object.keys(collection).some(key => !Object.hasOwn(oldCollection,key) && !['books','bookCount'].includes(key))) fail('Unexpected catalogue field');
  } else if (collection.books.length !== 1) fail('A new catalogue must use schema 2 and contain only the claimed book');
  const book = collection.books.find(book => book.id === manifest.bookId);
  if (!/^books\/[a-z0-9]+(?:-[a-z0-9]+)*\/book\.json$/.test(book.path || '')) fail('Invalid book metadata path');
  if (editing && book.path !== previousBook.path) fail('An edit cannot relocate the book');
  const metadataPath = target.root + packagePath(book.path);
  const metadata = parse(metadataPath);
  let document;
  try { document = validateContentBook(metadata); }
  catch (error) { fail(error.message); }
  if (animation) {
    const {language,shf} = document.metadata.animation || {};
    const languages = readingEditionEntries(previousDocument.metadata.editions).map(([code])=>code);
    const expectedLanguage = languages.includes(manifest.requestedLanguage) ? manifest.requestedLanguage : languages[0];
    if (language !== expectedLanguage || language !== manifest.validation?.animationLanguage)
      fail('Animation language differs from the validated film or source reader');
    const digest = manifest.validation?.animationSha256;
    const alias = 'Animation/' + digest + '.shf';
    const resource = previousDocument.contentDirectory + '/' + alias;
    const film = bytes.get(target.root + resource);
    const expected = structuredClone(previousDocument);
    expected.metadata.animation = {language,edition:expected.metadata.currentEdition || expected.history.currentEdition,
      page:'Animation/index.html',shf:alias};
    if (!expected.metadata.animation.edition) delete expected.metadata.animation.edition;
    expected.resources[alias] = resource;
    expected.resourceChecksums ??= {};
    expected.resourceChecksums[resource] = digest;
    const expectedCollection = structuredClone(oldCollection);
    expectedCollection.books.find(item=>item.id===book.id).sha256 = sha256(bytes.get(metadataPath));
    if (bytes.size !== 3 || !film || film[0] !== 0x50 || film[1] !== 0x4b || sha256(film)!==digest || shf!==alias
        || !document.metadata.editions[language]?.fullContent || document.id!==book.id
        || !isDeepStrictEqual(expected,document) || !isDeepStrictEqual(expectedCollection,collection))
      fail('Animation publication may only attach the validated film to the existing book');
    return collection;
  }
  requireForkSource(document.provenance?.fork);
  if (!editing && manifest.publicationLicence && document.metadata.license !== manifest.publicationLicence) {
    fail('The book must record the licence in its accepted contribution agreement');
  }
  if (editing) {
    preserveEditionHistory(previousDocument,document,manifest.bookId);
    const originalFilm = previousDocument.metadata.animation;
    if (!isDeepStrictEqual(originalFilm,document.metadata.animation)
        || (originalFilm && !document.resources[originalFilm.shf])) {
      fail('Edition publication must preserve the published animation',409);
    }
    if (previousDocument.metadata.license === 'CC0-1.0' && document.metadata.license !== 'CC0-1.0') {
      fail('Publication cannot remove the book’s CC0 1.0 declaration',409);
    }
    if (missingEditionFormat(previousDocument.metadata.editions,document.metadata.editions)) {
      fail('Publication cannot remove an existing edition language or format',409);
    }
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
  for (const name of bytes.keys()) if (name !== target.collection && name !== metadataPath && !resources.has(name)) fail(`File is outside the claimed book: ${name}`, 403);
  if (generated && !fork && manifest.sourceHashes.length) fail('A book proposal cannot replace an uploaded source manuscript');
  if (fork && manifest.sourceHashes.some(hash => [...bytes.values()].some(value => sha256(value) === hash))) fail('Publish the derived edition without copying the source HTML as a separate resource');
  if (!editing && !generated) {
    const verified = manifest.verifiedPdfHashes ?? manifest.sourceHashes;
    const matches = Object.values(document.metadata.editions || {}).some(edition => {
      const resource = document.resources[edition.pdf];
      const pdf = resource && /\.pdf$/i.test(resource) && bytes.get(target.root + packagePath(resource));
      return pdf && pdf.subarray(0, 5).toString() === '%PDF-' && verified.includes(sha256(pdf));
    });
    if (!matches) fail('The package does not contain the verified source manuscript PDF as a download');
  }
  return collection;
}

export function verifyCatalogueBranch(catalogue, branch, refs) {
  const candidates = refs.split('\n').map(line => line.split('\t')[1]).filter(ref => ref?.startsWith('refs/heads/'))
    .map(ref => ref.slice('refs/heads/'.length)).filter(candidate => {
      try { publicationTarget(catalogue,candidate); return true; } catch { return false; }
    }).sort((a,b) => b.length - a.length);
  if (candidates.length && candidates[0] !== branch) fail('The selected branch does not match the configured catalogue reference',403);
}
