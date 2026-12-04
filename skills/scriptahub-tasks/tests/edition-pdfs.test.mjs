import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { exportEditionPdfs } from '../scripts/edition-pdfs.mjs';
import { publicationFiles } from '../scripts/publication-files.mjs';
import { nativeCommandHash } from '../scripts/remote-skill.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

test('edition PDF export runs languages in order, resumes the matching journal and reuses valid receipts', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'edition-pdfs-')));
  const cwd = process.cwd();
  t.after(async () => {process.chdir(cwd);await fs.rm(root,{recursive:true,force:true});});
  process.chdir(root);
  const taskDirectory = 'tasks/edition-one';
  const executionId = 'execution-one', bookId = 'bk-one';
  const pending = taskDirectory + '/run-state/remote-processing/pending.json';
  const save = async (file,value) => {
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,value);
  };
  await save(taskDirectory+'/run-state/claimed.json',JSON.stringify({task:{type:'scriptahub.edit',executionId,bookId}}));
  await save(taskDirectory+'/run-state/handoff.json',JSON.stringify({context:{executionId,destination:{
    catalogue:'https://github.com/example/books/blob/main/collection.json',branch:'main',schemaVersion:2,contentRoot:'',
  }}}));
  const editions = [];
  for (const language of ['en','ro']) {
    const folder = taskDirectory+'/package/books/one/editions/edition-2/'+language;
    const candidateHtml = folder+'/full_content.html', coverPath = folder+'/cover.svg';
    const baselineHtml = taskDirectory+'/working/'+language+'.html', baseline = '<main>old '+language+'</main>';
    await save(candidateHtml,'<main>'+language+'</main>');
    await save(coverPath,'cover');
    await save(baselineHtml,baseline);
    editions.push({language,candidateHtml,coverPath,baselineHtml,baselineSha256:digest(baseline),pdfPath:folder+'/book.pdf',pdfExport:taskDirectory+'/run-state/pdf-'+language+'.json'});
  }
  await save(taskDirectory+'/run-state/edit.json',JSON.stringify({editions}));
  const packageRoot = taskDirectory + '/package/';
  const metadataPath = packageRoot + 'books/one/book.json', cataloguePath = packageRoot + 'collection.json';
  const downloads = Object.fromEntries(editions.map(({language})=>[language,language+'/book.pdf']));
  const resources = {};
  const document = {schemaVersion:2,id:bookId,legacyDirectory:'books/one/'+bookId,contentDirectory:'books/one',
    metadata:{id:bookId,editions:{}},history:{bookId,currentEdition:'edition-2',
      editions:[{id:'edition-1'},{id:'edition-2',pdf:downloads}]},resources};
  for (const {language,candidateHtml,pdfPath} of editions) {
    const alias = language+'/full_content.html';
    document.metadata.editions[language] = {book:language+'/book.html',fullContent:alias,pdf:downloads[language]};
    resources[alias] = candidateHtml.slice(packageRoot.length);
    resources[downloads[language]] = pdfPath.slice(packageRoot.length);
  }
  await save(metadataPath,JSON.stringify(document));
  await save(cataloguePath,JSON.stringify({schemaVersion:2,books:[{id:bookId,path:'books/one/book.json'}]}));
  const commands = [];
  const run = async command => {
    const args = command.args;
    const option = name => args[args.indexOf(name)+1];
    commands.push(command);
    const source = await fs.readFile(args[1]);
    const pdf = '%PDF-sample-' + option('--language');
    await save(option('--output'),pdf);
    await save(option('--receipt'),JSON.stringify({status:'exported',sourceSha256:digest(source),sha256:digest(pdf),size:pdf.length,pageCount:2}));
    await fs.rm(pending,{force:true});
    return 0;
  };
  const input = {executionId,taskDirectory};
  const result = await exportEditionPdfs(input,null,{run});
  assert.deepEqual(result.exports.map(item=>item.language),['en','ro']);
  const metadata = await fs.readFile(metadataPath);
  assert.equal(JSON.parse(await fs.readFile(cataloguePath)).books[0].sha256,digest(metadata));
  const checksums = JSON.parse(metadata).resourceChecksums;
  for (const {pdfPath} of editions) assert.equal(checksums[pdfPath.slice(packageRoot.length)],digest(await fs.readFile(pdfPath)));
  assert.equal(commands.length,2);
  await exportEditionPdfs(input,null,{run});
  assert.equal(commands.length,2);
  await save(pending,JSON.stringify({commandHash:nativeCommandHash(root,commands[1])}));
  await exportEditionPdfs(input,null,{run});
  assert.deepEqual(commands.slice(2),[commands[1]]);
});

for (const schemaVersion of [1,2]) test(`schema ${schemaVersion} keeps the original download path for an unchanged language`, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'reuse-edition-pdf-')));
  const cwd = process.cwd();
  t.after(async () => {process.chdir(cwd);await fs.rm(root,{recursive:true,force:true});});
  process.chdir(root);
  const taskDirectory = 'tasks/edition-one';
  const executionId = 'execution-one', bookId = 'bk-one', baseCommit = 'a'.repeat(40);
  const save = async (file,value) => {
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,value);
  };
  await save(taskDirectory+'/run-state/claimed.json',JSON.stringify({task:{type:'scriptahub.edit',executionId,bookId}}));
  await save(taskDirectory+'/run-state/handoff.json',JSON.stringify({context:{executionId,bookId,destination:{
    catalogue:'https://github.com/example/books/blob/main/catalogue/collection.json',branch:'main',baseCommit,schemaVersion,contentRoot:'catalogue',
  }}}));
  const modern = schemaVersion === 2;
  const bookDirectory = modern ? 'books/one' : 'books/one/'+bookId;
  const packageRoot = taskDirectory + '/package/catalogue/';
  const oldPdf = '%PDF-1.7\nExisting English PDF';
  const originalReader = bookDirectory+'/en/reader.html';
  const originalCover = bookDirectory+'/en/cover.svg';
  const originalThumbnail = bookDirectory+'/en/thumbnail.svg';
  const originalPdf = bookDirectory+'/en/original.pdf';
  const resources = {'en/reader.html':originalReader,'en/cover.svg':originalCover,'en/thumbnail.svg':originalThumbnail,'en/original.pdf':originalPdf};
  const reference = file => modern ? file : bookDirectory+'/'+file;
  const original = {id:bookId,editions:{en:{fullContent:reference('en/reader.html'),pdf:reference('en/original.pdf')}},
    coverUrl:{en:reference('en/cover.svg')},thumbnailUrl:{en:reference('en/thumbnail.svg')}};
  const originalMetadata = JSON.stringify({metadata:original,resources});
  const metadataPath = bookDirectory+'/book.json';
  const originalBook = modern ? {id:bookId,path:metadataPath,sha256:digest(originalMetadata)} : original;
  const englishHtml = `<link rel="stylesheet" href="print.css"><main>en<svg><title/><circle cx="8" cy="8" r="6"/></svg>
    <img alt='Temperatures > 20°C. Example: src="graphic-50%.png"' src="figure.png"></main>`;
  const printCss = '@import "pages.css";';
  const pagesCss = '@page { size: A4; }';
  const remote = new Map([
    ['collection.json',JSON.stringify({schemaVersion,books:[originalBook]})],
    [metadataPath,originalMetadata],
    [originalReader,englishHtml],
    [bookDirectory+'/en/print.css',printCss],
    [bookDirectory+'/en/pages.css',pagesCss],
    [bookDirectory+'/en/figure.png','Original illustration'],
    [originalPdf,oldPdf],
    [originalCover,'old cover'],
    [originalThumbnail,'old thumbnail'],
  ]);
  const editions = [];
  for (const language of ['en','ro']) {
    const folder = packageRoot+bookDirectory+'/editions/edition-2/'+language;
    const candidateHtml = folder+'/full_content.html', coverPath = folder+'/cover.svg';
    const baselineHtml = taskDirectory+'/working/'+language+'.html';
    const baseline = language === 'en' ? englishHtml : '<main>old</main>';
    await save(candidateHtml,language === 'en' ? englishHtml : '<main>ro</main>');
    if (language === 'en') {
      await save(folder+'/print.css',printCss);
      await save(folder+'/pages.css',pagesCss);
      await save(folder+'/figure.png','Original illustration');
    }
    await save(coverPath,'old cover');
    await save(baselineHtml,baseline);
    editions.push({language,candidateHtml,coverPath,baselineHtml,baselineSha256:digest(baseline),
      pdfPath:folder+'/book.pdf',pdfExport:taskDirectory+'/run-state/pdf-'+language+'.json'});
  }
  await save(taskDirectory+'/run-state/edit.json',JSON.stringify({editions}));
  const pdfAliases = Object.fromEntries(editions.map(item=>[item.language,'editions/edition-2/'+item.language+'/book.pdf']));
  const metadata = {id:bookId,editions:{}};
  const history = {bookId,currentEdition:'edition-2',editions:[{id:'edition-1',pdf:{en:'en/original.pdf'}},{id:'edition-2',pdf:pdfAliases}]};
  const currentBook = modern ? {id:bookId,path:metadataPath} : {id:bookId,directory:bookDirectory,editions:{}};
  const coverAlias = 'editions/edition-2/en/cover.svg', thumbnailAlias = 'editions/edition-2/en/thumbnail.svg';
  const extraCoverAlias = 'en/duplicate-cover.svg';
  await save(packageRoot+bookDirectory+'/'+thumbnailAlias,'old thumbnail');
  metadata.coverUrl = {en:coverAlias};
  metadata.thumbnailUrl = {en:thumbnailAlias};
  history.editions.at(-1).covers = {en:coverAlias};
  if (modern) {
    resources[coverAlias] = bookDirectory+'/'+coverAlias;
    resources[thumbnailAlias] = bookDirectory+'/'+thumbnailAlias;
    resources[extraCoverAlias] = resources[coverAlias];
  } else {
    currentBook.coverUrl = {en:bookDirectory+'/'+coverAlias};
    currentBook.thumbnailUrl = {en:bookDirectory+'/'+thumbnailAlias};
  }
  for (const {language,candidateHtml} of editions) {
    const reader = 'editions/edition-2/'+language+'/full_content.html';
    metadata.editions[language] = {book:language+'/book.html',fullContent:reader,pdf:pdfAliases[language]};
    if (modern) {
      resources[reader] = candidateHtml.slice(packageRoot.length);
      resources[pdfAliases[language]] = bookDirectory+'/'+pdfAliases[language];
    } else currentBook.editions[language] = {pdf:bookDirectory+'/'+pdfAliases[language]};
  }
  if (modern) {
    await save(packageRoot+metadataPath,JSON.stringify({schemaVersion:2,id:bookId,legacyDirectory:bookDirectory+'/'+bookId,
      contentDirectory:bookDirectory,metadata,history,resources}));
  } else {
    await save(packageRoot+bookDirectory+'/manifest.json',JSON.stringify(metadata));
    await save(packageRoot+bookDirectory+'/editions.json',JSON.stringify(history));
  }
  await save(packageRoot+'collection.json',JSON.stringify({schemaVersion,books:[currentBook]}));
  const rendered = [];
  const fetchImpl = async url => {
    const prefix = 'https://raw.githubusercontent.com/example/books/'+baseCommit+'/catalogue/';
    assert.ok(url.startsWith(prefix),url);
    const resource = remote.get(url.slice(prefix.length));
    return resource ? new Response(resource) : new Response(null,{status:404});
  };
  const run = async ({args}) => {
    const option = name => args[args.indexOf(name)+1];
    rendered.push(option('--language'));
    const source = await fs.readFile(args[1]);
    const pdf = '%PDF-1.7\nChanged Romanian PDF';
    await save(option('--output'),pdf);
    await save(option('--receipt'),JSON.stringify({status:'exported',sourceSha256:digest(source),sha256:digest(pdf),size:pdf.length,pageCount:2}));
    return 0;
  };
  const result = await exportEditionPdfs({executionId,taskDirectory},null,{run,fetchImpl});
  assert.deepEqual(rendered,['ro']);
  assert.deepEqual(result.exports.map(({status})=>status),['reused','exported']);
  assert.equal(result.exports[0].path,packageRoot+originalPdf);
  assert.equal(await fs.readFile(packageRoot+originalPdf,'utf8'),oldPdf);
  await assert.rejects(fs.stat(editions[0].pdfPath),{code:'ENOENT'});
  if (modern) {
    const next = JSON.parse(await fs.readFile(packageRoot+metadataPath));
    assert.equal(next.metadata.editions.en.pdf,'en/original.pdf');
    assert.equal(next.history.editions.at(-1).pdf.en,'en/original.pdf');
    assert.equal(next.resources['en/original.pdf'],originalPdf);
    assert.ok(!Object.values(next.resources).includes(bookDirectory+'/editions/edition-2/en/book.pdf'));
    assert.equal(next.metadata.coverUrl.en,'en/cover.svg');
    assert.equal(next.metadata.thumbnailUrl.en,'en/thumbnail.svg');
    assert.equal(next.history.editions.at(-1).covers.en,'en/cover.svg');
    assert.equal(next.resources[coverAlias],originalCover);
    assert.equal(next.resources[extraCoverAlias],originalCover);
    assert.equal(next.resources[thumbnailAlias],originalThumbnail);
    const coverCopy = bookDirectory+'/'+coverAlias, thumbnailCopy = bookDirectory+'/'+thumbnailAlias;
    const catalogue = JSON.parse(await fs.readFile(packageRoot+'collection.json'));
    const candidates = new Set([metadataPath, ...Object.values(next.resources), coverCopy, thumbnailCopy]);
    const selected = await publicationFiles('collection.json',catalogue,bookId,candidates,
      file => fs.readFile(packageRoot+file));
    assert.ok(selected.has(originalCover));
    assert.ok(selected.has(originalThumbnail));
    assert.ok(!selected.has(coverCopy));
    assert.ok(!selected.has(thumbnailCopy));
  } else {
    const next = JSON.parse(await fs.readFile(packageRoot+'collection.json'));
    const nextHistory = JSON.parse(await fs.readFile(packageRoot+bookDirectory+'/editions.json'));
    assert.equal(next.books[0].editions.en.pdf,originalPdf);
    assert.equal(nextHistory.editions.at(-1).pdf.en,'en/original.pdf');
    assert.equal(next.books[0].coverUrl.en,originalCover);
    assert.equal(next.books[0].thumbnailUrl.en,originalThumbnail);
    assert.equal(nextHistory.editions.at(-1).covers.en,'en/cover.svg');
  }
  const retry = await exportEditionPdfs({executionId,taskDirectory},null,{run,fetchImpl});
  assert.deepEqual(retry,result);
  assert.deepEqual(rendered,['ro']);
  const stagedPages = path.posix.join(path.posix.dirname(editions[0].candidateHtml),'pages.css');
  await save(stagedPages,'@page { size: A5; }');
  const updated = await exportEditionPdfs({executionId,taskDirectory},null,{run,fetchImpl});
  assert.deepEqual(rendered,['ro','en']);
  assert.deepEqual(updated.exports.map(({status})=>status),['exported','exported']);
  await save(stagedPages,'@page { size: letter; }');
  await exportEditionPdfs({executionId,taskDirectory},null,{run,fetchImpl});
  assert.deepEqual(rendered,['ro','en','en']);
  await save(path.posix.join(path.posix.dirname(stagedPages),'figure.png'),'Updated illustration');
  await exportEditionPdfs({executionId,taskDirectory},null,{run,fetchImpl});
  assert.deepEqual(rendered,['ro','en','en','en']);
});
