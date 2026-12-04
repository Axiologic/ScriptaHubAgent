import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicFile, atomicJson, catalogueLocation, insideRun, publicationDestination } from './workflow-checks.mjs';
import { contentPath, validateContentBook } from './content-book-schema.mjs';
import { artworkFields, artworkPath } from './publication-artwork.mjs';
import { guardRemoteBackups, nativeCommandHash, runRemoteSkill } from './remote-skill.mjs';
import { withExecutionLock } from './anchored-files.mjs';
import { editionPdfInputs } from './publication-files.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const read = async file => fs.readFile(await insideRun(file));
const readOptional = file => read(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });

async function updateEditionDownloads(taskDirectory, task, exports, previousEdition) {
  const destination = await publicationDestination(taskDirectory,task.executionId);
  const contentRoot = path.posix.join(taskDirectory,'package',destination.contentRoot ? contentPath(destination.contentRoot) : '');
  const cataloguePath = contentRoot+'/collection.json';
  const catalogue = JSON.parse(await read(cataloguePath));
  const book = catalogue.books?.find(item => item.id === task.bookId);
  if (catalogue.schemaVersion !== destination.schemaVersion || !book) throw Error('Missing staged edition catalogue');
  const modern = catalogue.schemaVersion === 2;
  const bookDirectory = contentPath(modern ? path.posix.dirname(contentPath(book.path)) : book.directory);
  const metadataPath = contentRoot+'/'+(modern ? book.path : bookDirectory+'/manifest.json');
  const historyPath = contentRoot+'/'+bookDirectory+'/editions.json';
  const metadataFile = JSON.parse(await read(metadataPath));
  const {metadata,history,resources} = modern ? validateContentBook(metadataFile)
    : {metadata:metadataFile,history:JSON.parse(await read(historyPath))};
  if (metadata.id !== task.bookId || history.bookId !== task.bookId) throw Error('Staged metadata belongs to another book');
  const current = history.editions.find(edition => edition.id === history.currentEdition);
  if (!current || exports.length !== Object.keys(metadata.editions).length) throw Error('PDF plan must cover every language in the staged edition');
  current.pdf ??= {};
  const artworkCopies = new Map();
  for (const {language,path:pdfPath,receipt,plannedPath} of exports) {
    const relative = contentPath(path.posix.relative(contentRoot,pdfPath));
    const planned = contentPath(path.posix.relative(contentRoot,plannedPath));
    if (!planned.endsWith('/'+current.id+'/'+language+'/book.pdf') || !metadata.editions[language]) {
      throw Error('Invalid download path for the staged edition in ' + language);
    }
    const proof = JSON.parse(await read(receipt));
    const pdf = await read(pdfPath);
    const sha256 = digest(pdf);
    if (!['exported','reused'].includes(proof.status) || proof.sha256 !== sha256 || proof.size !== pdf.length) {
      throw Error('The PDF differs from the verified receipt for ' + language);
    }
    if (modern) {
      const currentAlias = metadata.editions[language].pdf;
      const alias = proof.status === 'reused' ? contentPath(proof.reference)
        : resources[currentAlias] === planned ? currentAlias : contentPath(path.posix.relative(bookDirectory,relative));
      if (resources[alias] !== undefined && resources[alias] !== relative) throw Error('PDF alias points to another resource for ' + language);
      if (proof.status === 'reused' && resources[alias] !== relative) throw Error('Missing the published PDF alias for ' + language);
      resources[alias] = relative;
      metadata.editions[language].pdf = current.pdf[language] = alias;
      metadataFile.resourceChecksums ??= {};
      if (relative !== planned) {
        for (const [name,value] of Object.entries(resources)) if (value === planned) delete resources[name];
        delete metadataFile.resourceChecksums[planned];
      }
      metadataFile.resourceChecksums[relative] = sha256;
    } else {
      if (!book.editions?.[language]) throw Error('Missing catalogue edition for ' + language);
      book.editions[language].pdf = relative;
      metadata.editions[language].pdf = current.pdf[language] = contentPath(path.posix.relative(bookDirectory,relative));
    }
    if (!task.editionCover) {
      for (const [role,field] of Object.entries(artworkFields)) {
        const reference = modern ? metadata[field]?.[language] : book[field]?.[language];
        if (!reference) continue;
        const staged = modern ? resources[reference] : reference;
        if (!staged) throw Error('Missing staged ' + role + ' resource for ' + language);
        if (!staged.includes('/'+current.id+'/')) continue;
        const original = await (await previousEdition()).artworkFor(language,role,reference,staged);
        if (!original) continue;
        const originalPath = contentRoot+'/'+original.relative;
        const existing = await read(originalPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (existing && !existing.equals(original.bytes)) throw Error('The staged file differs from the original ' + role + ' for ' + language);
        if (!existing) await atomicFile(originalPath,original.bytes);
        const bookReference = modern ? original.reference : contentPath(path.posix.relative(bookDirectory,original.relative));
        if (modern) {
          if (resources[bookReference] !== original.relative) throw Error('Missing the published ' + role + ' alias for ' + language);
          metadataFile.resourceChecksums[original.relative] = digest(original.bytes);
          if (staged !== original.relative && !artworkCopies.has(staged)) artworkCopies.set(staged, original.relative);
        } else book[field][language] = original.relative;
        (metadata[field] ??= {})[language] = bookReference;
        if (role === 'cover') (current.covers ??= {})[language] = bookReference;
      }
    }
  }
  if (artworkCopies.size) {
    const previous = await previousEdition();
    for (const [alias, filename] of Object.entries(resources)) {
      const original = artworkCopies.get(filename);
      if (!original) continue;
      if (previous.hasPublishedAlias(alias)) throw Error('Cannot replace a published artwork mapping: ' + alias);
      resources[alias] = original;
    }
    for (const filename of artworkCopies.keys()) delete metadataFile.resourceChecksums[filename];
  }
  const saved = await atomicJson(metadataPath,metadataFile);
  if (modern) book.sha256 = saved.sha256;
  else await atomicJson(historyPath,history);
  await atomicJson(cataloguePath,catalogue);
}

async function openPreviousEdition(task, taskDirectory, fetchImpl) {
  const {context} = JSON.parse(await read(taskDirectory+'/run-state/handoff.json'));
  const {catalogue,baseCommit,branch,schemaVersion} = context.destination ?? {};
  if (context.executionId !== task.executionId || context.bookId !== task.bookId || !/^[a-f0-9]{40}$/.test(baseCommit || '')) throw Error('Missing pinned edition baseline');
  const {owner,repository,refPath} = catalogueLocation(catalogue);
  if (!refPath.startsWith(branch+'/')) throw Error('Pinned catalogue does not match the edition branch');
  const collectionPath = contentPath(refPath.slice(branch.length+1));
  const prefix = path.posix.dirname(collectionPath);
  const load = async (file, optional = false) => {
    const resource = contentPath(path.posix.join(prefix,contentPath(file))).split('/').map(encodeURIComponent).join('/');
    const response = await fetchImpl(`https://raw.githubusercontent.com/${owner}/${repository}/${baseCommit}/${resource}`,
      {redirect:'error',signal:AbortSignal.timeout(30000)});
    if (optional && response.status === 404) return null;
    if (!response.ok) throw Error('Cannot read the pinned edition resource (HTTP ' + response.status + '): ' + file);
    if (Number(response.headers.get('content-length')) > 50000000) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length <= 50000000 ? bytes : null;
  };
  const collection = JSON.parse(await load(path.posix.basename(collectionPath)));
  const book = collection.books.find(item => item.id === task.bookId);
  if (!book || collection.schemaVersion !== schemaVersion) throw Error('The previous edition is missing from its pinned catalogue');
  const document = schemaVersion === 2 ? await load(book.path) : null;
  if (schemaVersion === 2 && (!document || digest(document) !== book.sha256)) throw Error('Pinned book metadata checksum mismatch');
  const {metadata,resources} = document ? JSON.parse(document) : {metadata:book};
  const resolve = value => resources ? resources[value] : value;
  const packageRoot = path.posix.join(taskDirectory,'package',prefix);
  const pdfFor = async (language,inputsSha256) => {
    const original = metadata.editions?.[language];
    const files = [original?.fullContent,metadata.coverUrl?.[language],original?.pdf].map(resolve);
    if (files.some(file => !file)) return null;
    const originalInputs = await editionPdfInputs(files[0],files[1],name => load(name,true));
    if (originalInputs.sha256 !== inputsSha256) return null;
    const pdf = await load(files[2],true);
    return pdf?.subarray(0,5).toString() === '%PDF-'
      ? {bytes:pdf,reference:original.pdf,path:packageRoot+'/'+contentPath(files[2])} : null;
  };
  const artworkFor = async (language,role,stagedReference,stagedPath) => {
    const reference = metadata[artworkFields[role]]?.[language] || (role === 'thumbnail' && metadata.coverUrl?.[language]);
    const relative = resolve(reference);
    if (!artworkPath(reference) || !artworkPath(relative) || (reference === stagedReference && relative === stagedPath)) return null;
    const bytes = await load(relative,true);
    return bytes?.length && bytes.equals(await read(packageRoot+'/'+contentPath(stagedPath))) ? {reference,relative,bytes} : null;
  };
  return {pdfFor,artworkFor,hasPublishedAlias: alias => Object.hasOwn(resources ?? {}, alias)};
}

export async function exportEditionPdfs({executionId,taskDirectory},call,{run = runRemoteSkill, fetchImpl = fetch} = {}) {
  if (!/^tasks\/[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(taskDirectory || '')) throw Error('Provide the edition task directory');
  const {task} = JSON.parse(await read(taskDirectory+'/run-state/claimed.json'));
  if (task?.type !== 'scriptahub.edit' || task.executionId !== executionId) throw Error('Edition export belongs to another execution');
  const {editions} = JSON.parse(await read(taskDirectory+'/run-state/edit.json'));
  if (!Array.isArray(editions) || !editions.length || new Set(editions.map(item => item.language)).size !== editions.length) {
    throw Error('Provide one PDF export plan per language');
  }
  const packageRoot = taskDirectory + '/package/';
  const withinPackage = value => typeof value === 'string' && value.startsWith(packageRoot)
    && path.posix.normalize(value) === value && !value.includes('\\');
  const outputs = [];
  const root = await fs.realpath(process.cwd());
  let previous;
  const previousEdition = () => previous ??= openPreviousEdition(task,taskDirectory,fetchImpl);
  for (const {language,baselineHtml,baselineSha256,candidateHtml,coverPath,pdfPath,pdfCover,pdfExport} of editions) {
    if (!/^[a-z]{2}(?:-[a-zA-Z0-9]+)*$/.test(language) || !withinPackage(candidateHtml)
        || !withinPackage(pdfPath) || !new RegExp('/editions/[^/]+/'+language+'/book\\.pdf$').test(pdfPath)
        || !withinPackage(coverPath) || (pdfCover && pdfCover !== coverPath)
        || typeof baselineHtml !== 'string' || !baselineHtml.startsWith(taskDirectory+'/')
        || path.posix.normalize(baselineHtml) !== baselineHtml
        || pdfExport !== taskDirectory+'/run-state/pdf-'+language+'.json') {
      throw Error('Invalid edition PDF paths for ' + language);
    }
    const sourceSha256 = digest(await read(candidateHtml));
    if (digest(await read(baselineHtml)) !== baselineSha256) throw Error('Pinned reader changed for ' + language);
    const exportCover = task.editionCover ? coverPath : pdfCover;
    const coverSha256 = exportCover ? digest(await read(exportCover)) : undefined;
    const canReuse = !task.editionCover && sourceSha256 === baselineSha256;
    const stagedCoverSha256 = canReuse ? digest(await read(coverPath)) : undefined;
    const renderingInputs = () => editionPdfInputs(candidateHtml,coverPath,readOptional,packageRoot);
    const inputs = await renderingInputs();
    const inputsSha256 = inputs.sha256;
    const evidence = async (freshExport = false) => {
      try {
        const receipt = JSON.parse(await read(pdfExport));
        const file = receipt.status === 'reused' ? receipt.path : pdfPath;
        if (!withinPackage(file) || (receipt.status === 'reused' && (file === pdfPath || typeof receipt.reference !== 'string'))) return null;
        const pdf = await read(file);
        if (receipt.sourceSha256 === sourceSha256 && receipt.size === pdf.length && receipt.sha256 === digest(pdf)) {
          if (receipt.status === 'reused' && canReuse && receipt.inputsSha256 === inputsSha256
              && receipt.coverSha256 === stagedCoverSha256) return receipt;
          if (receipt.status === 'exported' && receipt.coverSha256 === coverSha256
              && (freshExport || receipt.inputsSha256 === inputsSha256)
              && Number.isSafeInteger(receipt.pageCount) && receipt.pageCount > 0) return receipt;
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      return null;
    };
    const command = {executionId,taskDirectory,skill:'book-pdf',args:[
      'export',candidateHtml,'--language',language,'--output',pdfPath,'--receipt',pdfExport,
      ...(exportCover ? ['--cover',exportCover] : []),
    ]};
    const readPending = () => read(taskDirectory+'/run-state/remote-processing/pending.json')
      .then(bytes => JSON.parse(bytes)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    const pending = await readPending();
    let receipt = await evidence();
    if (!receipt && !pending && canReuse && inputs.reader.complete && inputs.cover.complete) {
      receipt = await withExecutionLock(root,executionId,async base => {
        await guardRemoteBackups(base,executionId);
        const saved = await evidence();
        if (saved) return saved;
        const pinned = await (await previousEdition()).pdfFor(language,inputsSha256);
        if (!pinned || pinned.path === pdfPath) return null;
        const staged = await read(pinned.path).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (staged && !staged.equals(pinned.bytes)) throw Error('The staged file differs from the original PDF for ' + language);
        if (!staged) await atomicFile(pinned.path,pinned.bytes);
        await atomicJson(pdfExport,{status:'reused',path:pinned.path,reference:pinned.reference,sourceSha256,
          coverSha256:stagedCoverSha256,inputsSha256,sha256:digest(pinned.bytes),size:pinned.bytes.length});
        return evidence();
      });
    }
    const needsExport = !receipt || pending?.commandHash === nativeCommandHash(root,command);
    if (needsExport) {
      const code = await run(command,call,{stdout:null});
      if (code !== 0) throw Error('PDF export failed for ' + language + ' (exit ' + code + ')');
      receipt = await evidence(true);
      if (!receipt) throw Error('PDF export evidence is missing or stale for ' + language);
    }
    if (digest(await read(candidateHtml)) !== sourceSha256 || (exportCover && digest(await read(exportCover)) !== coverSha256)
        || (receipt.status === 'reused' && digest(await read(coverPath)) !== stagedCoverSha256)
        || (await renderingInputs()).sha256 !== inputsSha256) {
      throw Error('Edition inputs changed during PDF export for ' + language);
    }
    if (needsExport) {
      await withExecutionLock(root,executionId,async base => {
        await guardRemoteBackups(base,executionId);
        const current = await evidence(true);
        if (current?.status !== 'exported' || current.sha256 !== receipt.sha256
            || (await renderingInputs()).sha256 !== inputsSha256) {
          throw Error('Edition inputs or PDF changed before recording the export for ' + language);
        }
        await atomicJson(pdfExport,{...current,inputsSha256});
      });
    }
    outputs.push({language,path:receipt.status === 'reused' ? receipt.path : pdfPath,plannedPath:pdfPath,
      receipt:pdfExport,status:receipt.status,...(receipt.status === 'exported' && {pageCount:receipt.pageCount})});
  }
  await withExecutionLock(root,executionId,async base => {
    await guardRemoteBackups(base,executionId);
    await updateEditionDownloads(taskDirectory,task,outputs,previousEdition);
  });
  return {ok:true,exports:outputs};
}
