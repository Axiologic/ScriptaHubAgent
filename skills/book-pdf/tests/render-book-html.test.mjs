import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {bookTypography} from '../scripts/book-typography.mjs';

const chromium = process.env.VALIDATEBOOK_TEST_CHROMIUM;

test('renders passive chapter HTML and rejects a fragment that escapes the template',
  {skip:!chromium,timeout:30000}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'render-book-html-'));
  t.after(() => fs.rm(root, {recursive:true,force:true}));
  await fs.mkdir(path.join(root, 'assets'));
  const fragment = '<!-- Documentation example: <head> -->' +
    '<section onclick="action()"><h2>Chapter</h2><p>Prose.</p><script>window.active=true</script>' +
    '<a href="javascript:action()">Citation</a><a href="#notes">Notes</a>' +
    '<picture><source srcset="assets/illustration.png 1x"><img src="assets/illustration.png" alt="Example"></picture>' +
    '<iframe src="embedded.html"></iframe></section>';
  await fs.writeFile(path.join(root, 'chapters.html'), fragment);
  await fs.writeFile(path.join(root, 'assets/book.css'), '.book-title { text-align: center }');
  const cli = fileURLToPath(new URL('../scripts/book-pdf.mjs', import.meta.url));
  const options = {cwd:root,env:{...process.env,VALIDATEBOOK_CHROMIUM:chromium},encoding:'utf8'};
  const args = [cli, 'render-html', 'chapters.html', '--output', 'generated.html', '--language', 'ro-ro',
    '--title=Apă & foc <ediție>', '--stylesheet', 'assets/book.css'];
  const output = path.join(root, 'generated.html');
  execFileSync(process.execPath, args, options);
  const html = await fs.readFile(output, 'utf8');
  assert.match(html, /<html lang="ro-RO">/);
  assert.match(html, /<title>Apă &amp; foc &lt;ediție&gt;<\/title>/);
  assert.match(html, /<main data-reader-content>\s*<h1 class="book-title">Apă &amp; foc &lt;ediție&gt;<\/h1>/);
  assert.match(html, /<section><h2>Chapter<\/h2><p>Prose\.<\/p>/);
  assert.match(html, /<a>Citation<\/a><a href="#notes">Notes<\/a>/);
  assert.match(html, /<img src="assets\/illustration.png" alt="Example">/);
  assert.doesNotMatch(html, /<script|<iframe|onclick=|javascript:|Documentation example/);
  assert(html.indexOf(bookTypography) > html.indexOf('<head>'));
  assert(html.indexOf(bookTypography) < html.indexOf('href="assets/book.css"'));
  assert(html.indexOf('href="assets/book.css"') < html.indexOf('</head>'));
  assert(html.indexOf('<section>') > html.indexOf('</head>'));
  execFileSync(process.execPath, args, options);
  assert.equal(await fs.readFile(output, 'utf8'), html);
  assert.equal(await fs.readFile(path.join(root, 'chapters.html'), 'utf8'), fragment);

  execFileSync(process.execPath, args.slice(0, -2), options);
  const previous = await fs.readFile(output, 'utf8');
  assert.doesNotMatch(previous, /<link rel="stylesheet"/);
  await fs.writeFile(path.join(root, 'chapters.html'), '</main><section><h2>Escaped chapter</h2></section>');
  const rejected = spawnSync(process.execPath, args, options);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /All chapters must remain inside/);
  assert.equal(await fs.readFile(output, 'utf8'), previous);
});
