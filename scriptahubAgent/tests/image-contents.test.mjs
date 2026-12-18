import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { speechPackages, unexpectedFiles } from '../image-contents.mjs';

test('any model, Python package or unreadable directory outside the PDF models is reported, whatever the engine is called', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'scripta-image-'));
  t.after(async () => { await fs.chmod(path.join(root, 'closed'), 0o755).catch(() => {}); await fs.rm(root, { recursive: true, force: true }); });
  const write = async name => { const file = path.join(root, name); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, 'x'); return file; };
  const models = path.join(root, 'skills/pdf2html/external/native/models');
  await write('skills/pdf2html/external/native/models/layout.onnx');
  await write('skills/pdf2html/node_modules/pdfjs/package.json');
  await write('skills/theatrical-audio/python/worker.py');
  const json = async (name, value) => { const file = await write(name); await fs.writeFile(file, JSON.stringify(value)); return file; };
  await json('skills/theatrical-audio/package.json', { name: 'theatrical-audio', description: 'Text-to-speech score tools' });
  await json('skills/a/node_modules/festive/package.json', { name: 'festive', description: 'Holiday colours' });
  assert.deepEqual(unexpectedFiles([root, path.join(root, 'absent')], models), []);
  const planted = await Promise.all(['voice/engine/model.onnx', 'voice/weights.safetensors', 'skills/pdf2html/other/extra.onnx', 'venv/pyvenv.cfg',
    'bin/espeak-ng', 'voice/cmu_us_slt.flitevox', 'voice/voices-v1.0.bin', 'lib/libflite.so.1'].map(write));
  planted.push(await json('skills/a/node_modules/kokoro-js/package.json', { name: 'kokoro-js', description: 'High-quality text-to-speech' }),
    await json('skills/a/node_modules/x/package.json', { name: 'x', keywords: ['audio', 'tts'] }));
  await write('target/coqui_engine-1.0.dist-info/METADATA');
  await write('venv/lib/python3.13/site-packages/torch/__init__.py');
  assert.deepEqual(unexpectedFiles([root], models), [...planted, path.join(root, 'target/coqui_engine-1.0.dist-info'), path.join(root, 'venv/lib/python3.13/site-packages')].sort());
  if (process.getuid?.() !== 0) {
    await fs.mkdir(path.join(root, 'closed'), { mode: 0o000 });
    assert.ok(unexpectedFiles([root], models).some(name => name.startsWith(path.join(root, 'closed'))));
  }
});

test('speech packages are recognised by their description; only the base image library is accepted', () => {
  const listing = ['ffmpeg\tTools for transcoding multimedia files', 'libflite1\tSmall run-time speech synthesis engine - shared libraries',
    'espeak-ng\tMulti-lingual software speech synthesizer', 'newvoice\tText-to-speech for everyone', 'libopencore-amrnb0\tAdaptive Multi Rate speech codec - shared library', ''].join('\n');
  assert.deepEqual(speechPackages(listing), ['espeak-ng', 'newvoice']);
  assert.throws(() => speechPackages(''), /No installed packages/);
});
