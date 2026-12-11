import { readFile } from 'node:fs/promises';

const blockSelector = 'p,h1,h2,h3,h4,h5,h6,li,th,td,caption,figcaption';
const whitespace = /[\s\u00ad]/gu;
const normalized = value => value.normalize('NFKC').replace(whitespace, '').replace(/[\u2010\u2011]/gu, '-');

export async function readWordStructure(file, pdfSha256) {
  const value = JSON.parse(await readFile(file, 'utf8'));
  if (value?.format !== 'docx-structure-v1' || value.pdfSha256 !== pdfSha256
    || !/^[0-9a-f]{64}$/.test(value.docxSha256) || !Array.isArray(value.blocks)
    || value.blocks.some(block => typeof block?.text !== 'string' || !block.text.trim()
      || !Number.isInteger(block.heading) || block.heading < 0 || block.heading > 6)) {
    throw new Error('DOCX structure does not match the reference PDF.');
  }
  return value;
}

function indexText(text) {
  let key = '';
  let offset = 0;
  const starts = [];
  const ends = [];
  for (const char of text) {
    const value = normalized(char);
    for (let index = 0; index < value.length; index += 1) {
      starts.push(offset);
      ends.push(offset + char.length);
    }
    key += value;
    offset += char.length;
  }
  return { key, starts, ends };
}

function isWordPart(value) {
  return !!value && /[\p{L}\p{M}\p{N}]/u.test(value);
}

function blockRange(record, begin, end) {
  const start = record.starts[begin];
  const finish = record.ends[end - 1];
  if (start === undefined || finish === undefined || record.starts[begin - 1] === start || record.ends[end] === finish) return null;
  if (isWordPart(record.text[start - 1]) && isWordPart(record.text[start])
    || isWordPart(record.text[finish - 1]) && isWordPart(record.text[finish])) return null;
  return { start, end: finish };
}

function sliceChildren($, node, from, to, length) {
  let offset = 0;
  function slice(entry) {
    if (entry.type === 'text') {
      const start = offset;
      offset += entry.data.length;
      const data = entry.data.slice(Math.max(0, from - start), Math.max(0, to - start));
      if (!data) return [];
      const copy = $(entry).clone().get(0);
      copy.data = data;
      return [copy];
    }
    if (!entry.children?.length) return offset >= from && (offset < to || offset === to && to === length) ? [$(entry).clone().get(0)] : [];
    const start = offset;
    const content = entry.children.flatMap(slice);
    if (!content.length) return [];
    const copy = $(entry).clone().empty();
    if (start < from) copy.removeAttr('id');
    return [copy.append(content).get(0)];
  }
  return node.children.flatMap(slice);
}

export function restoreWordStructure($, main, structure) {
  const records = [];
  let htmlKey = '';
  $(main).find(blockSelector).each((_, node) => {
    if ($(node).find(blockSelector).length) return;
    const text = $(node).text();
    const indexed = indexText(text);
    if (!indexed.key) return;
    const editable = /^p$|^h[1-6]$/.test(node.name) && $(node).parent().is('section.source-page');
    records.push({ node, text, editable, start: htmlKey.length, ...indexed, matches: [] });
    htmlKey += indexed.key;
  });

  let cursor = 0;
  let recordIndex = 0;
  let matched = 0;
  let restoredHeadings = 0;
  for (const [blockIndex, block] of structure.blocks.entries()) {
    const key = indexText(block.text).key;
    if (!key) continue;
    const start = htmlKey.indexOf(key, cursor);
    if (start < 0) continue;
    const end = start + key.length;
    while (records[recordIndex] && records[recordIndex].start + records[recordIndex].key.length <= start) recordIndex += 1;
    const pieces = [];
    for (let index = recordIndex; records[index]?.start < end; index += 1) {
      const record = records[index];
      const range = blockRange(record, Math.max(0, start - record.start), Math.min(record.key.length, end - record.start));
      if (!range) break;
      pieces.push({ record, ...range });
    }
    const last = pieces.at(-1);
    if (!last || last.record.start + Math.min(last.record.key.length, end - last.record.start) !== end) continue;
    cursor = end;
    matched += 1;
    if (!pieces.every(piece => piece.record.editable)) continue;
    if (block.heading) restoredHeadings += 1;
    for (const [index, piece] of pieces.entries()) {
      piece.record.matches.push({ start: piece.start, end: piece.end, blockIndex, heading: index === 0 ? block.heading : 0, continuation: index > 0 });
    }
  }

  const contentBefore = normalized($(main).text());
  let previous;
  for (const record of records) {
    if (!record.matches.length) {
      previous = undefined;
      continue;
    }
    const original = $(record.node);
    const parent = record.node.parent;
    let offset = 0;
    for (const match of [...record.matches, { start: record.text.length, end: record.text.length }]) {
      const segments = [];
      if (offset < match.start) segments.push({ start: offset, end: match.start });
      if (match.end > match.start) segments.push(match);
      for (const segment of segments) {
        const fragment = sliceChildren($, record.node, segment.start, segment.end, record.text.length);
        if (!fragment.length) continue;
        if (segment.blockIndex === undefined && !record.text.slice(segment.start, segment.end).trim()
          && fragment.every(node => node.type === 'text')) {
          original.before(fragment);
          continue;
        }
        const tag = segment.blockIndex === undefined ? record.node.name : segment.heading ? 'h' + segment.heading : 'p';
        const content = $('<' + tag + '></' + tag + '>').attr({ ...record.node.attribs }).append(fragment);
        if (segment.start > 0) content.removeAttr('id');
        if (segment.start > 0 || segment.end < record.text.length) content.removeAttr('data-pdf-box');
        if (segment.blockIndex !== undefined) content.attr('data-docx-block', String(segment.blockIndex + 1));
        if (segment.continuation) content.attr('data-docx-continuation', '');
        if (segment.continuation && previous?.blockIndex === segment.blockIndex && previous.parent === parent
          && !content.attr('id') && previous.element.next().get(0) === record.node) {
          previous.element.append(' ').append(content.contents());
        } else {
          original.before(content);
          previous = { element: content, parent, blockIndex: segment.blockIndex };
        }
      }
      offset = match.end;
    }
    original.remove();
  }
  if (normalized($(main).text()) !== contentBefore) throw new Error('DOCX structure restoration changed PDF content.');
  return { docxSha256: structure.docxSha256, blocks: structure.blocks.length, matched, unmatched: structure.blocks.length - matched, restoredHeadings };
}
