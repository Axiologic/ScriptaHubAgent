import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { activeSite, buildSnapshot, combineCollections, resolveSources, safeRelative, sourceState } from '../sync.mjs';
import { createSiteServer } from '../server.mjs';

const codes = ['en', 'fr', 'de', 'es', 'pt', 'it', 'ro', 'pl'];

async function fixture(root, id) {
  const docs = path.join(root,'docs'), directory = `books/${id}`, contentDirectory = 'books/example';
  const book = {id, directory, title:{en:'Example'}, editions:{en:{book:'en/book.html',fullContent:'en/full.html'}},
    keywordIds:['term:a'],keywords:Object.fromEntries(codes.map(code=>[code,['Example keyword']]))};
  const document = {schemaVersion:2,id,contentDirectory,metadata:book,history:{bookId:id,editions:[]},
    resources:Object.fromEntries(['en/full.html','en/assets/figure.svg','en/book.pdf','outage.pdf'].map(name=>[name,contentDirectory+'/'+name]))};
  const bytes = JSON.stringify(document);
  await fs.mkdir(path.join(docs,contentDirectory,'en','assets'),{recursive:true});
  await fs.writeFile(path.join(docs,contentDirectory,'book.json'),bytes);
  await fs.writeFile(path.join(docs,contentDirectory,'en','full.html'),'<h1>Example</h1>');
  await fs.writeFile(path.join(docs,'collection.json'),JSON.stringify({schemaVersion:2,bookCount:1,
    books:[{id,path:contentDirectory+'/book.json',sha256:crypto.createHash('sha256').update(bytes).digest('hex')}]}));
  return {docs,book,contentDirectory};
}

test('catalogue composition counts keywords across repositories and rejects duplicate identities', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'scripta-snapshot-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const one = await fixture(path.join(root,'one'),'bk-one');
  const two = await fixture(path.join(root,'two'),'bk-two');
  const config = {schemaVersion:1,repositories:['https://example.test/one/collection.json','https://example.test/two/collection.json']};
  const fetchImpl = async raw => {
    const [,source,...parts] = new URL(raw).pathname.split('/');
    return new Response(await fs.readFile(path.join(source==='one'?one.docs:two.docs,...parts)));
  };
  const resolved = await resolveSources(config,{fetchImpl});
  const dataDir = path.join(root,'data');
  const {site,bookCount} = await buildSnapshot({config,resolved,dataDir});
  assert.equal(bookCount,2);
  const index = JSON.parse(await fs.readFile(path.join(site,'collection.json')));
  assert.deepEqual(index.books.map(book=>book.directory),['books/bk-one','books/bk-two']);
  assert.equal(index.keywords.en[0].count,2);
  await assert.rejects(buildSnapshot({config,resolved:[resolved[0],resolved[0]],dataDir}),/Duplicate book ID/);
  assert.equal(await activeSite(dataDir),site);
});

test('unsafe paths and duplicate identities are refused', () => {
  assert.throws(() => safeRelative('books/../private'), /Unsafe/);
  assert.throws(() => safeRelative('/books/book'), /Unsafe/);
  const book = { id: 'bk-one', keywordIds: ['term:a'], keywords: Object.fromEntries(codes.map(code => [code, ['Alpha']])) };
  assert.equal(combineCollections([book]).bookCount, 1);
  assert.throws(() => combineCollections([{ ...book, keywords: { en: ['Alpha'] } }]), /Invalid keyword/);
});

test('catalogue URLs detect changes and normalize GitHub blob links without branch fallback', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-http-direct-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let text = JSON.stringify({schemaVersion:2,bookCount:0,books:[]});
  const urls = [];
  const fetchImpl = async url => { urls.push(String(url)); return new Response(text); };
  const url = 'https://books.example.org/published/collection.json';
  const config = { schemaVersion: 1, repositories: [url] };
  const first = await resolveSources(config, { fetchImpl });
  assert.deepEqual(urls, [url]);
  assert.equal(first[0].baseUrl, 'https://books.example.org/published/');
  text = JSON.stringify({...JSON.parse(text),revision:'updated'});
  const changed = await resolveSources(config, { fetchImpl });
  assert.notEqual(sourceState(first), sourceState(changed));
  assert.equal(sourceState(changed), sourceState(await resolveSources(config, { fetchImpl })));
  const blob = 'https://github.com/example/books/blob/master/collection.json';
  const converted = await resolveSources({ ...config, repositories: [blob] }, { fetchImpl });
  assert.equal(new URL(urls.at(-1)).pathname, '/example/books/master/collection.json');
  assert.equal(new URL(urls.at(-1)).hostname, 'raw.githubusercontent.com');
  const raw = 'https://raw.githubusercontent.com/example/books/master/collection.json';
  assert.equal(sourceState(converted), sourceState(await resolveSources({ ...config, repositories: [raw] }, { fetchImpl })));
  await assert.rejects(resolveSources({ ...config, repositories: [blob, raw] }, { fetchImpl }), /Duplicate source/);
  const nested = 'https://github.com/example/books/blob/main/published/collection.json';
  const nestedSource = await resolveSources({ ...config, repositories: [nested] }, { fetchImpl });
  assert.equal(nestedSource[0].baseUrl, 'https://raw.githubusercontent.com/example/books/main/published/');
  const repository = 'https://github.com/example/books.git';
  const fetchRepository = async value => {
    urls.push(String(value));
    return new URL(value).hostname === 'api.github.com'
      ? Response.json({ default_branch: 'master' })
      : new Response(text);
  };
  const [discovered] = await resolveSources({ ...config, repositories: [repository] }, { fetchImpl: fetchRepository });
  assert.equal(urls.at(-2), 'https://api.github.com/repos/example/books');
  assert.equal(discovered.configuredUrl, repository);
  assert.equal(discovered.source.url, raw);
  await assert.rejects(resolveSources({ ...config, repositories: [repository, blob] }, { fetchImpl: fetchRepository }), /Duplicate source/);
  const missingCatalogue = async value => new URL(value).hostname === 'api.github.com'
    ? Response.json({ default_branch: 'main' })
    : new Response(null, { status: 404 });
  await assert.rejects(resolveSources({ ...config, repositories: [repository] }, { fetchImpl: missingCatalogue }), /main\/collection.json HTTP 404/);
  await assert.rejects(resolveSources({ ...config, repositories: [{ url }] }, { fetchImpl }), /URL strings/);
  await assert.rejects(resolveSources(config, { fetchImpl: async () => new Response('Missing', { status: 404 }) }), /HTTP 404/);
});

test('a schema 1 source, a failed request and bad book metadata do not block healthy repositories', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'scripta-partial-snapshot-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const good = await fixture(root,'bk-good');
  const document = JSON.parse(await fs.readFile(path.join(good.docs,good.contentDirectory,'book.json')));
  document.metadata.keywordIds.push('term:missing');
  const broken = JSON.stringify(document);
  const sources = ['legacy','healthy','unavailable','badbook','second','duplicate'];
  const config = {schemaVersion:1,repositories:sources.map(name=>`https://${name}.example.test/collection.json`)};
  const fetchImpl = async raw => {
    const {hostname, pathname} = new URL(raw);
    if (hostname.startsWith('legacy')) return Response.json({schemaVersion:1,bookCount:0,books:[]});
    if (hostname.startsWith('unavailable')) return new Response(null,{status:503});
    if (hostname.startsWith('second')) return Response.json({schemaVersion:2,bookCount:0,books:[]});
    if (hostname.startsWith('badbook')) {
      return pathname.endsWith('book.json') ? new Response(broken) : Response.json({schemaVersion:2,bookCount:1,
        books:[{id:document.id,path:good.contentDirectory+'/book.json',sha256:crypto.createHash('sha256').update(broken).digest('hex')}]});
    }
    return new Response(await fs.readFile(path.join(good.docs,pathname)));
  };
  const skipped = [];
  const resolved = await resolveSources(config,{fetchImpl,onSkip:(source,error)=>skipped.push([source,error.message])});
  assert.deepEqual(resolved.map(entry=>entry.configuredUrl),[config.repositories[1],config.repositories[4]]);
  assert.deepEqual(skipped.map(([source])=>source),[0,2,3,5].map(index=>config.repositories[index]));
  assert.match(skipped[0][1],/schema 2/);
  assert.match(skipped[1][1],/HTTP 503/);
  assert.match(skipped[2][1],/Invalid keyword catalogue/);
  assert.match(skipped[3][1],/Duplicate book ID/);
  const {site} = await buildSnapshot({config,resolved,dataDir:root});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(site,'collection.json'))).books.map(book=>book.id),['bk-good']);
  await assert.rejects(resolveSources(config,{fetchImpl}),/schema 2/);
});

test('content-only HTTP repository is read on demand and the running site switches catalogues', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-http-content-'));
  const first = await fixture(path.join(root, 'published'), 'bk-first');
  const dataDir = path.join(root, 'data');
  const calls = [];
  const origin = http.createServer(async (req, res) => {
    calls.push({ method: req.method, path: req.url, range: req.headers.range, ifNoneMatch: req.headers['if-none-match'] });
    if (req.url.endsWith('/outage.pdf')) { res.writeHead(503); res.end(); return; }
    try {
      const filename = path.join(first.docs, decodeURIComponent(new URL(req.url, 'http://fixture').pathname));
      const body = await fs.readFile(filename);
      const etag = '"' + crypto.createHash('sha256').update(body).digest('hex') + '"';
      res.setHeader('etag', etag);
      if (req.headers['if-none-match'] === etag) { res.writeHead(304); res.end(); return; }
      if (req.headers.range === 'bytes=0-4') {
        res.writeHead(206, { 'content-range': `bytes 0-4/${body.length}`, 'accept-ranges': 'bytes' });
        res.end(body.subarray(0, 5)); return;
      }
      res.writeHead(200); res.end(req.method === 'HEAD' ? undefined : body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => origin.listen(0, '127.0.0.1', resolve));
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => origin.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const config = { schemaVersion: 1, repositories: [{ id: 'books', baseUrl: `http://127.0.0.1:${origin.address().port}/` }] };
  const resolved = await resolveSources(config, { allowLocal: true });
  assert.deepEqual(calls.map(call => call.path), ['/collection.json','/books/example/book.json']);
  const unchanged = await resolveSources(config, { allowLocal: true });
  assert.equal(sourceState(resolved), sourceState(unchanged));
  assert.match(calls.at(-1).ifNoneMatch, /^"[a-f0-9]{64}"$/);
  const snapshot = await buildSnapshot({ config, resolved, dataDir, allowLocal: true });
  assert.deepEqual(calls.map(call => call.path), ['/collection.json','/books/example/book.json','/collection.json']);
  await assert.rejects(fs.stat(path.join(snapshot.site, 'books')), /ENOENT/);
  assert.deepEqual((await fs.readdir(path.dirname(snapshot.site))).sort(), ['remote-books.json', 'site']);
  server = createSiteServer(snapshot.site);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/base-agent-additional-server/scriptahubAgent/3002/`;
  const bookUrl = new URL(`${first.book.directory}/en/book.html`, base);
  const html = await fetch(bookUrl);
  assert.equal(html.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(await html.text(), /data-reading-format="read"/);
  const readerUrl = new URL(`${first.book.directory}/en/full.html`,base);
  assert.equal(await (await fetch(readerUrl)).text(),'<h1>Example</h1>');
  assert.equal(calls.at(-1).path, '/books/example/en/full.html');
  assert.equal((await fetch(readerUrl, { method: 'HEAD' })).status, 200);
  assert.equal(calls.at(-1).method, 'HEAD');
  await fs.writeFile(path.join(first.docs, first.contentDirectory, 'en/assets/figure.svg'), '<svg></svg>');
  const image = await fetch(new URL(`${first.book.directory}/en/assets/figure.svg`, base));
  assert.equal(image.headers.get('content-type'), 'image/svg+xml');
  assert.equal(await image.text(), '<svg></svg>');
  await fs.writeFile(path.join(first.docs, first.contentDirectory, 'en/book.pdf'), '%PDF-123456789');
  const pdf = await fetch(new URL(`${first.book.directory}/en/book.pdf`, base), { headers: { range: 'bytes=0-4' } });
  assert.equal(pdf.status, 206);
  assert.equal(pdf.headers.get('content-range'), 'bytes 0-4/14');
  assert.equal(await pdf.text(), '%PDF-');
  assert.equal((await fetch(new URL(`${first.book.directory}/missing.png`, base))).status, 404);
  assert.equal((await fetch(new URL(`${first.book.directory}/outage.pdf`, base))).status, 502);
  assert.equal((await fetch(new URL('remote-books.json', base))).status, 404);
  const beforeUnknown = calls.length;
  assert.equal((await fetch(new URL('books/unknown/bk-unknown/en/book.html', base))).status, 404);
  assert.equal(calls.length, beforeUnknown);

  const second = await fixture(path.join(root, 'published'), 'bk-second');
  const updated = await resolveSources(config, { allowLocal: true });
  assert.notEqual(sourceState(resolved), sourceState(updated));
  const next = await buildSnapshot({ config, resolved: updated, dataDir, allowLocal: true });
  server.setSiteRoot(next.site);
  assert.equal((await (await fetch(new URL('collection.json', base))).json()).books[0].id, 'bk-second');
  assert.equal((await fetch(bookUrl)).status, 404);
  assert.equal(await (await fetch(new URL(`${second.book.directory}/en/full.html`, base))).text(), '<h1>Example</h1>');
  const priorSite = await activeSite(dataDir);
  await fs.writeFile(path.join(first.docs,'collection.json'),JSON.stringify({schemaVersion:1,bookCount:0,books:[]}));
  await assert.rejects(buildSnapshot({config,dataDir,allowLocal:true}),/catalogue schema 2/);
  assert.equal(await activeSite(dataDir),priorSite);
});
