import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { combineCollections } from '../catalogue-keywords.mjs';
import { LANGUAGES } from '../content-book-schema.mjs';
import { createSiteServer } from '../server.mjs';
import { shelfFor, shelfLabel } from '../site/assets/library-shelves.js';

const mount = '/base-agent-additional-server/scriptahubAgent/3002/';
const makeBook = index => {
  const id = 'bk-dacian-' + index;
  const directory = 'books/' + id;
  return { id, directory, title: { en: 'Dacian city ' + index, ro: 'Cetate dacică ' + index },
    subtitle: {}, shortDescription: { ro: 'Istorie și arheologie' }, aboutBook: { ro: ['Editorial text for the book page'] },
    group: 'history', category: 'History', contentFormat: 2, keywordIds: ['history'],
    keywords: Object.fromEntries(Object.keys(LANGUAGES).map(code => [code, [code === 'ro' ? 'Istorie' : 'History']])),
    editions: { en: { book: directory + '/en/book.html', fullContent: directory + '/en/full.html' } } };
};

test('books without a group use genre and category to choose a shelf', () => {
  const fixtures = [
    [{ category: 'Fiction', genre: 'Science fiction' }, 'science-fiction'],
    [{ category: 'Science-Fiction' }, 'science-fiction'],
    [{ category: 'Fiction' }, 'literary-fiction'],
    [{ category: 'Literature', genre: 'Literary classics' }, 'classics'],
    [{ category: 'Literary criticism' }, 'literary-guides'],
    [{ category: 'Philosophy' }, 'philosophy'],
    [{ category: 'Society & Institutions' }, 'society'],
    [{ category: 'Politics' }, 'politics'],
    [{ category: 'Political science' }, 'politics'],
    [{ group: 'fiction', category: 'Fiction', genre: 'Science fiction' }, 'science-fiction'],
    [{ category: 'History' }, 'history'],
    [{ category: 'Economics' }, 'economy'],
    [{ category: 'Science & Research', group: '' }, 'science-learning'],
    [{ category: 'AI Systems & Infrastructure', group: '  ' }, 'ai-technology'],
  ];
  for (const [metadata, expected] of fixtures) {
    assert.equal(shelfFor({ title: { en: 'THE GODS OF TOMORROW' }, ...metadata }), expected);
  }
  assert.equal(shelfFor({ title: { en: 'Exploring Formal Logic' } }), 'society');
  assert.equal(shelfFor({ group: 'fiction', title: { en: 'Pride and Prejudice' } }), 'literary-fiction');
  assert.equal(shelfFor({ category: shelfLabel('history', 'ro') }), 'history');
});

async function writeSnapshot(root, books, asset) {
  await mkdir(path.join(root, 'assets'), { recursive: true });
  await writeFile(path.join(root, 'collection.json'), JSON.stringify(combineCollections(books)));
  await writeFile(path.join(root, 'index.html'), '<script defer src="assets/site.js?v=old"></script>');
  await writeFile(path.join(root, 'assets/site.js'), asset);
}

test('public views use the active snapshot, return only the requested data and revalidate by version', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'scripta-catalogue-view-'));
  const current = path.join(root, 'first'), replacement = path.join(root, 'second');
  await writeSnapshot(current, Array.from({ length: 28 }, (_, index) => makeBook(index + 1)), 'window.first = true;');
  await writeSnapshot(replacement, [makeBook(99)], 'window.second = true;');
  const server = createSiteServer(current, { dataDir: root, verifyUser: () => { throw new Error('Public catalogue must not authenticate'); } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const get = (relative, options) => fetch('http://127.0.0.1:' + server.address().port + mount + relative, options);

  const first = await get('catalogue?view=home&lang=ro');
  const tag = first.headers.get('etag');
  const home = await first.json();
  assert.equal(home.books.length, 12);
  assert.match(home.next, /:12$/);
  assert.equal(home.keywords[0].label, 'Istorie');
  assert.equal(Object.keys(home.books[0].title).join(), 'ro');
  assert.equal(home.books[0].aboutBook, undefined);
  const more = await (await get(`catalogue?view=home&lang=ro&cursor=${encodeURIComponent(home.next)}`)).json();
  assert.equal(more.books.length, 12);
  assert.equal(more.keywords.length, 0);
  assert.equal(new Set([...home.books, ...more.books].map(book => book.id)).size, 24);
  assert.equal((await get('catalogue?view=home&lang=ro', { headers: { 'if-none-match': tag } })).status, 304);

  const firstPage = await (await get('catalogue?view=listing&lang=ro')).json();
  assert.equal(firstPage.total, 28);
  assert.equal(firstPage.shelves[0].books.length, 8);
  const shelfSearch = await (await get('catalogue?view=listing&lang=ro&q=biografii')).json();
  assert.equal(shelfSearch.total, 28);
  assert.equal(shelfSearch.shelves[0].id, 'history');
  const { id, next } = firstPage.shelves[0];
  const secondPage = await (await get(`catalogue?view=listing&lang=ro&shelf=${id}&cursor=${encodeURIComponent(next)}`)).json();
  assert.equal(secondPage.shelves[0].books.length, 20);
  assert.equal(secondPage.shelves[0].next, null);

  const reader = await (await get('catalogue?view=reader&directory=books/bk-dacian-1')).json();
  assert.equal(reader.book.editions.en.fullContent, 'books/bk-dacian-1/en/full.html');
  assert.equal(reader.book.shortDescription, undefined);
  const search = await (await get('catalogue?view=search&lang=ro&q=cetate+dacica+21')).json();
  assert.deepEqual(search.books.map(book => book.id), ['bk-dacian-21']);
  const firstKeyword = await (await get('catalogue?view=keyword&lang=ro&keyword=history')).json();
  const keyword = await (await get(`catalogue?view=keyword&lang=ro&keyword=history&cursor=${encodeURIComponent(firstKeyword.next)}`)).json();
  assert.equal(keyword.total, 28);
  assert.equal(keyword.books.length, 4);
  const recommend = (q = 'dacică', lang = 'ro') => get(`catalogue?${new URLSearchParams({ view: 'recommendations', lang, q })}`);
  const recommendations = await recommend();
  assert.equal(recommendations.headers.get('cache-control'), 'no-store');
  assert.equal((await recommendations.json()).results.length, 10);
  const alternateTitle = await (await recommend('Cetate dacică 21', 'en')).json();
  assert.equal(alternateTitle.results[0].book.id, 'bk-dacian-21');
  assert.deepEqual(await (await recommend('qzxqzxqzx')).json(), { results: [] });

  const entry = async () => (await (await get('index.html')).text()).match(/src="([^"]+)"/)[1];
  const firstAsset = await entry();
  assert.match(firstAsset, /site\.js\?v=[0-9a-f]{64}$/);
  assert.match((await get(firstAsset)).headers.get('cache-control'), /immutable/);

  server.setSiteRoot(replacement);
  const updated = await get('catalogue?view=home&lang=ro', { headers: { 'if-none-match': tag } });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).books[0].id, 'bk-dacian-99');
  for (const [view, cursor] of [['home', home.next], ['listing', next], ['keyword', firstKeyword.next]]) {
    const stale = await get(`catalogue?view=${view}&lang=ro&cursor=${encodeURIComponent(cursor)}`);
    assert.equal(stale.status, 409);
    assert.equal(stale.headers.get('cache-control'), 'no-store');
  }
  const fresh = await (await get('catalogue?view=listing&lang=ro')).json();
  assert.equal(fresh.shelves[0].books[0].id, 'bk-dacian-99');
  const currentAsset = await entry();
  assert.notEqual(currentAsset, firstAsset);
  assert.equal(await (await get(currentAsset)).text(), 'window.second = true;');
  const retained = await get(firstAsset);
  assert.match(retained.headers.get('cache-control'), /immutable/);
  assert.equal(await retained.text(), 'window.first = true;');

  const afterSync = await (await recommend()).json();
  assert.deepEqual(afterSync.results.map(result => result.book.id), ['bk-dacian-99']);

  const third = path.join(root, 'third');
  await writeSnapshot(third, [makeBook(100)], 'window.third = true;');
  server.setSiteRoot(third);
  const retired = await get(firstAsset);
  assert.equal(retired.status, 410);
  assert.equal(retired.headers.get('cache-control'), 'no-store');
});
