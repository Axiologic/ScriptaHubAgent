import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHtml } from '../src/pdf2html/dom.mjs';
import { readWordStructure, restoreWordStructure } from '../src/pdf2html/word-structure.mjs';

test('restore DOCX paragraphs and headings from merged PDF text without losing content or inline markup', () => {
  const $ = parseHtml('<main><section class="source-page" id="page_1"><p id="entry">First chapter “A short line.” <em>Another</em> line. A paragraph</p></section><section class="source-page" id="page_2"><p>across pages. Next paragraph.</p><table><tr><td>Keep table text.</td></tr></table></section></main>');
  const before = $('main').text();
  const blocks = [
    { text: 'First chapter', heading: 2 },
    { text: '“A short line.”', heading: 0 },
    { text: 'Another line.', heading: 0 },
    { text: 'A paragraph across pages.', heading: 0 },
    { text: 'Next paragraph.', heading: 0 },
    { text: 'Keep table text.', heading: 0 },
  ];
  const result = restoreWordStructure($, $('main')[0], { blocks });
  assert.equal(result.matched, blocks.length);
  assert.equal(result.restoredHeadings, 1);
  assert.equal($('h2#entry').text(), 'First chapter');
  assert.deepEqual($('section > p').map((_, node) => $(node).text()).get(),
    ['“A short line.”', 'Another line.', 'A paragraph', 'across pages.', 'Next paragraph.']);
  assert.equal($('section > p em').text(), 'Another');
  assert.equal($('#page_2 > p[data-docx-continuation]').text(), 'across pages.');
  assert.equal($('td').text(), 'Keep table text.');
  assert.equal($('main').text(), before);
});

test('unmatched Word evidence does not insert or replace PDF text', () => {
  const $ = parseHtml('<main><section class="source-page"><p>Original words.</p></section></main>');
  const before = $('main').html();
  assert.equal(restoreWordStructure($, $('main')[0], { blocks: [{ text: 'Different words.', heading: 1 }] }).matched, 0);
  assert.equal($('main').html(), before);
});

test('Word structure is tied to the exact PDF', async t => {
  const root = await mkdtemp(join(tmpdir(), 'word-structure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'word.json');
  const structure = { format: 'docx-structure-v1', docxSha256: 'a'.repeat(64), pdfSha256: 'b'.repeat(64), blocks: [{ text: 'Heading', heading: 2 }] };
  await writeFile(file, JSON.stringify(structure));
  assert.deepEqual(await readWordStructure(file, structure.pdfSha256), structure);
  await assert.rejects(readWordStructure(file, 'c'.repeat(64)), /does not match/);
});
