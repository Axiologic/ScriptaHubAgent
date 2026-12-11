import test from 'node:test';
import assert from 'node:assert/strict';
import { xml } from '../src/runtime.mjs';
import { extractWordStructure } from '../src/word-structure.mjs';

test('extracts Word title, inherited heading levels and paragraphs in document order', () => {
  const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const styles = xml(`<w:styles xmlns:w="${namespace}">
    <w:style w:type="paragraph" w:styleId="Section"><w:basedOn w:val="Intermediate"/></w:style>
    <w:style w:type="paragraph" w:styleId="Intermediate"><w:basedOn w:val="Outline"/></w:style>
    <w:style w:type="paragraph" w:styleId="Outline"><w:pPr><w:outlineLvl w:val="2"/></w:pPr></w:style>
  </w:styles>`);
  const document = xml(`<s:document xmlns:s="${namespace}"><s:body>
    <s:p><s:pPr><s:pStyle s:val="Title"/></s:pPr><s:r><s:t>Book title</s:t></s:r></s:p>
    <s:p><s:pPr><s:pStyle s:val="Section"/></s:pPr><s:r><s:t>Opening</s:t></s:r></s:p>
    <s:p><s:r><s:t>First</s:t><s:tab/><s:t>paragraph.</s:t></s:r><s:del><s:r><s:t>Deleted.</s:t></s:r></s:del></s:p>
    <s:p><s:r><s:t>Second short paragraph.</s:t></s:r></s:p>
    <s:tbl><s:tr><s:tc><s:p><s:r><s:t>Table row.</s:t></s:r></s:p></s:tc></s:tr></s:tbl>
  </s:body></s:document>`);
  assert.deepEqual(extractWordStructure(document, styles), [
    { text: 'Book title', heading: 1 },
    { text: 'Opening', heading: 3 },
    { text: 'First paragraph.', heading: 0 },
    { text: 'Second short paragraph.', heading: 0 },
    { text: 'Table row.', heading: 0 },
  ]);
});
