import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {editionPdfInputs, publicationFiles} from '../scripts/publication-files.mjs';
import {editionReaders, insideRun, writeHandoff, requirePreflight, verifyPackage, readManuscriptEditorial} from '../scripts/workflow-checks.mjs';
import {claimedRunRoot, moderateContent, publishPackage} from '../scripts/run.mjs';
import {applyManuscriptPresentation, prepareReadingRoutes} from '../scripts/prepare-reading-routes.mjs';

async function inRun(callback) {
  const previous = process.cwd();
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-checks-')));
  try { process.chdir(root); await callback(root); }
  finally { process.chdir(previous); await fs.rm(root, {recursive:true, force:true}); }
}
const context = {executionId:'execution-one', runId:'run-one', taskId:'task-one', bookId:'bk-bookone'};
const catalogueUrl = 'https://github.com/example/books/blob/main/collection.json';
test('task-relative operations find the claimed flow root from inside the task', async () => inRun(async root => {
  const taskDirectory = 'tasks/task-one';
  const nested = path.join(root,taskDirectory,'sources');
  const state = path.join(root,taskDirectory,'run-state');
  await fs.mkdir(nested,{recursive:true});
  await fs.mkdir(state);
  await fs.writeFile(path.join(state,'claimed.json'),JSON.stringify({taskDirectory,task:context}));
  assert.equal(await claimedRunRoot({taskDirectory,executionId:context.executionId},nested),root);
  assert.equal(await claimedRunRoot({directory:taskDirectory},nested),root);
  await assert.rejects(claimedRunRoot({taskDirectory,executionId:'other'},nested),/does not belong/);
}));

test('a moderation group fetches visual files only for units that have an image', async () => inRun(async () => {
  const taskDirectory = 'tasks/task-one';
  const visual = {position:1,digest:'b'.repeat(64),imageSize:3};
  const calls = [];
  const result = await moderateContent(async (_tool, payload) => {
    calls.push(payload.action);
    if (calls.length === 1) return {status:'preparing'};
    if (payload.action === 'next') return {status:'review',units:[{position:0,text:'Text only'},visual]};
    assert.equal(payload.position,visual.position);
    assert.equal(payload.digest,visual.digest);
    return {size:3,nextOffset:3,data:Buffer.from('png').toString('base64')};
  },{executionId:context.executionId,stage:'submission',action:'next',batchSize:4,taskDirectory});
  assert.deepEqual(calls,['next','next','image']);
  assert.equal(result.units[0].image,undefined);
  assert.equal(await fs.readFile(result.units[1].image,'utf8'),'png');
}));

async function saveDestination(directory, schemaVersion, baseCommit) {
  const file = directory + '/run-state/handoff.json';
  const handoff = JSON.parse(await fs.readFile(file,'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return JSON.stringify({context});
  }));
  handoff.context.destination = {catalogue:catalogueUrl, branch:'main', contentRoot:'', schemaVersion, baseCommit};
  await fs.writeFile(file,JSON.stringify(handoff));
}
test('manuscript reader preferences preserve the original body and are idempotent', () => {
  const original = '<html><head><title>Source</title></head><body><main>Original text</main></body></html>';
  const values = {readerLayout:'reflow',readerTypography:'readable'};
  const marked = applyManuscriptPresentation(original,values);
  assert.match(marked, /<meta name="scriptahub-reader-presentation" content="reflow readable"><\/head>/);
  assert.equal(marked.slice(marked.indexOf('<body>')),original.slice(original.indexOf('<body>')));
  assert.equal(applyManuscriptPresentation(marked,values),marked);
  assert.equal(applyManuscriptPresentation(original,{readerLayout:'source'}),original);
});
const emptyKeywords = Object.fromEntries(['en','fr','de','es','pt','it','ro','pl'].map(code => [code, []]));

const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function schemaPackage(directory, metadata, files) {
  const relative = file => file.slice(directory.length+1);
  const resources = Object.fromEntries(files.filter(file=>file.path.startsWith(directory+'/')).map(file=>[relative(file.path),file.path]));
  const editions = Object.fromEntries(Object.entries(metadata.editions).map(([language,routes])=>[
    language,{book:language+'/book.html',...Object.fromEntries(Object.entries(routes).map(([name,value])=>[name,relative(value)]))},
  ]));
  const artwork = Object.fromEntries(['coverUrl','thumbnailUrl'].filter(field=>metadata[field]).map(field=>[
    field,Object.fromEntries(Object.entries(metadata[field]).map(([language,value])=>[language,relative(value)])),
  ]));
  const document = JSON.stringify({schemaVersion:2,id:context.bookId,contentDirectory:directory,
    metadata:{id:context.bookId,...metadata,editions,...artwork},history:{bookId:context.bookId,editions:[]},
    resources,resourceChecksums:Object.fromEntries(files.filter(file=>file.path.startsWith(directory+'/')).map(file=>[file.path,file.sha256]))});
  const metadataPath = directory+'/book.json';
  return {[metadataPath]:document,'collection.json':JSON.stringify({
    schemaVersion:2,bookCount:1,books:[{id:context.bookId,path:metadataPath,sha256:hash(document)}],
  })};
}

test('publication pins the schema from the exact catalogue commit and rejects a replacement', async () => inRun(async root => {
  const directory = 'tasks/task-one', branch = 'release/books', baseCommit = 'a'.repeat(40);
  const catalogue = 'https://github.com/example/books/blob/release/books/library/collection.json';
  const previousPath = process.env.PATH;
  await fs.mkdir(directory + '/run-state',{recursive:true});
  await fs.writeFile(directory + '/run-state/claimed.json',JSON.stringify({
    task:{...context, type:'scriptahub.book-proposal', repositories:[catalogue,catalogueUrl]}
  }));
  await fs.mkdir('bin');
  await fs.writeFile('bin/git', `#!${process.execPath}
if (process.argv.includes('ls-remote')) process.stdout.write('${'b'.repeat(40)}\\trefs/heads/release\\n${baseCommit}\\trefs/heads/${branch}\\n');
else if (!process.argv.includes('check-ref-format')) process.exitCode = 1;
`,{mode:0o700});
  process.env.PATH = path.join(root,'bin') + path.delimiter + previousPath;
  try {
    const input = {step:'process-content',directory,catalogue,context};
    const fetchCatalogue = async url => {
      assert.equal(url,'https://raw.githubusercontent.com/example/books/' + baseCommit + '/library/collection.json');
      return Response.json({schemaVersion:2,books:[]});
    };
    await assert.rejects(writeHandoff({...input,context:{...context,destination:{schemaVersion:2}}}), /cannot be set or changed/);
    await assert.rejects(writeHandoff(input,{fetchCatalogue:async()=>Response.json({schemaVersion:1,books:[]})}), /must use schema 2/);
    const pinned = await writeHandoff(input,{fetchCatalogue});
    assert.deepEqual(pinned.destination,{catalogue,branch,baseCommit,contentRoot:'library',schemaVersion:2});
    await assert.rejects(writeHandoff({...input,catalogue:catalogueUrl}), /already pinned/);
    await writeHandoff({...input,step:'review-correct',catalogue:undefined});
    assert.deepEqual(JSON.parse(await fs.readFile(pinned.path)).context.destination,pinned.destination);
    const staged = JSON.stringify({schemaVersion:1,bookCount:1,books:[{id:context.bookId}]});
    await fs.mkdir('package/library',{recursive:true});
    await fs.writeFile('package/library/collection.json',staged);
    await fs.writeFile('inventory.json',JSON.stringify({executionId:context.executionId,baseCommit,files:[{
      path:'library/collection.json',size:Buffer.byteLength(staged),sha256:crypto.createHash('sha256').update(staged).digest('hex')
    }]}));
    if (process.platform === 'linux') {
      await assert.rejects(verifyPackage({...context,directory,catalogue,branch,packageRoot:'package',inventory:'inventory.json'}),
        /Catalogue structure or task identity is invalid/);
    }
  } finally { process.env.PATH = previousPath; }
}));

test('preparation writes schema 2 reading routes, licence and checksums', {skip:process.platform!=='linux'}, async () => inRun(async () => {
  const directory = 'tasks/task-one', bookDir = 'books/example';
  const pkg = directory + '/package', book = pkg + '/' + bookDir;
  const metadataPath = book + '/book.json';
  const metadata = {id:context.bookId, title:{en:'Example'}, editions:{en:{book:'en/book.html',fullContent:'en/book.html'}}};
  const entry = {id:context.bookId,path:bookDir+'/book.json'};
  const full = 'en/manuscript.html';
  const short = 'en/comprehensive-summary.html';
  await fs.mkdir(directory+'/run-state',{recursive:true});
  await fs.mkdir(book+'/en',{recursive:true});
  await fs.writeFile(directory+'/run-state/claimed.json',JSON.stringify({
    task:{...context,type:'scriptahub.book-proposal',publicationLicence:'CC0-1.0',values:{coverMode:'generate'}}
  }));
  await fs.writeFile(pkg+'/collection.json',JSON.stringify({schemaVersion:2,books:[entry]}));
  await saveDestination(directory,1,null);
  await fs.writeFile(metadataPath,JSON.stringify({metadata,resources:{}}));
  await fs.writeFile(book+'/'+full,'<main>Full text</main>');
  await fs.writeFile(book+'/'+short,'<meta name="summary-generator" content="comprehensivesummary-skill">');
  const cover = 'en/cover.svg';
  const artwork = '<svg xmlns="http://www.w3.org/2000/svg"><title>Example</title></svg>';
  await fs.writeFile(book+'/'+cover,artwork);
  const input = {directory,executionId:context.executionId,collectionPath:'collection.json',
    editions:{en:{fullContent:full,comprehensiveSummary:short,shortDescription:'Short description',aboutBook:['Presentation']}}};
  await assert.rejects(prepareReadingRoutes(input), /Missing pinned publication destination/);
  await saveDestination(directory,2,null);
  await assert.rejects(prepareReadingRoutes(input), /Provide a staged cover image for en/);
  input.editions.en.cover = cover;
  const pdf = 'en/book.pdf';
  await fs.writeFile(book+'/'+pdf,'%PDF-1.7\n');
  input.editions.en.pdf = pdf;
  const result = await prepareReadingRoutes(input);
  assert.equal(result.editions.en.fullContent,book+'/'+full);
  assert.deepEqual(await prepareReadingRoutes(input),result);
  const catalogue = JSON.parse(await fs.readFile(pkg+'/collection.json','utf8'));
  const bytes = await fs.readFile(metadataPath);
  const saved = JSON.parse(bytes);
  const finalMetadata = saved.metadata;
  assert.equal(finalMetadata.license,'CC0-1.0');
  assert.deepEqual(finalMetadata.editions.en,{book:'en/book.html',fullContent:full,shortContent:short,pdf});
  assert.deepEqual(finalMetadata.aboutBook.en,['Presentation']);
  assert.equal(finalMetadata.coverUrl.en,cover);
  assert.equal(finalMetadata.thumbnailUrl.en,cover);
  assert.equal(Object.hasOwn(saved,'legacyDirectory'),false);
  assert.equal(saved.contentDirectory,bookDir);
  assert.equal(saved.history.editions[0].readers.en.fullContent,full);
  assert.equal(saved.resources[full],bookDir+'/'+full);
  assert.equal(saved.resources[cover],bookDir+'/'+cover);
  assert.equal(saved.resources[pdf],bookDir+'/'+pdf);
  assert.equal(saved.resourceChecksums[bookDir+'/'+cover],hash(artwork));
  assert.equal(catalogue.books[0].sha256,hash(bytes));
  const files = ['collection.json', bookDir + '/' + path.basename(metadataPath),
    bookDir + '/' + full, bookDir + '/' + short, bookDir + '/' + cover, bookDir + '/' + pdf];
  assert.equal((await editionReaders(path.join(process.cwd(),pkg),'collection.json',catalogue,
    context.bookId,new Set(files),true,true,{required:true},true)).get('en'),bookDir + '/' + full);
  await assert.rejects(editionReaders(path.join(process.cwd(),pkg),'collection.json',catalogue,
    context.bookId,new Set(files.filter(name=>!name.endsWith('.pdf'))),true,true,undefined,true),/Missing download PDF for en/);

  delete saved.metadata.thumbnailUrl;
  const changed = JSON.stringify(saved);
  await fs.writeFile(metadataPath,changed);
  catalogue.books[0].sha256 = hash(changed);
  catalogue.bookCount = catalogue.books.length;
  await fs.writeFile(pkg+'/collection.json',JSON.stringify(catalogue));
  const inventory = directory+'/inventory.json';
  await fs.writeFile(inventory,JSON.stringify({executionId:context.executionId,baseCommit:null,
    files:await Promise.all(files.map(async name => {
      const bytes = await fs.readFile(pkg+'/'+name);
      return {path:name,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
    }))}));
  const verification = {...context,directory,packageRoot:pkg,inventory,
    catalogue:'https://github.com/example/books/blob/main/collection.json',branch:'main'};
  await assert.rejects(verifyPackage({...verification,checkReadingRoutes:true}),/thumbnail mapping for en/);
  await assert.rejects(verifyPackage({...verification,finalize:true}),/thumbnail mapping for en/);
}));

test('artifact review uploads the exact reader and its rendering assets', {skip:process.platform !== 'linux'}, async () => inRun(async () => {
  const taskDirectory = 'tasks/task-one';
  const file = taskDirectory + '/source/full.html';
  const css = taskDirectory + '/source/assets/reader.css';
  await fs.mkdir(path.dirname(css),{recursive:true});
  await fs.writeFile(file,'<link rel="stylesheet" href="assets/reader.css"><main>Book</main>');
  await fs.writeFile(css,'p {color:green}');
  await fs.writeFile(taskDirectory + '/source/private.log','private');
  const artifactId = 'a'.repeat(64);
  const received = new Map();
  const call = async (tool, payload) => {
    assert.equal(tool,'scriptahub_task_moderate');
    if (payload.action === 'prepare') {
      assert.equal(payload.file,file);
      assert.deepEqual(payload.files.map(entry => entry.path),[file,css]);
      return {artifactId};
    }
    assert.equal(payload.artifactId,artifactId);
    if (payload.action === 'upload') {
      received.set(payload.file,Buffer.from(payload.data,'base64'));
      return {nextOffset:received.get(payload.file).length};
    }
    assert.equal(payload.action,'next');
    return {status:'review',position:0};
  };
  assert.deepEqual(await moderateContent(call,{executionId:context.executionId,
    stage:'artifact',action:'prepare',taskDirectory,file}),{artifactId,status:'review',position:0});
  for (const [name, bytes] of received) assert.deepEqual(bytes,await fs.readFile(name));
}));

test('schema 2 publishes only the current book metadata and its declared physical resources', async () => {
  const book = {id:context.bookId, path:'books/example/book.json'};
  const collection = {schemaVersion:2, books:[book]};
  const metadata = 'library/' + book.path;
  const reader = 'library/books/example/en/full.html';
  const shared = 'library/assets/shared/cover.svg';
  const entries = new Set(['library/collection.json', metadata, reader, shared,
    'library/books/example/en/.pdf2html-skill', 'library/books/example/en/draft.html',
    'library/books/another/book.json']);
  const document = {resources:{'en/full_content.html':'books/example/en/full.html',
    'en/cover.svg':'assets/shared/cover.svg', 'ro/cover.svg':'assets/shared/cover.svg'}};
  const read = name => {
    assert.equal(name, metadata);
    return JSON.stringify(document);
  };
  assert.deepEqual([...await publicationFiles('library/collection.json', collection, context.bookId, entries, read)],
    ['library/collection.json', metadata, reader, shared]);
  delete document.resources['en/full_content.html'];
  document.resources['en/.pdf2html-skill'] = 'books/example/en/.pdf2html-skill';
  await assert.rejects(publicationFiles('library/collection.json', collection, context.bookId, entries, read),
    /Invalid publication resource/);
});

test('schema 2 binds each reading action to its own resource', async () => inRun(async root => {
  const directory = 'books/example';
  const full = 'en/full.html', short = 'en/summary.html', landing = 'en/book.html';
  await fs.mkdir(directory+'/en',{recursive:true});
  const routes = {book:landing, fullContent:full, shortContent:short};
  const document = {schemaVersion:2,id:context.bookId,contentDirectory:directory,
    metadata:{id:context.bookId,aboutBook:{en:['An editorial presentation.']},editions:{en:routes}},
    history:{bookId:context.bookId,editions:[]},
    resources:{[full]:directory+'/'+full,[short]:directory+'/'+short},
  };
  const catalogue = {schemaVersion:2,books:[{id:context.bookId,path:directory+'/book.json'}]};
  const files = new Set([directory+'/'+full,directory+'/'+short,directory+'/book.json']);
  const check = async () => {
    await fs.writeFile(directory+'/book.json',JSON.stringify(document));
    return editionReaders(root,'collection.json',catalogue,context.bookId,files,true,true);
  };
  await fs.writeFile(directory+'/'+short,'<meta name="summary-generator" content="comprehensivesummary-skill">');
  assert.equal((await check()).get('en'),directory+'/'+full);
  document.resources[short] = document.resources[full];
  await assert.rejects(check(),/distinct routes/);
  document.resources[short] = directory+'/'+short;
  await fs.writeFile(directory+'/'+short,'<meta name="short-description-generator" content="shortdescription-skill">');
  await assert.rejects(check(),/must open the comprehensive summary/);
}));

test('durable handoffs preserve execution identity, accept large context and reject secrets and symlinks', async () => inRun(async root => {
  const saved = await writeHandoff({step:'prepare-manuscript', context});
  assert.match(saved.sha256, /^[a-f0-9]{64}$/);
  await writeHandoff({step:'process-content', context:{...context, artifact:'book.html'}});
  assert.equal(JSON.parse(await fs.readFile(saved.path)).context.artifact, 'book.html');
  await assert.rejects(writeHandoff({step:'process-content', context:{...context, executionId:'another'}}), /another execution/);
  await assert.rejects(writeHandoff({step:'process-content', context:{...context, data:{password:'private'}}}), /Secrets/);
  const data = 'x'.repeat(128*1024);
  const launcher = fileURLToPath(new URL('../scripts/run.mjs',import.meta.url));
  const result = spawnSync(process.execPath,[launcher,'handoff'],{
    input:JSON.stringify({step:'process-content',context:{...context,data}}),encoding:'utf8',
  });
  assert.equal(result.status,0,result.stderr);
  await writeHandoff({step:'process-content', context});
  assert.equal(JSON.parse(await fs.readFile(saved.path)).context.data,data);
  await assert.rejects(insideRun('../outside'), /leaves/);
  await fs.symlink(path.join(root, saved.path), 'link.json');
  await assert.rejects(insideRun('link.json'), /symlinks/);
  await fs.rm(saved.path); await fs.symlink(path.join(root,'link.json'), saved.path);
  await assert.rejects(writeHandoff({step:'process-content', context}), /symlinks/);
}));

test('claim requires a fresh successful preflight, including a valid timestamp', async () => inRun(async () => {
  await assert.rejects(requirePreflight(), /preflight/);
  await fs.mkdir('run-state');
  const now = Date.now();
  const report = {ok:true, runtimeId:'runtime', platform:'linux-x64', sourceDigests:{}, checks:Array.from({length:8}, () => ({status:'passed'})), checkedAt:new Date(now).toISOString()};
  await fs.writeFile('run-state/preflight.json', JSON.stringify(report));
  await requirePreflight(now);
  for (const change of [{ok:false}, {checkedAt:'invalid'}, {checkedAt:new Date(now+1000).toISOString()}, {checkedAt:new Date(now-900001).toISOString()}, {checks:[]}]) {
    await fs.writeFile('run-state/preflight.json', JSON.stringify({...report,...change}));
    await assert.rejects(requirePreflight(now), /preflight/);
  }
}));

test('batch verification refuses different bytes, execution identity and unsafe inventory paths before remote access', async () => inRun(async () => {
  const directory = 'books/current';
  await fs.mkdir('package/' + directory,{recursive:true});
  const stage = async (file, bytes) => {
    await fs.writeFile('package/' + file,bytes);
    return {path:file,size:Buffer.byteLength(bytes),sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
  };
  const entry = await stage(directory + '/full.html','book');
  const staged = schemaPackage(directory,{editions:{en:{fullContent:entry.path}}},[entry]);
  const metadata = await Promise.all(Object.entries(staged).map(([name,bytes])=>stage(name,bytes)));
  const inventory = {executionId:context.executionId, baseCommit:null, files:[entry,...metadata]};
  const input = {...context, packageRoot:'package', inventory:'inventory.json', catalogue:'https://github.com/example/books/blob/main/collection.json', branch:'main'};
  for (const [change, pattern] of [[{executionId:'another'}, /another execution/], [{files:[{...entry,sha256:'0'.repeat(64)},...metadata]}, /differs/], [{files:[{...entry,path:'../book.html'}]}, /Unsafe/], [{files:[entry,entry]}, /duplicate/]]) {
    await fs.writeFile('inventory.json', JSON.stringify({...inventory,...change}));
    await assert.rejects(verifyPackage(input), pattern);
  }
}));

test('batch item handoffs isolate identities and reject directories outside the item namespace', async () => inRun(async () => {
  const first=await writeHandoff({step:'prepare-manuscript',directory:'tasks/task-one',context});
  const secondContext={...context,executionId:'execution-two',runId:'run-two',taskId:'task-two'};
  const second=await writeHandoff({step:'claim-edit',directory:'tasks/task-two',context:secondContext});
  assert.notEqual(first.path,second.path);
  assert.equal(JSON.parse(await fs.readFile(first.path)).context.executionId,'execution-one');
  assert.equal(JSON.parse(await fs.readFile(second.path)).context.executionId,'execution-two');
  await assert.rejects(writeHandoff({step:'prepare-manuscript',directory:'tasks/../outside',context}),/Invalid task directory/);
  await assert.rejects(writeHandoff({step:'apply-edit',directory:'tasks/task-one',context:secondContext}),/another execution/);
}));

test('a sparse non-Git publication package keeps its validated baseline when the remote advances',async()=>inRun(async root=>{
 const originalPath=process.env.PATH;
 try{
  const sha='a'.repeat(40),head='b'.repeat(40),directory='books/current';
  await fs.mkdir('package/'+directory+'/en/assets',{recursive:true});await fs.mkdir('bin');
  const staged = {
    [directory+'/en/book.html']: '<link rel="stylesheet" href="assets/main.css"><main>Current book</main>',
    [directory+'/en/assets/main.css']: '@import "font.css";',
    [directory+'/en/assets/font.css']: '@font-face {src:url(book.woff2)}',
    [directory+'/en/assets/book.woff2']: 'font fixture',
    [directory+'/en/assets/.pdf2html-skill']: 'working marker',
    [directory+'/en/assets/unused.png']: 'unreferenced image'
  };
  const resourceFiles = Object.entries(staged).filter(([name])=>!/unused|\.pdf2html-skill/.test(name))
    .map(([path,value])=>({path,sha256:hash(value)}));
  Object.assign(staged,schemaPackage(directory,{editions:{en:{fullContent:directory+'/en/book.html'}}},resourceFiles));
  const files=[];
  for(const [name,content] of Object.entries(staged)){
    const bytes=Buffer.from(content);
    await fs.writeFile('package/'+name,bytes);
    files.push({path:name,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
  }
  await fs.writeFile('inventory.json',JSON.stringify({executionId:context.executionId,baseCommit:sha,files}));
  await fs.writeFile('bin/git',`#!${process.execPath}\nif(process.argv.includes('ls-remote'))process.stdout.write('${head}\\trefs/heads/main\\n');else process.exit(99);\n`,{mode:0o700});
  process.env.PATH=path.join(root,'bin')+path.delimiter+originalPath;
  const result=await verifyPackage({...context,packageRoot:'package',inventory:'inventory.json',catalogue:'https://github.com/example/books/blob/main/collection.json',branch:'main'});
  assert.equal(result.ok,true);assert.equal(result.baseCommit,sha);assert.equal(result.fileCount,6);
 }finally{process.env.PATH=originalPath;}
}));

test('generated HTML is accepted without PDF only after a strict native reader/layout audit',async()=>inRun(async root=>{
 const savedPath=process.env.PATH;
 try{
  const sha='b'.repeat(40), directory='books/current', reader=directory+'/book.html';await fs.mkdir('package/'+directory,{recursive:true});await fs.mkdir('bin');await fs.mkdir('tasks/a/run-state',{recursive:true});
  await fs.writeFile('tasks/a/run-state/claimed.json',JSON.stringify({task:{type:'scriptahub.book-proposal',executionId:context.executionId,bookId:context.bookId}}));
  await saveDestination('tasks/a',2,sha);
  const readerHtml = '<!doctype html><html lang="ro"><body><main><p>Cartea generată.</p></main></body></html>';
  const stylesheet = directory+'/book.css', css = 'p { color:#333 }';
  const resources = [{path:reader,size:Buffer.byteLength(readerHtml),sha256:hash(readerHtml)},
    {path:stylesheet,size:Buffer.byteLength(css),sha256:hash(css)}];
  await fs.writeFile('package/'+reader,readerHtml);
  await fs.writeFile('package/'+stylesheet,css);
  const staged = schemaPackage(directory,{editions:{ro:{fullContent:reader}}},resources);
  for (const [file,bytes] of Object.entries(staged)) await fs.writeFile('package/'+file,bytes);
  const files = [...resources,...Object.entries(staged).map(([path,bytes])=>({path,size:Buffer.byteLength(bytes),sha256:hash(bytes)}))];
  await fs.writeFile('inventory.json',JSON.stringify({executionId:context.executionId,baseCommit:sha,files}));
  await fs.writeFile('bin/git',`#!${process.execPath}\nif(process.argv.includes('ls-remote'))process.stdout.write('${sha}\\trefs/heads/main\\n');else process.exit(99);\n`,{mode:0o700});process.env.PATH=path.join(root,'bin')+path.delimiter+savedPath;
  const auditedCss = {file:path.join(root,'package',stylesheet),sha256:hash(css)};
  const native={scope:'edition_layout_regression',status:'passed',autoCorrect:false,errorFindings:0,existingFindings:0,findings:[],
    generatedHtml:{resources:[auditedCss]},inputs:[auditedCss],candidate:{file:path.join(root,'package',reader),sha256:files[0].sha256}};
  const input={...context,directory:'tasks/a',packageRoot:'package',inventory:'inventory.json',audit:'audit.json',catalogue:'https://github.com/example/books/blob/main/collection.json',branch:'main'};
  await fs.writeFile('audit.json',JSON.stringify({...native,generatedHtml:undefined}));
  await assert.rejects(verifyPackage(input),/passive markup and CSS resource audit/);
  await fs.writeFile('audit.json',JSON.stringify(native));
  assert.equal((await verifyPackage(input)).audit.scope,'html_layout_integrity');
  const staleCss = {...auditedCss,sha256:'f'.repeat(64)};
  await fs.writeFile('audit.json',JSON.stringify({...native,generatedHtml:{resources:[staleCss]},inputs:[staleCss]}));
  await assert.rejects(verifyPackage(input),/CSS resource changed/);
  await fs.writeFile('audit.json',JSON.stringify({...native,existingFindings:1,status:'passed_with_warnings'}));
  await assert.rejects(verifyPackage(input),/baseline defects/);
  await fs.writeFile('audit.json',JSON.stringify({...native,candidate:{...native.candidate,sha256:'0'.repeat(64)}}));
  await assert.rejects(verifyPackage(input),/HTML changed/);
  await fs.writeFile('tasks/a/run-state/claimed.json',JSON.stringify({task:{type:'scriptahub.fork',executionId:context.executionId,bookId:context.bookId}}));
  await fs.writeFile('audit.json',JSON.stringify(native));
  await assert.rejects(verifyPackage(input),/Missing download PDF for ro/);
 }finally{process.env.PATH=savedPath;}
}));

test('final edit approval requires every affected reader and binds the exact inventory to publication', async () => inRun(async root => {
  const previousPath = process.env.PATH, commit = 'a'.repeat(40), directory = 'tasks/task-one';
  const save = (file, value) => fs.writeFile(file, JSON.stringify(value));
  const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  const editions = [], audits = [], files = [], readers = {};
  const bookDirectory = 'books/current';
  const coverBytes = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  try {
    await fs.mkdir(directory + '/run-state', {recursive: true});
    await fs.mkdir('package/' + bookDirectory,{recursive:true});
    await fs.mkdir('bin');
    await fs.writeFile('bin/git', `#!${process.execPath}\nprocess.stdout.write('${commit}\\trefs/heads/main\\n');\n`, {mode: 0o700});
    process.env.PATH = path.join(root, 'bin') + path.delimiter + previousPath;
    const requests = ['en','ro'].map(language => ({id:'request-'+language,language,revisionInstructions:'Revise the original wording'}));
    await save(directory + '/run-state/claimed.json', {task: {...context, type: 'scriptahub.edit', requests, editionCover:{mode:'generate'}}});
    await saveDestination(directory,2,commit);
    for (const {language} of requests) {
      const file = bookDirectory + '/' + language + '.html', candidateHtml = 'package/' + file, baselineHtml = language + '-original.html', changesPath = language + '-changes.json';
      const candidate = '<main>Revised ' + language + '</main>', baseline = '<main>Original ' + language + '</main>';
      await fs.writeFile(candidateHtml, candidate);
      await fs.writeFile(baselineHtml, baseline);
      await save(changesPath, [{requestId:'request-'+language,annotationId:'wording-'+language,before:'Original',after:'Revised'}]);
      const changesSha256 = digest(await fs.readFile(changesPath)), baselineSha256 = digest(baseline);
      const report = language + '-audit.json';
      await save(report, {scope:'edition_layout_regression', status:'passed', autoCorrect:false, errorFindings:0, existingFindings:0, findings:[],
        candidate:{file:path.join(root, candidateHtml), sha256:digest(candidate)},
        baseline:{file:path.join(root, baselineHtml), sha256:baselineSha256},
        inputs:[{file:path.join(root, changesPath), sha256:changesSha256}]});
      const pdf = bookDirectory + '/editions/edition-2/' + language + '/book.pdf';
      const pdfBytes = '%PDF-1.7\n' + language;
      const pdfExport = language + '-pdf-export.json';
      await fs.mkdir(path.dirname('package/' + pdf),{recursive:true});
      await fs.writeFile('package/' + pdf,pdfBytes);
      const inputs = await editionPdfInputs(file,bookDirectory+'/cover.svg',
        name => name === file ? Buffer.from(candidate) : Buffer.from(coverBytes));
      await save(pdfExport,{status:'exported',sourceSha256:digest(candidate),sha256:digest(pdfBytes),size:Buffer.byteLength(pdfBytes),
        coverSha256:digest(coverBytes),inputsSha256:inputs.sha256});
      readers[language] = {fullContent: file,pdf};
      files.push({path:file, size:Buffer.byteLength(candidate), sha256:digest(candidate)});
      files.push({path:pdf, size:Buffer.byteLength(pdfBytes), sha256:digest(pdfBytes)});
      editions.push({language, baselineHtml, baselineSha256, candidateHtml, changesPath, changesSha256,pdfExport});
      audits.push({language, report});
    }
    const stage = async (file, content) => {
      await fs.writeFile('package/' + file,content);
      files.push({path:file,size:Buffer.byteLength(content),sha256:digest(content)});
    };
    const input = {...context, directory, packageRoot:'package', inventory:'inventory.json', editionPlan:'edition-plan.json',
      catalogue:'https://github.com/example/books/blob/main/collection.json', branch:'main', finalize:true};
    const cover = bookDirectory+'/cover.svg';
    await stage(cover,coverBytes);
    const artwork = Object.fromEntries(Object.keys(readers).map(language=>[language,cover]));
    const metadata = {editions:{...readers,fr:{}},coverUrl:artwork,thumbnailUrl:artwork};
    const staged = schemaPackage(bookDirectory,metadata,files);
    const metadataPath = bookDirectory+'/book.json';
    await stage('collection.json',staged['collection.json']);
    await save('inventory.json',{executionId:context.executionId,baseCommit:commit,files});
    await assert.rejects(verifyPackage(input),/Missing current book.json in the inventory/);
    const fetchImpl = async url => {
      const prefix = 'https://raw.githubusercontent.com/example/books/'+commit+'/';
      assert.ok(url.startsWith(prefix));
      const file = url.slice(prefix.length);
      assert.ok(Object.hasOwn(staged,file));
      return new Response(staged[file]);
    };
    const verify = payload => verifyPackage(payload,{fetchImpl});
    await stage(metadataPath,staged[metadataPath]);
    await stage('.pdf2html-skill','working marker');
    await save('inventory.json',{executionId:context.executionId,baseCommit:commit,files});
    await save('edition-plan.json',{editions});
    const pdfPath = readers.en.pdf;
    const pdfBytes = await fs.readFile('package/'+pdfPath);
    const pdfEntry = files.find(item=>item.path === pdfPath);
    const writePdf = async bytes => {
      await fs.writeFile('package/'+pdfPath,bytes);
      Object.assign(pdfEntry,{sha256:digest(bytes),size:bytes.length});
      await save('inventory.json',{executionId:context.executionId,baseCommit:commit,files});
    };
    await writePdf(Buffer.from('Not a PDF'));
    await assert.rejects(verify({...input,finalize:false,requirePdf:true}), /Invalid download PDF for en/);
    await writePdf(pdfBytes);
    await verify({...input,finalize:false,requirePdf:true});
    await assert.rejects(verify({...input, audits:audits.slice(0, 1)}), /cover every required edition/);
    await save('edition-plan.json', {editions:editions.slice(0, 1)});
    await assert.rejects(verify({...input, audits:audits.slice(0, 1)}), /Plan must cover|plan must cover/);
    await save('edition-plan.json', {editions});
    const receipt = JSON.parse(await fs.readFile(editions[0].pdfExport));
    await save(editions[0].pdfExport,{...receipt,sourceSha256:'0'.repeat(64)});
    await assert.rejects(verify({...input,audits}),/PDF evidence does not match/);
    await save(editions[0].pdfExport,{...receipt,coverSha256:'0'.repeat(64)});
    await assert.rejects(verify({...input,audits}),/PDF evidence does not match/);
    await save(editions[0].pdfExport,{...receipt,inputsSha256:'0'.repeat(64)});
    await assert.rejects(verify({...input,audits}),/rendering assets/);
    await save(editions[0].pdfExport,receipt);
    const approved = await verify({...input, audits});
    assert.equal(approved.audit.scope, 'edition_layout_regression');
    const verified = JSON.parse(await fs.readFile(approved.approval.inventory));
    assert.deepEqual(verified.files.map(entry => entry.path), [bookDirectory+'/en.html',readers.en.pdf,bookDirectory+'/ro.html',readers.ro.pdf,cover,'collection.json',
      bookDirectory+'/book.json']);
    const validation = JSON.parse(await fs.readFile(approved.approval.validation));
    assert.deepEqual(validation.reports.map(report => report.language), ['en', 'ro']);
    assert.equal(validation.inventorySha256, digest(await fs.readFile(approved.approval.inventory)));
    await assert.rejects(publishPackage(() => assert.fail('unexpected remote call'),
      {...input, ...approved.approval, catalogue:'https://github.com/example/other/blob/main/collection.json'}), /destination differs/);
    await fs.appendFile(editions[1].changesPath, '\n');
    await assert.rejects(verify({...input, audits}), /pinned baseline and change plan for ro/);
    await fs.appendFile(approved.approval.inventory, '\n');
    await assert.rejects(publishPackage(() => assert.fail('unexpected remote call'), {...input, ...approved.approval}), /differs from the final validation/);
  } finally {
    process.env.PATH = previousPath;
  }
}));

test('editorial, review and final validation preserve the pinned source and accepted output receipt', async () => inRun(async () => {
  const pinned={...context,editorialSource:{path:'tasks/task-one/sources/book.html',sha256:'a'.repeat(64),language:'en'},editorialResults:{summary:{output:'tasks/task-one/editorial/comprehensive-summary.html',sha256:'b'.repeat(64)}}};
  for (const step of ['resume-book','process-content','translate-resources','review-correct','validate-final']) {
    const saved=await writeHandoff({step,directory:'tasks/task-one',context:pinned});
    const actual=JSON.parse(await fs.readFile(saved.path));
    assert.equal(actual.step,step);assert.deepEqual(actual.context,pinned);
  }
}));

test('many direct editions keep their accepted evidence in separate files', async () => inRun(async () => {
  const directory = 'tasks/task-one';
  const languages = ['en','ro','fr','de','es','it','pl','pt'];
  const manuscriptEditions = Object.fromEntries(languages.map((language, index) => [language, {
    language, path:`${directory}/sources/${language}/index.html`, sha256:String(index).repeat(64),
    referencePdf:`${directory}/sources/${language}/book.pdf`, referencePdfSha256:'e'.repeat(64),
  }]));
  const pinned = {...context, editorialSource:manuscriptEditions.en, manuscriptEditions};
  const roles = ['comprehensive-summary','relevant-keywords','marketing-summary','short-description'];
  const manuscriptEditorial = Object.fromEntries(languages.map(language => [language, {
    editorialResults:Object.fromEntries(roles.map(role => [role, {
      output:`${directory}/editorial/${language}/${role}.html`, outputSha256:'a'.repeat(64),
      sourcePath:manuscriptEditions[language].path, sourceSha256:manuscriptEditions[language].sha256,
      job:`${directory}/editorial-jobs/${language}/${role}`,
      receipt:`${directory}/editorial/${language}/${role}.json`, receiptSha256:'b'.repeat(64),
      parameters:{language, editorialRequirements:'detail '.repeat(40)},
    }])),
  }]));
  const saved = await writeHandoff({directory, step:'short-description', context:{...pinned, manuscriptEditorial}});
  const read = async () => JSON.parse(await fs.readFile(saved.path)).context;
  const first = await read();
  assert.deepEqual(Object.keys(first.manuscriptEditorial.ro).sort(),['path','sha256']);
  assert.deepEqual(await readManuscriptEditorial(first,directory,'ro'), manuscriptEditorial.ro);
  const addition = {output:'updated Romanian summary'};
  await writeHandoff({directory, step:'short-description', context:{...pinned, manuscriptEditorial:{
    ro:{editorialResults:{'comprehensive-summary':addition}},
  }}});
  const revised = await read();
  assert.deepEqual(revised.manuscriptEditorial.en, first.manuscriptEditorial.en);
  assert.deepEqual(await readManuscriptEditorial(revised,directory,'ro'), {editorialResults:{
    ...manuscriptEditorial.ro.editorialResults, 'comprehensive-summary':addition,
  }});
  await fs.appendFile(revised.manuscriptEditorial.ro.path, '\n');
  await assert.rejects(readManuscriptEditorial(revised,directory,'ro'), /Editorial evidence changed for ro/);
}));

test('each published manuscript edition requires its own pinned PDF and reader audit', {skip: process.platform !== 'linux'}, async () => inRun(async root => {
  const previousPath = process.env.PATH;
  const directory = 'tasks/task-one';
  const packageRoot = directory + '/package';
  const bookDirectory = 'books/current';
  const save = (file, value) => fs.writeFile(file, JSON.stringify(value));
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const editions = {};
  const manuscriptEditions = {};
  const sourceAudits = {};
  const audits = [];
  const files = [];
  const stage = async (file, content) => {
    await fs.writeFile(packageRoot + '/' + file, content);
    files.push({path:file, size:Buffer.byteLength(content), sha256:digest(content)});
  };
  try {
    await fs.mkdir('bin');
    await fs.writeFile('bin/git', `#!${process.execPath}\nprocess.stdout.write('${'a'.repeat(40)}\\trefs/heads/main\\n');\n`, {mode: 0o700});
    process.env.PATH = path.join(root, 'bin') + path.delimiter + previousPath;
    for (const language of ['en', 'ro']) {
      const sourceDir = directory + '/sources/' + language;
      const validationDir = directory + '/validation/' + language;
      const reader = bookDirectory + '/' + language + '.html';
      const html = '<link rel="stylesheet" href="' + language + '.css"><main>' + language + '</main>';
      const pdf = '%PDF-1.7 fixture ' + language;
      const source = sourceDir + '/source.html';
      const referencePdf = sourceDir + '/source.pdf';
      await fs.mkdir(sourceDir, {recursive: true});
      await fs.mkdir(validationDir, {recursive: true});
      await fs.mkdir(packageRoot + '/' + bookDirectory, {recursive: true});
      await fs.writeFile(source, html);
      await fs.writeFile(referencePdf, pdf);
      const book = bookDirectory + '/' + language + '-book.html';
      const shortContent = bookDirectory + '/' + language + '-summary.html';
      await stage(reader, html);
      await stage(book, '<main>Book</main>');
      await stage(shortContent, '<meta name="summary-generator" content="comprehensivesummary-skill">');
      const download = bookDirectory + '/' + language + '.pdf';
      await stage(download, pdf);
      editions[language] = {fullContent:reader, book, shortContent,pdf:download};
      manuscriptEditions[language] = {language, path: source, sha256: digest(html), referencePdf, referencePdfSha256: digest(pdf)};
      const candidate = path.join(root, packageRoot, reader);
      const report = validationDir + '/report.json';
      const result = {status:'passed', scope:'layout_and_structure', autoCorrect:false, findings:[], documents:[{file:candidate}]};
      await save(report, result);
      await save(validationDir + '/job.json', {result, inputs:[
        {file:candidate, sha256:digest(html)}, {file:path.join(root, referencePdf), sha256:digest(pdf)}
      ]});
      audits.push({language, report});
      const early = directory + '/validation/source-layout/' + language;
      await fs.mkdir(early, {recursive:true});
      const earlyReport = early + '/report.json';
      const sourceDocument = path.join(root, source);
      const earlyResult = {...result, documents:[{file: sourceDocument}]};
      const job = early + '/job.json';
      const style = 'p { color: green }';
      const styleFile = sourceDir + '/' + language + '.css';
      await fs.writeFile(styleFile, style);
      await stage(bookDirectory + '/' + language + '.css', style);
      await save(earlyReport, earlyResult);
      await save(job, {result:earlyResult, inputs:[
        {file:sourceDocument, sha256:digest(html)}, {file:path.join(root, referencePdf), sha256:digest(pdf)},
        {file:path.join(root, styleFile), sha256:digest(style)},
      ]});
      sourceAudits[language] = {path:earlyReport, sha256:digest(await fs.readFile(earlyReport)), jobSha256:digest(await fs.readFile(job))};
    }
    const {language, path: source, sha256} = manuscriptEditions.en;
    await writeHandoff({step:'prepare-manuscript', directory, context:{
      ...context, editorialSource:{language, path:source, sha256}, manuscriptEditions, sourceAudits
    }});
    await save(directory + '/run-state/claimed.json', {task:{...context, type:'scriptahub.manuscript'}});
    await saveDestination(directory,2,null);
    await assert.rejects(writeHandoff({step:'review-correct', directory, context:{
      ...context, manuscriptEditions:{...manuscriptEditions, ro:{...manuscriptEditions.ro, referencePdfSha256:'0'.repeat(64)}}
    }}), /Manuscript editions are pinned/);
    const aboutBook = {en:['English edition'], ro:['Ediție în română']};
    const staged = schemaPackage(bookDirectory,{editions,aboutBook,keywordIds:[],keywords:emptyKeywords},files);
    for (const [file,bytes] of Object.entries(staged)) await stage(file,bytes);
    const inventory = directory + '/inventory.json';
    await save(inventory, {executionId:context.executionId, baseCommit:null, files});
    const input = {...context, directory, packageRoot, inventory, finalize:true,
      catalogue:'https://github.com/example/books/blob/main/collection.json', branch:'main'};
    const draft = await verifyPackage({...input,finalize:false,prepareOnly:true});
    assert.equal(draft.draftOnly, true);
    assert.equal(draft.approval, undefined);
    await assert.rejects(verifyPackage({...input, audits:[audits[0]]}), /cover every required edition/);
    await assert.rejects(verifyPackage({...input, audits:[audits[0], {...audits[1], report:audits[0].report}]}),
      /does not cover the published source edition: ro/);
    assert.ok((await verifyPackage({...input, audits})).approval);
    const earlyAudits = Object.entries(sourceAudits).map(([language, reference]) => ({language, report:reference.path}));
    assert.ok((await verifyPackage({...input, audits:earlyAudits})).approval);
    const changedStyle = 'p { color: orange }';
    await fs.writeFile(packageRoot + '/' + bookDirectory + '/ro.css', changedStyle);
    Object.assign(files.find(file => file.path === bookDirectory + '/ro.css'), {size:Buffer.byteLength(changedStyle), sha256:digest(changedStyle)});
    await save(inventory, {executionId:context.executionId, baseCommit:null, files});
    await assert.rejects(verifyPackage({...input,audits:earlyAudits}),/draft inventory changed/);
    await verifyPackage({...input,finalize:false});
    await assert.rejects(verifyPackage({...input, audits:earlyAudits}), /resources changed for ro/);
    assert.ok((await verifyPackage({...input, audits:[earlyAudits[0], audits[1]]})).approval);
    const downloadPath = editions.ro.pdf;
    const mismatchedPdf = '%PDF-1.7 another file';
    await fs.writeFile(packageRoot + '/' + downloadPath, mismatchedPdf);
    Object.assign(files.find(file => file.path === downloadPath),
      {size:Buffer.byteLength(mismatchedPdf), sha256:digest(mismatchedPdf)});
    const rebuilt = schemaPackage(bookDirectory,{editions,aboutBook,keywordIds:[],keywords:emptyKeywords},files);
    for (const [file,bytes] of Object.entries(rebuilt)) {
      await fs.writeFile(packageRoot + '/' + file, bytes);
      Object.assign(files.find(entry => entry.path === file), {size:Buffer.byteLength(bytes),sha256:digest(bytes)});
    }
    await save(inventory, {executionId:context.executionId,baseCommit:null,files});
    await verifyPackage({...input,finalize:false,prepareOnly:true});
    await assert.rejects(verifyPackage({...input,audits}), /Download PDF differs from the verified manuscript PDF for ro/);
    await fs.appendFile(manuscriptEditions.ro.referencePdf, 'changed');
    await assert.rejects(verifyPackage({...input, audits}), /Pinned manuscript source changed for ro/);
  } finally {
    process.env.PATH = previousPath;
  }
}));

test('a pinned editorial source survives a partial handoff and cannot be replaced', async () => inRun(async () => {
  const editorialSource={path:'tasks/task-one/sources/book.html',sha256:'a'.repeat(64),language:'en'};
  await writeHandoff({step:'process-content',directory:'tasks/task-one',context:{...context,editorialSource}});
  const saved=await writeHandoff({step:'review-correct',directory:'tasks/task-one',context});
  assert.deepEqual(JSON.parse(await fs.readFile(saved.path)).context.editorialSource,editorialSource);
  for (const change of [{path:'tasks/task-one/editorial/comprehensive-summary.html'},{sha256:'b'.repeat(64)},{language:'ro'}]) {
    await assert.rejects(writeHandoff({step:'review-correct',directory:'tasks/task-one',context:{...context,editorialSource:{...editorialSource,...change}}}),/source is pinned/);
    assert.deepEqual(JSON.parse(await fs.readFile(saved.path)).context.editorialSource,editorialSource);
  }
}));

test('translated readers share their original stylesheet and fonts inside the published book',
  {skip:process.platform!=='linux'}, async () => inRun(async () => {
  const directory = 'tasks/task-one';
  const pkg = directory + '/package';
  const bookDir = 'books/example';
  const book = pkg + '/' + bookDir;
  const languages = ['en','ro','es'];
  const write = async (name, bytes) => {
    await fs.mkdir(path.dirname(name), {recursive:true});
    await fs.writeFile(name, bytes);
    return {path:name,sha256:hash(bytes)};
  };
  await write(directory+'/run-state/claimed.json', JSON.stringify({
    taskDirectory:directory,
    task:{...context,type:'scriptahub.book-proposal',values:{coverMode:'generate'}}
  }));
  await saveDestination(directory,2,null);
  const metadata = {title:{en:'Example'},editions:Object.fromEntries(languages.map(lang=>[lang,{book:lang+'/book.html'}]))};
  for (const [file, bytes] of Object.entries(schemaPackage(bookDir,metadata,[]))) await write(pkg+'/'+file, bytes);

  const css = '@import "fonts.css"; p {font-family:Book,serif}';
  const fonts = String.raw`@font-face {font-family:Book;src:u\72l(fonts/edition.woff2)}`;
  const assets = [
    await write(directory+'/sources/assets/book.css',css),
    await write(directory+'/sources/assets/fonts.css',fonts),
    await write(directory+'/sources/assets/fonts/edition.woff2','font fixture'),
  ];
  const summary = '<meta name="summary-generator" content="comprehensivesummary-skill"><p>Summary</p>';
  const full = href => '<link rel="stylesheet" href="'+href+'"><main>Text of the book</main>';
  const editions = {
    en:{fullContent:await write(directory+'/sources/generated.html',full('assets/book.css')),
      comprehensiveSummary:await write(directory+'/editorial/comprehensive-summary.html',summary)}
  };
  for (const lang of ['ro','es']) {
    editions[lang] = {
      fullContent:await write(directory+'/translations/'+lang+'/full.html',full('../../sources/assets/book.css')),
      comprehensiveSummary:await write(directory+'/translations/'+lang+'/summary.html',summary)
    };
  }
  const original = {...editions.en.fullContent,language:'en'};
  const baseline = await write(directory+'/sources/layout-baseline.html',full('assets/book.css'));
  const evidenceFile = artifact => ({file:path.resolve(artifact.path),sha256:artifact.sha256});
  const audit = await write(directory+'/validation/source-layout/en/source/report.json',JSON.stringify({
    scope:'edition_layout_regression',status:'passed',autoCorrect:false,
    findings:[],existingFindings:0,errorFindings:0,approvedChanges:0,
    baseline:evidenceFile(baseline),candidate:evidenceFile(original),
    generatedHtml:{resources:assets.map(evidenceFile)},inputs:[original,baseline,...assets].map(evidenceFile)
  }));
  const handoffPath = directory+'/run-state/handoff.json';
  const handoff = JSON.parse(await fs.readFile(handoffPath,'utf8'));
  Object.assign(handoff.context,{sourceKind:'generated',editorialSource:original,sourceAudits:{en:audit}});
  await write(handoffPath,JSON.stringify(handoff));

  const input = {directory,executionId:context.executionId,collectionPath:'collection.json',editions};
  const cli = fileURLToPath(new URL('../scripts/run.mjs',import.meta.url));
  const stage = () => {
    const result = spawnSync(process.execPath,[cli,'stage-book-readers'],{input:JSON.stringify(input),encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const staged = stage();
  assert.equal(staged.fileCount,9, 'the three assets should each appear once across all editions');
  assert.deepEqual(stage(),staged);
  const cssPath = 'reader/sources/assets/book.css';
  for (const lang of languages) {
    const file = staged.editions[lang].fullContent;
    const href = (await fs.readFile(book+'/'+file,'utf8')).match(/href="([^"]+)"/)[1];
    assert.equal(path.posix.join(path.posix.dirname(file),href), cssPath);
    assert.equal(hash(await fs.readFile(book+'/'+file)),editions[lang].fullContent.sha256);
    assert.equal(hash(await fs.readFile(editions[lang].fullContent.path)),editions[lang].fullContent.sha256);
    await write(book+'/'+lang+'/cover.svg','<svg xmlns="http://www.w3.org/2000/svg"><title>Example</title></svg>');
  }
  assert.equal(await fs.readFile(book+'/'+cssPath,'utf8'),css);
  assert.equal(await fs.readFile(book+'/reader/sources/assets/fonts/edition.woff2','utf8'),'font fixture');
  const reading = {
    ...input,editions:Object.fromEntries(languages.map(lang => [lang, {
      ...staged.editions[lang],shortDescription:'Short description',aboutBook:['Presentation'],cover:lang+'/cover.svg'
    }]))
  };
  await prepareReadingRoutes(reading);
  const document = JSON.parse(await fs.readFile(book+'/book.json','utf8'));
  for (const lang of languages) assert.equal(document.metadata.editions[lang].fullContent,staged.editions[lang].fullContent);
  assert.deepEqual(Object.keys(document.resources).filter(name=>name.endsWith('.woff2')),
    ['reader/sources/assets/fonts/edition.woff2']);
  assert.equal(document.resourceChecksums[bookDir+'/'+cssPath],hash(css));
}));
