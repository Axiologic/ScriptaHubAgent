import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expectedAssets, hashFile, loadInventory } from '../deployment/asset-inventory.mjs';
import { prepareAssets } from '../deployment/prepare-assets.mjs';
import { verifyAssets } from '../deployment/verify-assets.mjs';

// Modes are asserted below, so the fixtures must not depend on the developer's umask.
process.umask(0o022);
const run = promisify(execFile);
const deployment = path.join(import.meta.dirname, '../deployment');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pin = (bytes, extra = {}) => ({ bytes: bytes.length, sha256: sha(bytes), ...extra });
const NATIVE = 'skills/pdf2html/external/native';
const REVISION = 'a'.repeat(40);

// A small inventory with the same shape as the committed one. `served` maps URL -> bytes.
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-assets-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const served = new Map();
  const asset = (url, text) => { const bytes = Buffer.from(text); served.set(url, bytes); return { ...pin(bytes), url }; };
  const base = `https://models.test/${REVISION}/skills/native/`;
  const config = { schemaVersion: 1, skills: ['pdf2html'], nativeAssetSource: { repository: 'https://models.test/', revision: REVISION, path: 'skills/native/' } };
  const arm = name => { const bytes = Buffer.from(`arm ${name}`); served.set(`${base}${name}`, bytes); return pin(bytes); };
  const integrity = { version: 'fixture', files: {
    'models/layout.onnx': asset('https://models.test/layout.onnx', 'layout model'),
    'models/tableformer/decoder.onnx': asset('https://models.test/decoder.onnx', 'decoder model'),
    'models/modèle.onnx': asset('https://models.test/modele.onnx', 'unicode model'),
    'linux-arm64/docling.node': arm('linux-arm64/docling.node'),
    'linux-arm64/lib/libpdfium.so': arm('linux-arm64/lib/libpdfium.so'),
    'darwin-arm64/docling.node': { bytes: 3, sha256: 'b'.repeat(64) },
  } };
  const noticeBytes = Buffer.from('notice text');
  const notices = [
    { path: '../docling-source/LICENSE', ...pin(noticeBytes) },
    { path: 'licenses/crate-1.0/LICENSE', ...pin(noticeBytes) },
    { path: 'linux-arm64/notices/pdfium-LICENSE', ...pin(noticeBytes) },
  ];
  served.set(`${base}../docling-source/LICENSE`, noticeBytes);
  served.set(`${base}licenses/crate-1.0/LICENSE`, noticeBytes);
  served.set(`${base}linux-arm64/notices/pdfium-LICENSE`, noticeBytes);
  const sources = [{ ...asset('https://eigen.test/eigen.zip', 'eigen archive'), sha1: 'x', path: 'external/native/sources/eigen.zip' }];
  const deploymentDir = path.join(root, 'deployment'), skillsDir = path.join(root, 'skills');
  const write = async (file, value) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2)); };
  await write(path.join(deploymentDir, 'skills-runtime.json'), config);
  await write(path.join(deploymentDir, 'native-notices.json'), notices);
  await write(path.join(skillsDir, 'pdf2html/external/native/integrity.json'), integrity);
  await write(path.join(skillsDir, 'pdf2html/external/native/sources/sources.json'), sources);
  return { root, served, config, integrity, notices, sources, deploymentDir, skillsDir, write,
    runtime: path.join(root, 'assets/runtime'), build: path.join(root, 'assets/native-build'),
    inventory: platform => ({ config, notices, integrity, sources, platform }) };
}

// Serves the fixture URLs with a call counter. `plan` can override a response per URL and call.
function server(f, plan = () => undefined) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(url);
    const override = plan(url, calls.filter(call => call === url).length);
    if (override) return override instanceof Error ? Promise.reject(override) : override;
    if (!f.served.has(url)) return new Response('not found', { status: 404 });
    assert.ok(init.signal instanceof AbortSignal, 'every download carries a timeout');
    return new Response(f.served.get(url));
  };
  return { fetch, calls };
}

const prepare = (f, platform, options = {}) => prepareAssets({ skillsDir: f.skillsDir, runtimeRoot: f.runtime, platform, deploymentDir: f.deploymentDir, retryDelayMs: 0, ...options });
const verify = (f, platform, options = {}) => verifyAssets({ skillsDir: f.skillsDir, runtimeRoot: f.runtime, nativeBuildRoot: f.build, platform, deploymentDir: f.deploymentDir, ...options });

async function x64Build(f, { revision = REVISION } = {}) {
  const files = {};
  for (const name of ['docling.node', 'lib/libpdfium.so']) {
    const bytes = Buffer.from(`compiled ${name}`);
    await f.write(path.join(f.build, 'linux-x64', name), bytes);
    files[name] = pin(bytes);
  }
  await f.write(path.join(f.build, 'linux-x64/notices/docling-LICENSE'), 'notice');
  await f.write(path.join(f.build, 'receipt.json'), { platform: 'linux-x64', sourceRevision: revision, files });
}

test('the expected asset set is built per platform from the committed inventories', async t => {
  const f = await fixture(t);
  const arm = expectedAssets(f.inventory('linux-arm64'));
  const x64 = expectedAssets(f.inventory('linux-x64'));
  assert.ok(arm.has(`${NATIVE}/linux-arm64/docling.node`) && arm.has(`${NATIVE}/linux-arm64/lib/libpdfium.so`));
  assert.ok(![...x64.keys()].some(name => name.includes('/linux-arm64/docling.node') || name.includes('darwin')), 'amd64 natives come from the build stage, never from the inventory');
  assert.equal(arm.get(`${NATIVE}/linux-arm64/docling.node`).url, `https://models.test/${REVISION}/skills/native/linux-arm64/docling.node`);
  assert.equal(arm.get(`${NATIVE}/models/layout.onnx`).url, 'https://models.test/layout.onnx');
  assert.ok(arm.has('skills/pdf2html/external/docling-source/LICENSE'), 'the ../docling-source notice resolves inside the runtime root');
  assert.ok(arm.has(`${NATIVE}/licenses/crate-1.0/LICENSE`) && arm.has(`${NATIVE}/sources/eigen.zip`));
});

test('platforms other than linux-x64 and linux-arm64 are refused', async t => {
  const f = await fixture(t);
  for (const platform of ['darwin-arm64', 'linux-riscv64']) {
    assert.throws(() => expectedAssets(f.inventory(platform)), /Unsupported asset platform/);
    const common = ['--skills', f.skillsDir, '--runtime', f.runtime, '--platform', platform];
    await assert.rejects(run(process.execPath, [path.join(deployment, 'verify-assets.mjs'), ...common, '--native-build', f.build]),
      error => error.code === 1 && /Unsupported asset platform/.test(error.stderr));
    await assert.rejects(run(process.execPath, [path.join(deployment, 'prepare-assets.mjs'), ...common]),
      error => error.code === 1 && /Unsupported asset platform/.test(error.stderr));
  }
});

test('inventory validation refuses empty files, bad hashes, plain URLs, duplicates and unsafe paths', async t => {
  const f = await fixture(t);
  const build = change => { const copy = structuredClone({ config: f.config, notices: f.notices, integrity: f.integrity, sources: f.sources, platform: 'linux-arm64' }); change(copy); return copy; };
  assert.throws(() => expectedAssets(build(i => { i.integrity.files['models/layout.onnx'].bytes = 0; })), /Invalid asset inventory entry/);
  assert.throws(() => expectedAssets(build(i => { i.integrity.files['models/layout.onnx'].sha256 = 'abc'; })), /Invalid asset inventory entry/);
  assert.throws(() => expectedAssets(build(i => { i.integrity.files['models/layout.onnx'].url = 'http://plain.test/x'; })), /Invalid asset inventory entry/);
  assert.throws(() => expectedAssets(build(i => { i.sources.push({ ...i.sources[0] }); })), /Duplicate asset path/);
  assert.throws(() => expectedAssets(build(i => { i.sources.push({ ...i.sources[0], path: `${i.sources[0].path}/inner` }); })), /Duplicate asset path/);
  // Notices may step out of native/ into the sibling docling-source, never out of external/.
  assert.ok(expectedAssets(build(() => {})).has('skills/pdf2html/external/docling-source/LICENSE'));
  assert.throws(() => expectedAssets(build(i => { i.notices[0].path = '../../etc/x'; })), /Invalid asset path/);
  assert.throws(() => expectedAssets(build(i => { i.notices[0].path = '../../../etc/x'; })), /Invalid asset path/);
  assert.throws(() => expectedAssets(build(i => { i.notices[0].path = '/etc/x'; })), /Invalid asset path/);
  assert.throws(() => expectedAssets(build(i => { i.sources[0].path = 'external/native/../../../x'; })), /Invalid asset path/);
  assert.throws(() => expectedAssets(build(i => { i.sources[0].path = 'external/runtime/x.zip'; })), /Invalid asset path/);
  assert.throws(() => expectedAssets(build(i => { i.integrity.files['models/../../x'] = i.integrity.files['models/layout.onnx']; })), /Invalid asset path/);
});

test('hashFile streams the file and reports its size and SHA-256', async t => {
  const f = await fixture(t);
  const file = path.join(f.root, 'blob');
  const bytes = Buffer.alloc(3 * 1024 * 1024 + 17, 7);
  await fs.writeFile(file, bytes);
  assert.deepEqual(await hashFile(file), pin(bytes));
});

test('prepare downloads each missing file once, verifies it, and is idempotent', async t => {
  const f = await fixture(t);
  const first = server(f);
  const result = await prepare(f, 'linux-arm64', { fetch: first.fetch });
  const expected = expectedAssets(f.inventory('linux-arm64'));
  const remote = [...expected.values()].filter(entry => entry.url).length;
  assert.deepEqual(result, { kept: 0, downloaded: remote });
  assert.equal(first.calls.length, remote);
  assert.deepEqual(await verify(f, 'linux-arm64', { exact: true }), { files: expected.size, bytes: [...expected.values()].reduce((sum, entry) => sum + entry.bytes, 0) });
  assert.equal(await fs.readFile(path.join(f.runtime, `${NATIVE}/models/modèle.onnx`), 'utf8'), 'unicode model', 'a unicode path is written and verified');
  const second = server(f, () => new Error('no network on the second run'));
  assert.deepEqual(await prepare(f, 'linux-arm64', { fetch: second.fetch }), { kept: expected.size, downloaded: 0 });
  assert.equal(second.calls.length, 0);
  assert.deepEqual((await fs.readdir(path.join(f.runtime, NATIVE, 'models'))).filter(name => name.endsWith('.partial')), []);
});

test('prepare keeps valid files, replaces damaged ones and refuses a link or a directory in the way', async t => {
  const f = await fixture(t);
  await prepare(f, 'linux-arm64', { fetch: server(f).fetch });
  const model = path.join(f.runtime, NATIVE, 'models/layout.onnx');
  await fs.writeFile(model, 'tampered');
  const repair = server(f);
  assert.deepEqual(await prepare(f, 'linux-arm64', { fetch: repair.fetch }), { kept: expectedAssets(f.inventory('linux-arm64')).size - 1, downloaded: 1 });
  assert.deepEqual(repair.calls, ['https://models.test/layout.onnx']);
  await fs.rm(model);
  await fs.symlink('/etc/hostname', model);
  await assert.rejects(prepare(f, 'linux-arm64', { fetch: server(f).fetch }), /Asset symlink refused: skills\/pdf2html\/external\/native\/models\/layout\.onnx/);
  await fs.rm(model);
  await fs.mkdir(model);
  await assert.rejects(prepare(f, 'linux-arm64', { fetch: server(f).fetch }), /Unexpected asset: skills\/pdf2html\/external\/native\/models\/layout\.onnx/);
});

test('a checksum mismatch, a truncated or an oversized body is refused once and leaves no partial file', async t => {
  for (const [label, body] of [['different bytes', 'LAYOUT MODEL'], ['truncated', 'layout'], ['oversized', 'layout model plus more']]) {
    const f = await fixture(t);
    const s = server(f, (url, call) => url === 'https://models.test/layout.onnx' ? new Response(body) : undefined);
    await assert.rejects(prepare(f, 'linux-arm64', { fetch: s.fetch }), /Asset checksum mismatch: skills\/pdf2html\/external\/native\/models\/layout\.onnx/, label);
    assert.equal(s.calls.filter(url => url === 'https://models.test/layout.onnx').length, 1, `${label} is never retried`);
    const leftovers = (await fs.readdir(path.join(f.runtime, NATIVE, 'models'), { recursive: true })).filter(name => name.includes('layout'));
    assert.deepEqual(leftovers, [], `${label} leaves nothing behind`);
  }
});

test('an HTTP error is final; a network fault is retried up to three attempts, also in mid-stream', async t => {
  let f = await fixture(t);
  let s = server(f, url => url === 'https://models.test/layout.onnx' ? new Response('gone', { status: 404 }) : undefined);
  await assert.rejects(prepare(f, 'linux-arm64', { fetch: s.fetch }), /Asset download failed \(404\): skills\/pdf2html\/external\/native\/models\/layout\.onnx/);
  assert.equal(s.calls.filter(url => url === 'https://models.test/layout.onnx').length, 1);

  f = await fixture(t);
  const broken = () => new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('lay')); controller.error(new Error('connection reset')); } }));
  s = server(f, (url, call) => url === 'https://models.test/layout.onnx' && call === 1 ? new TypeError('fetch failed') : url === 'https://models.test/layout.onnx' && call === 2 ? broken() : undefined);
  await prepare(f, 'linux-arm64', { fetch: s.fetch });
  assert.equal(s.calls.filter(url => url === 'https://models.test/layout.onnx').length, 3);
  assert.equal(await fs.readFile(path.join(f.runtime, NATIVE, 'models/layout.onnx'), 'utf8'), 'layout model');
  assert.deepEqual((await fs.readdir(path.join(f.runtime, NATIVE, 'models'))).filter(name => name.endsWith('.partial')), []);

  f = await fixture(t);
  s = server(f, url => url === 'https://models.test/layout.onnx' ? new TypeError('fetch failed') : undefined);
  await assert.rejects(prepare(f, 'linux-arm64', { fetch: s.fetch }), /Asset download failed \(.*\): skills\/pdf2html\/external\/native\/models\/layout\.onnx/);
  assert.equal(s.calls.filter(url => url === 'https://models.test/layout.onnx').length, 3);
});

test('throttling and server errors are retried within the three-attempt budget; other client errors are final', async t => {
  const layout = 'https://models.test/layout.onnx';
  for (const status of [429, 500, 503]) {
    const f = await fixture(t);
    const s = server(f, (url, call) => url === layout && call < 3 ? new Response('busy', { status }) : undefined);
    await prepare(f, 'linux-arm64', { fetch: s.fetch });
    assert.equal(s.calls.filter(url => url === layout).length, 3, `${status} twice, then success`);
    assert.equal(await fs.readFile(path.join(f.runtime, NATIVE, 'models/layout.onnx'), 'utf8'), 'layout model');
  }
  let f = await fixture(t);
  let s = server(f, url => url === layout ? new Response('busy', { status: 503 }) : undefined);
  await assert.rejects(prepare(f, 'linux-arm64', { fetch: s.fetch }), /Asset download failed \(503\): skills\/pdf2html\/external\/native\/models\/layout\.onnx/);
  assert.equal(s.calls.filter(url => url === layout).length, 3, 'a persistent 503 stops after three attempts');
  assert.deepEqual((await fs.readdir(path.join(f.runtime, NATIVE, 'models'))).filter(name => name.includes('layout')), []);
  for (const status of [400, 401, 403, 404, 410]) {
    f = await fixture(t);
    s = server(f, url => url === layout ? new Response('no', { status }) : undefined);
    await assert.rejects(prepare(f, 'linux-arm64', { fetch: s.fetch }), new RegExp(`Asset download failed \\(${status}\\)`));
    assert.equal(s.calls.filter(url => url === layout).length, 1, `${status} is final`);
  }
  // A mismatch after a transient failure is still never retried.
  f = await fixture(t);
  s = server(f, (url, call) => url === layout ? (call === 1 ? new Response('busy', { status: 503 }) : new Response('LAYOUT MODEL')) : undefined);
  await assert.rejects(prepare(f, 'linux-arm64', { fetch: s.fetch }), /Asset checksum mismatch/);
  assert.equal(s.calls.filter(url => url === layout).length, 2);
});

test('a download that stalls is aborted by the per-file timeout and is not left behind', async t => {
  const f = await fixture(t);
  const stalled = () => new Response(new ReadableStream({ start(controller) { controller.enqueue(Buffer.from('lay')); } }));
  const s = server(f, url => url === 'https://models.test/layout.onnx' ? stalled() : undefined);
  await assert.rejects(prepare(f, 'linux-arm64', { fetch: s.fetch, timeoutMs: 100, attempts: 2 }), /Asset download failed/);
  assert.equal(s.calls.filter(url => url === 'https://models.test/layout.onnx').length, 2);
  assert.deepEqual((await fs.readdir(path.join(f.runtime, NATIVE, 'models'))).filter(name => name.includes('layout')), []);
});

test('verify reports the first missing, damaged or truncated file by its runtime path', async t => {
  const f = await fixture(t);
  await prepare(f, 'linux-arm64', { fetch: server(f).fetch });
  const layout = path.join(f.runtime, NATIVE, 'models/layout.onnx');
  const original = await fs.readFile(layout);
  await fs.rm(layout);
  await assert.rejects(verify(f, 'linux-arm64'), /^Error: Asset missing: skills\/pdf2html\/external\/native\/models\/layout\.onnx$/);
  const flipped = Buffer.from(original); flipped[0] ^= 1;
  await fs.writeFile(layout, flipped);
  await assert.rejects(verify(f, 'linux-arm64'), /^Error: Asset checksum mismatch: skills\/pdf2html\/external\/native\/models\/layout\.onnx$/);
  await fs.writeFile(layout, original.subarray(0, 4));
  await assert.rejects(verify(f, 'linux-arm64'), /Asset checksum mismatch: skills\/pdf2html\/external\/native\/models\/layout\.onnx/);
  await fs.writeFile(layout, original);
  await fs.rm(path.join(f.runtime, NATIVE, 'models/tableformer/decoder.onnx'));
  await assert.rejects(verify(f, 'linux-arm64'), /Asset missing: skills\/pdf2html\/external\/native\/models\/tableformer\/decoder\.onnx/);
});

test('--exact refuses files outside the inventory and every symlink; the default check does not', async t => {
  const f = await fixture(t);
  await prepare(f, 'linux-arm64', { fetch: server(f).fetch });
  await verify(f, 'linux-arm64', { exact: true });
  const extra = path.join(f.runtime, NATIVE, 'integrity.json');
  await fs.writeFile(extra, '{}');
  await verify(f, 'linux-arm64');
  await assert.rejects(verify(f, 'linux-arm64', { exact: true }), /^Error: Unexpected asset: skills\/pdf2html\/external\/native\/integrity\.json$/);
  await fs.rm(extra);
  await fs.writeFile(path.join(f.runtime, 'bin-python.partial'), 'x');
  await assert.rejects(verify(f, 'linux-arm64', { exact: true }), /Unexpected asset: bin-python\.partial/);
  await fs.rm(path.join(f.runtime, 'bin-python.partial'));
  await fs.mkdir(path.join(f.runtime, 'bin'));
  await fs.symlink('/usr/bin/env', path.join(f.runtime, 'bin/python'));
  await assert.rejects(verify(f, 'linux-arm64', { exact: true }), /^Error: Asset symlink refused: bin\/python$/);
  await fs.rm(path.join(f.runtime, 'bin'), { recursive: true });
  const model = path.join(f.runtime, NATIVE, 'models/layout.onnx');
  const bytes = await fs.readFile(model);
  await fs.rm(model);
  await fs.writeFile(path.join(f.root, 'elsewhere'), bytes);
  await fs.symlink(path.join(f.root, 'elsewhere'), model);
  await assert.rejects(verify(f, 'linux-arm64'), /Asset symlink refused: skills\/pdf2html\/external\/native\/models\/layout\.onnx/);
});

test('an AMD64 build is accepted only with its source-bound receipt, matching binaries and notices', async t => {
  const f = await fixture(t);
  await prepare(f, 'linux-x64', { fetch: server(f).fetch });
  await assert.rejects(verify(f, 'linux-x64'), /Asset missing: native-build\/receipt\.json/);
  await x64Build(f);
  const ok = await verify(f, 'linux-x64', { exact: true });
  assert.ok(ok.files > expectedAssets(f.inventory('linux-x64')).size);

  await x64Build(f, { revision: 'b'.repeat(40) });
  await assert.rejects(verify(f, 'linux-x64'), /Native build source or platform does not match the declared runtime/);
  await x64Build(f);
  const receipt = JSON.parse(await fs.readFile(path.join(f.build, 'receipt.json'), 'utf8'));
  await fs.writeFile(path.join(f.build, 'receipt.json'), JSON.stringify({ ...receipt, platform: 'linux-arm64' }));
  await assert.rejects(verify(f, 'linux-x64'), /source or platform/);
  await fs.writeFile(path.join(f.build, 'receipt.json'), JSON.stringify(receipt));
  await fs.writeFile(path.join(f.build, 'linux-x64/docling.node'), 'tampered');
  await assert.rejects(verify(f, 'linux-x64'), /Native build checksum mismatch: docling\.node/);
  await x64Build(f);
  await fs.writeFile(path.join(f.build, 'linux-x64/lib/libpdfium.so'), Buffer.from('compiled lib/libpdfium.so').fill(1));
  await assert.rejects(verify(f, 'linux-x64'), /Native build checksum mismatch: lib\/libpdfium\.so/);
  await x64Build(f);
  await fs.rm(path.join(f.build, 'linux-x64/lib/libpdfium.so'));
  await assert.rejects(verify(f, 'linux-x64'), /Asset missing: native-build\/linux-x64\/lib\/libpdfium\.so/);
  await x64Build(f);
  await fs.rm(path.join(f.build, 'linux-x64/notices'), { recursive: true });
  await assert.rejects(verify(f, 'linux-x64'), /Asset missing: native-build\/linux-x64\/notices\//);
  await x64Build(f);
  await f.write(path.join(f.build, 'linux-x64/run.sh'), '#!/bin/sh');
  await verify(f, 'linux-x64');
  await assert.rejects(verify(f, 'linux-x64', { exact: true }), /Unexpected asset: native-build\/linux-x64\/run\.sh/);
  await fs.rm(path.join(f.build, 'linux-x64/run.sh'));
  await f.write(path.join(f.runtime, `${NATIVE}/linux-x64/docling.node`), 'planted');
  await assert.rejects(verify(f, 'linux-x64', { exact: true }), /Unexpected asset: skills\/pdf2html\/external\/native\/linux-x64$/);
});

test('an ARM64 assets tree has an empty or absent native build', async t => {
  const f = await fixture(t);
  await prepare(f, 'linux-arm64', { fetch: server(f).fetch });
  await verify(f, 'linux-arm64', { exact: true });
  await fs.mkdir(f.build, { recursive: true });
  await verify(f, 'linux-arm64', { exact: true });
  await f.write(path.join(f.build, 'receipt.json'), '{}');
  await assert.rejects(verify(f, 'linux-arm64'), /Unexpected asset: native-build\/receipt\.json/);
});

test('the command line verifies a tree and reports the first error with a non-zero exit', async t => {
  const f = await fixture(t);
  await prepare(f, 'linux-arm64', { fetch: server(f).fetch });
  // The CLIs read the inventories next to themselves, so run copies placed beside the fixture inventories.
  const copy = path.join(f.root, 'cli');
  await fs.mkdir(copy);
  for (const name of ['asset-inventory.mjs', 'verify-assets.mjs']) await fs.copyFile(path.join(deployment, name), path.join(copy, name));
  for (const name of ['skills-runtime.json', 'native-notices.json']) await fs.copyFile(path.join(f.deploymentDir, name), path.join(copy, name));
  const args = ['--skills', f.skillsDir, '--runtime', f.runtime, '--native-build', f.build, '--platform', 'linux-arm64', '--exact'];
  const ok = await run(process.execPath, [path.join(copy, 'verify-assets.mjs'), ...args]);
  assert.match(ok.stdout, /^ScriptaHub assets verified: \d+ files, \d+ bytes \(linux-arm64\)\n$/);
  await fs.rm(path.join(f.runtime, NATIVE, 'models/layout.onnx'));
  await assert.rejects(run(process.execPath, [path.join(copy, 'verify-assets.mjs'), ...args]), error => error.code === 1 && /Asset missing: skills\/pdf2html\/external\/native\/models\/layout\.onnx/.test(error.stderr) && error.stdout === '');
  await assert.rejects(run(process.execPath, [path.join(copy, 'verify-assets.mjs'), '--skills', f.skillsDir]), error => error.code === 1 && /Usage/.test(error.stderr));
});

// The committed inventories, not fixtures.
const repository = path.join(import.meta.dirname, '../..');
const committed = async platform => ({ ...await loadInventory({ skillsDir: path.join(repository, 'skills'), deploymentDir: deployment }), platform });

test('no speech engine or voice model is configured, inventoried, prepared or a dependency input', async () => {
  const { config, ...inventory } = await committed('linux-arm64');
  assert.deepEqual(Object.keys(config).sort(), ['nativeAssetSource', 'schemaVersion', 'skills']);
  assert.ok(!('audio' in inventory));
  for (const platform of ['linux-arm64', 'linux-x64'])
    assert.deepEqual([...expectedAssets(await committed(platform)).keys()].filter(name => !name.startsWith('skills/pdf2html/')), [], platform);
  const speech = /piper|kokoro|qwen|espeak|theatrical-audio|\btts\b|setup_piper|bootstrap\.py/i;
  for (const name of ['prepare-skills.mjs', 'prepare-assets.mjs', 'dependency-inputs.txt']) assert.doesNotMatch(await fs.readFile(path.join(deployment, name), 'utf8'), speech, name);
  assert.deepEqual((await fs.readdir(deployment)).filter(name => speech.test(name) || /audio/.test(name)), []);
});

test('the committed inventories expand for both platforms, and every expected file is outside the skill source fingerprint', async t => {
  const { skillSource } = await import('../deployment/skill-source.mjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-fingerprint-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const arm = expectedAssets(await committed('linux-arm64')), x64 = expectedAssets(await committed('linux-x64'));
  assert.ok([...arm.keys()].some(name => name.endsWith('linux-arm64/docling.node')) && ![...x64.keys()].some(name => name.includes('/linux-arm64/docling.node') || name.includes('/linux-arm64/lib/')));
  assert.equal([...arm.keys()].filter(name => name.includes('/native/models/')).length, 6);
  assert.equal([...x64.keys()].filter(name => name.includes('/native/licenses/')).length, 389);
  await fs.mkdir(path.join(root, 'pdf2html/scripts'), { recursive: true });
  await fs.writeFile(path.join(root, 'pdf2html/scripts/convert.mjs'), 'source');
  const before = await skillSource(root);
  for (const relative of new Set([...arm.keys(), ...x64.keys(),
    'skills/pdf2html/external/native/linux-x64/docling.node', 'skills/pdf2html/external/native/linux-x64/lib/libpdfium.so', 'skills/pdf2html/external/native/linux-x64/notices/docling-LICENSE'])) {
    assert.ok(relative.startsWith('skills/'), relative);
    const file = path.join(root, relative.slice('skills/'.length));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'asset');
  }
  assert.deepEqual(await skillSource(root), before, 'downloaded assets never change the source record the robot is compared with');
});

// --exact also governs permissions and directories, not only file names.
const modes = async (f, change) => { await prepare(f, 'linux-arm64', { fetch: server(f).fetch }); await verify(f, 'linux-arm64', { exact: true }); await change(); };

async function checkFixtureMode(t, file, mode, check) {
  await fs.chmod(file, mode);
  const actual = (await fs.lstat(file)).mode & 0o7777;
  const missing = mode ^ actual;
  // macOS can report chmod success while discarding special bits.
  if (process.platform === 'darwin' && missing && (missing & ~0o7000) === 0 && (actual | mode) === mode) {
    const lstat = fs.lstat;
    const mock = t.mock.method(fs, 'lstat', async (entry, ...options) => {
      const stat = await lstat(entry, ...options);
      if (entry === file) stat.mode |= missing;
      return stat;
    });
    try { await check(); }
    finally { mock.mock.restore(); }
    return;
  }
  assert.equal(actual, mode, 'fixture permission bits must match');
  await check();
}

test('--exact refuses group- or world-writable entries and setuid, setgid and sticky bits', async t => {
  const model = f => path.join(f.runtime, NATIVE, 'models/layout.onnx');
  const cases = [
    ['a group-writable file', 0o664, f => model(f)], ['a world-writable file', 0o666, f => model(f)],
    ['a setuid file', 0o4755, f => model(f)], ['a setgid file', 0o2755, f => model(f)], ['a sticky file', 0o1755, f => model(f)],
    ['a group-writable directory', 0o775, f => path.join(f.runtime, NATIVE, 'models')],
    ['a world-writable directory', 0o777, f => path.join(f.runtime, 'skills')],
    ['a setgid directory', 0o2755, f => path.join(f.runtime, NATIVE)],
    ['a sticky directory', 0o1755, f => path.join(f.runtime, 'skills/pdf2html')],
    ['a writable runtime root', 0o777, f => f.runtime],
  ];
  for (const [label, mode, target] of cases) {
    const f = await fixture(t);
    await modes(f, () => checkFixtureMode(t, target(f), mode,
      () => assert.rejects(verify(f, 'linux-arm64', { exact: true }), /^Error: Asset mode refused: /, label)));
    await verify(f, 'linux-arm64');
  }
  // Read-only and executable-for-all entries are ordinary, and the default check never looks at modes.
  const f = await fixture(t);
  await modes(f, async () => { await fs.chmod(model(f), 0o444); await fs.chmod(path.join(f.runtime, NATIVE, 'models'), 0o555); });
  await verify(f, 'linux-arm64', { exact: true });
  await fs.chmod(path.join(f.runtime, NATIVE, 'models'), 0o755);
});

test('--exact refuses a voice model or speech runtime in an assets tree', async t => {
  for (const name of ['models/kokoro/kokoro-v1.0.onnx', 'models/qwen-custom/model.safetensors', 'runtime/piper/models/voice/voice.onnx']) {
    const f = await fixture(t);
    await modes(f, () => f.write(path.join(f.runtime, 'skills/theatrical-audio', name), 'weights'));
    await assert.rejects(verify(f, 'linux-arm64', { exact: true }), /^Error: Unexpected asset: skills\/theatrical-audio$/, name);
  }
});

test('--exact refuses a directory that is neither an inventoried ancestor nor an asset root', async t => {
  let f = await fixture(t);
  await modes(f, async () => { await fs.mkdir(path.join(f.runtime, 'skills/theatrical-audio/runtime/qwen/bin/python'), { recursive: true }); });
  await assert.rejects(verify(f, 'linux-arm64', { exact: true }), /^Error: Unexpected asset: skills\/theatrical-audio$/);
  await verify(f, 'linux-arm64');
  f = await fixture(t);
  await modes(f, async () => { await fs.mkdir(path.join(f.runtime, `${NATIVE}/models/empty`)); });
  await assert.rejects(verify(f, 'linux-arm64', { exact: true }), /^Error: Unexpected asset: skills\/pdf2html\/external\/native\/models\/empty$/);
  f = await fixture(t);
  await modes(f, async () => { await fs.mkdir(path.join(f.runtime, 'bin')); });
  await assert.rejects(verify(f, 'linux-arm64', { exact: true }), /^Error: Unexpected asset: bin$/);
});

test('--exact applies the same permission and directory rules to an AMD64 native build, and accepts an empty ARM64 one', async t => {
  const f = await fixture(t);
  await prepare(f, 'linux-x64', { fetch: server(f).fetch });
  await x64Build(f);
  await verify(f, 'linux-x64', { exact: true });
  const binary = path.join(f.build, 'linux-x64/docling.node');
  await checkFixtureMode(t, binary, 0o4755,
    () => assert.rejects(verify(f, 'linux-x64', { exact: true }), /Asset mode refused: native-build\/linux-x64\/docling\.node/));
  await fs.chmod(binary, 0o644);
  const checks = [
    ['writable library directory', () => fs.chmod(path.join(f.build, 'linux-x64/lib'), 0o777), /Asset mode refused: native-build\/linux-x64\/lib/, () => fs.chmod(path.join(f.build, 'linux-x64/lib'), 0o755)],
    ['writable notice', () => fs.chmod(path.join(f.build, 'linux-x64/notices/docling-LICENSE'), 0o666), /Asset mode refused: native-build\/linux-x64\/notices\/docling-LICENSE/, () => fs.chmod(path.join(f.build, 'linux-x64/notices/docling-LICENSE'), 0o644)],
    ['writable build root', () => fs.chmod(f.build, 0o775), /Asset mode refused: native-build\/\./, () => fs.chmod(f.build, 0o755)],
    ['planted directory', () => fs.mkdir(path.join(f.build, 'bin')), /Unexpected asset: native-build\/bin/, () => fs.rmdir(path.join(f.build, 'bin'))],
    ['planted directory beside the binaries', () => fs.mkdir(path.join(f.build, 'linux-x64/extra')), /Unexpected asset: native-build\/linux-x64\/extra/, () => fs.rmdir(path.join(f.build, 'linux-x64/extra'))],
  ];
  for (const [label, apply, expected, undo] of checks) {
    await apply();
    await assert.rejects(verify(f, 'linux-x64', { exact: true }), expected, label);
    await undo();
    await verify(f, 'linux-x64', { exact: true });
  }
  // Nested notice directories are ordinary.
  await fs.mkdir(path.join(f.build, 'linux-x64/notices/pdfium-components'));
  await f.write(path.join(f.build, 'linux-x64/notices/pdfium-components/LICENSE'), 'x');
  await verify(f, 'linux-x64', { exact: true });
  const arm = await fixture(t);
  await modes(arm, async () => { await fs.mkdir(arm.build, { recursive: true }); });
  await verify(arm, 'linux-arm64', { exact: true });
  await fs.chmod(arm.build, 0o777);
  await assert.rejects(verify(arm, 'linux-arm64', { exact: true }), /Asset mode refused: native-build\/\./);
});

test('prepare creates directories and files that --exact accepts whatever the umask', async t => {
  const f = await fixture(t);
  const previous = process.umask(0o002);
  try { await prepare(f, 'linux-arm64', { fetch: server(f).fetch }); }
  finally { process.umask(previous); }
  await verify(f, 'linux-arm64', { exact: true });
});

test('a missing program path is not the main module, instead of throwing', async () => {
  const { isMain } = await import('../deployment/asset-inventory.mjs');
  const argv = process.argv[1];
  try {
    process.argv[1] = path.join(os.tmpdir(), 'scripta-no-such-program.mjs');
    assert.equal(isMain(import.meta.url), false);
    process.argv[1] = path.join(os.tmpdir(), 'scripta-no-such-dir', 'x.mjs');
    assert.equal(isMain(import.meta.url), false);
    process.argv[1] = '';
    assert.equal(isMain(import.meta.url), false);
  } finally { process.argv[1] = argv; }
});
