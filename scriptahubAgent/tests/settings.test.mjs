import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { loadPublicationConfig, loadSourceConfig, saveSourceConfig, assertSettingsAdmin, validateSourceConfig, settingsFile } from '../settings.mjs';
import { buildSnapshot, resolveSources } from '../sync.mjs';

test('Configure persists validated sources outside the repository and rejects broken replacements', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-config-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const configPath = path.join(root, 'defaults.json'), dataDir = path.join(root, 'data');
  const original = { schemaVersion: 1, repositories: ['https://books.example.org/default/collection.json'] };
  const previousConfig = {...original,syncIntervalSeconds:60};
  await fs.writeFile(configPath, JSON.stringify(previousConfig));
  assert.deepEqual(await loadSourceConfig({ configPath, dataDir }), original);
  const config = { schemaVersion: 1, repositories: ['https://github.com/example/books/blob/master/collection.json'] };
  const resolve = settings => resolveSources(settings, { fetchImpl: async () => new Response('{"schemaVersion":2,"bookCount":0,"books":[]}') });
  const saved = await saveSourceConfig(config, { dataDir, resolve });
  assert.equal(saved.bookCount, 0);
  assert.deepEqual(await loadSourceConfig({ configPath, dataDir }), config);
  assert.equal((await fs.stat(settingsFile(dataDir))).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await fs.readFile(configPath)), previousConfig);
  await assert.rejects(saveSourceConfig({ ...config, repositories: ['https://github.com/example/books/blob/master/collection.json','https://raw.githubusercontent.com/example/books/master/collection.json'] }, { dataDir, resolve }), /Duplicate source/);
  await assert.rejects(saveSourceConfig(config, { dataDir, resolve: async () => { throw new Error('HTTP 404'); } }), /404/);
  assert.deepEqual(await loadSourceConfig({ configPath, dataDir }), config);
  await saveSourceConfig({ ...config, repositories: [] }, { dataDir });
  assert.deepEqual((await loadSourceConfig({ configPath, dataDir })).repositories, []);
});

test('Configure requires an administrator and validates catalogue URLs', () => {
  for (const auth of [{}, { user: { roles: ['member'] } }, { agent: { principalId: 'agent:example' } }]) assert.throws(() => assertSettingsAdmin(auth), /Admin access/);
  assertSettingsAdmin({ user: { roles: ['admin'] } });
  assert.deepEqual(validateSourceConfig({ schemaVersion: 1, repositories: ['https://github.com/example/books.git'] }).repositories, ['https://github.com/example/books.git']);
  for (const repositories of [['https://github.com/example/books/tree/main'],['http://books.example.org/collection.json'],['https://user:pass@books.example.org/collection.json'],[{ url: 'https://example.org/collection.json' }]]) {
    assert.throws(() => validateSourceConfig({ schemaVersion: 1, repositories }));
  }
});

test('summary duration is not exposed or persisted as a configurable setting', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'scripta-summary-config-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const configPath=path.join(root,'defaults.json'),dataDir=path.join(root,'data');
  const base={schemaVersion:1,repositories:[]};
  await fs.writeFile(configPath,JSON.stringify({...base,summaryReadingMinutes:99}));
  assert.equal(Object.hasOwn(await loadSourceConfig({configPath,dataDir}),'summaryReadingMinutes'),false);
  await saveSourceConfig({...base,summaryReadingMinutes:7},{dataDir});
  assert.equal(Object.hasOwn(JSON.parse(await fs.readFile(settingsFile(dataDir))),'summaryReadingMinutes'),false);
  const tools=JSON.parse(await fs.readFile(new URL('../mcp-config.json',import.meta.url),'utf8')).tools;
  const schema=tools.find(tool=>tool.name==='scriptahub_config_set').inputSchema;
  assert.equal(Object.hasOwn(schema.properties,'summaryReadingMinutes'),false);
  assert.equal(schema.additionalProperties,false);
});

test('editorial configuration does not invalidate the public catalogue snapshot', async () => {
  const {snapshotFingerprint}=await import('../sync.mjs');
  const config={schemaVersion:1,repositories:[]};
  assert.equal(await snapshotFingerprint({...config,summaryReadingMinutes:10}),await snapshotFingerprint({...config,summaryReadingMinutes:15}));
});

test('catalogue settings contain no Git credentials', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(),'scripta-settings-robot-publication-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const config={schemaVersion:1,repositories:[]};
  const saved=await saveSourceConfig({...config,publication:{authorName:'Unused'}},{dataDir});
  assert.deepEqual(saved.settings,config);
  assert.deepEqual(await loadSourceConfig({dataDir}),config);
  await assert.rejects(fs.access(path.join(dataDir,'private/publication')),{code:'ENOENT'});
});

test('publication uses the catalogue already resolved for a configured repository', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-repository-config-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const repository = 'https://github.com/example/books';
  const config = { schemaVersion: 1, repositories: [repository] };
  const resolve = settings => resolveSources(settings, {
    fetchImpl: async url => new URL(url).hostname === 'api.github.com'
      ? Response.json({ default_branch: 'main' })
      : Response.json({ schemaVersion: 2, bookCount: 0, books: [] }),
  });
  await saveSourceConfig(config, { dataDir, resolve });
  assert.deepEqual(await loadSourceConfig({ dataDir }), config);
  await assert.rejects(loadPublicationConfig({ dataDir }), { status: 503 });
  const resolved = await resolve(config);
  await buildSnapshot({ dataDir, config, resolved });
  assert.deepEqual((await loadPublicationConfig({ dataDir })).repositories,
    ['https://raw.githubusercontent.com/example/books/main/collection.json']);
  // The effective configuration includes only sources resolved in the active snapshot.
  const broken = 'https://github.com/example/obsolete';
  const unavailable = 'https://unavailable.example.org/collection.json';
  await fs.writeFile(settingsFile(dataDir),JSON.stringify({...config,repositories:[broken,repository,unavailable]}));
  assert.deepEqual((await loadPublicationConfig({ dataDir })).repositories,
    ['https://raw.githubusercontent.com/example/books/main/collection.json']);
  await saveSourceConfig({ ...config, repositories: [] }, { dataDir, resolve });
  assert.deepEqual((await loadPublicationConfig({ dataDir })).repositories, []);
});
