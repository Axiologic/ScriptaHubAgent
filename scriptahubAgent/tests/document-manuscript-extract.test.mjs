import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { extractManuscript } from '../manuscript-extract.mjs';

function docx(xml) {
  const script = "import io,sys,zipfile; b=io.BytesIO(); z=zipfile.ZipFile(b,'w'); z.writestr('word/document.xml',sys.stdin.buffer.read()); z.close(); sys.stdout.buffer.write(b.getvalue())";
  const result = spawnSync('/usr/bin/python3', ['-I', '-c', script], { input: xml, maxBuffer: 3 * 1024 * 1024 });
  assert.equal(result.status, 0);
  return result.stdout;
}

test('extractor rejects unsupported and empty inputs', async () => {
  await assert.rejects(extractManuscript(Buffer.alloc(0), 'docx'));
  await assert.rejects(extractManuscript(Buffer.from('x'), 'html'));
});

test('Bubblewrap extracts ordered Word paragraphs and tables and rejects incomplete or excessive text', {
  skip: process.platform !== 'linux' && process.env.ROBOWORK_REQUIRE_BWRAP !== '1',
}, async () => {
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const xml = `<w:document xmlns:w="${ns}"><w:body><w:p><w:r><w:t>First</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
  assert.equal(await extractManuscript(docx(xml), 'docx'), 'First\nTable');
  const strict = xml.replace(ns, 'http://purl.oclc.org/ooxml/wordprocessingml/main');
  assert.equal(await extractManuscript(docx(strict), 'docx'), 'First\nTable');
  await assert.rejects(extractManuscript(docx(xml.replace('First', 'x'.repeat(2 * 1024 * 1024))), 'docx'));
  await assert.rejects(extractManuscript(docx(xml.replace('</w:body>', '<w:altChunk/></w:body>')), 'docx'));
  await assert.rejects(extractManuscript(docx(xml.replace('First', '').replace('Table', '')), 'docx'));
  await assert.rejects(extractManuscript(docx(`<!DOCTYPE a [<!ENTITY x "bad">]>${xml}`), 'docx'));
  await assert.rejects(extractManuscript(Buffer.from('not a zip'), 'docx'));
  await assert.rejects(extractManuscript(Buffer.from('%PDF-1.6 broken'), 'pdf'));
});

test('Word run controls retain visible punctuation and never silently lose unsupported symbols', {
  skip: process.platform !== 'linux' && process.env.ROBOWORK_REQUIRE_BWRAP !== '1',
}, async () => {
  const part = content => docx(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body><w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr>
    <w:r><w:t>non</w:t>${content}<w:t>fiction</w:t></w:r></w:p></w:body></w:document>`);
  assert.equal(await extractManuscript(part('<w:noBreakHyphen/>'), 'docx'), 'non\u2011fiction');
  assert.equal(await extractManuscript(part('<w:softHyphen/><w:tab/><w:br/>'), 'docx'), 'non\u00ad\t\nfiction');
  await assert.rejects(extractManuscript(part('<w:sym w:font="Symbol" w:char="F061"/>'), 'docx'));
});
