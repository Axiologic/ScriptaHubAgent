import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { readDocx, strFromU8, xml } from './runtime.mjs';

const namespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const isWord = (node, name) => node?.localName === name && namespaces.has(node.namespaceURI);
const children = node => Array.from(node?.childNodes ?? []);
const child = (node, name) => children(node).find(entry => isWord(entry, name));
const attribute = (node, name) => node?.getAttributeNS(node.namespaceURI, name) || '';
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function *paragraphs(node) {
  if (isWord(node, 'p')) {
    yield node;
    return;
  }
  for (const entry of children(node)) {
    if (!isWord(entry, 'del') && !isWord(entry, 'moveFrom')) yield* paragraphs(entry);
  }
}

function visibleText(node) {
  if (['del', 'moveFrom', 'drawing', 'pict', 'txbxContent'].some(name => isWord(node, name))) return '';
  if (isWord(node, 't')) return node.textContent;
  if (['tab', 'br', 'cr'].some(name => isWord(node, name))) return ' ';
  if (isWord(node, 'noBreakHyphen')) return '‑';
  return children(node).map(visibleText).join('');
}

function headingLevel(properties, styles) {
  const visited = new Set();
  let id = attribute(child(properties, 'pStyle'), 'val');
  for (;;) {
    const outline = attribute(child(properties, 'outlineLvl'), 'val');
    if (/^[0-8]$/.test(outline)) return Math.min(Number(outline) + 1, 6);
    if (outline === '9' || !id || visited.has(id)) break;
    visited.add(id);
    const style = styles.get(id);
    const name = attribute(child(style, 'name'), 'val') || id;
    if (/^title$/i.test(name)) return 1;
    const heading = name.match(/^heading\s*([1-9])$/i);
    if (heading) return Math.min(Number(heading[1]), 6);
    properties = child(style, 'pPr');
    id = attribute(child(style, 'basedOn'), 'val');
  }
  return 0;
}

export function extractWordStructure(document, styleDocument) {
  const body = child(document.documentElement, 'body');
  if (!body) throw new Error('DOCX document body is missing.');
  const styles = new Map(children(styleDocument?.documentElement)
    .filter(node => isWord(node, 'style') && attribute(node, 'type') === 'paragraph')
    .map(node => [attribute(node, 'styleId'), node]));
  return [...paragraphs(body)].map(node => ({
    text: visibleText(node).replace(/\s+/gu, ' ').trim(),
    heading: headingLevel(child(node, 'pPr'), styles),
  })).filter(block => block.text);
}

export function writeWordStructure(source, pdf, output) {
  if (extname(source).toLowerCase() !== '.docx' || extname(pdf).toLowerCase() !== '.pdf' || extname(output).toLowerCase() !== '.json') {
    throw new Error('Structure requires a DOCX, its converted PDF and a separate JSON output.');
  }
  const input = readDocx(source);
  const readXml = name => input[name] ? xml(strFromU8(input[name])) : undefined;
  const blocks = extractWordStructure(readXml('word/document.xml'), readXml('word/styles.xml'));
  const structure = { format: 'docx-structure-v1', docxSha256: digest(source), pdfSha256: digest(pdf), blocks };
  const bytes = JSON.stringify(structure) + '\n';
  try {
    writeFileSync(output, bytes, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (readFileSync(output, 'utf8') !== bytes) throw new Error('DOCX structure output belongs to different source bytes.');
  }
  return { status: 'passed', artifact: output, docxSha256: structure.docxSha256, pdfSha256: structure.pdfSha256, paragraphs: blocks.length };
}
