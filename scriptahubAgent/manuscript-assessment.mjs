import reference from './manuscript-reference.json' with { type: 'json' };
import { validDocumentMetrics } from './scan-contract.mjs';

const similarity = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);

// Review signals only. Word count is not a publication minimum, and DOCX has no fixed pagination.
const signals = {
  'manuscript-unassessed': data => !data,
  'manuscript-no-text': data => data && !data.words,
  'manuscript-single-page': data => data?.pages === 1,
  'manuscript-short': data => data?.words > 0 && data.words < 200,
  'manuscript-repetition': data => data && data.repeated * 2 > data.words,
  'manuscript-unreadable': data => data && data.replacements * 10 > data.words,
  'manuscript-disconnected': data => data?.transitions && !data.linked,
  'manuscript-invoice': data => data?.form,
  'manuscript-semantic-type': data => data?.semantic &&
    similarity(data.semantic.centroid, reference.other) >= similarity(data.semantic.centroid, reference.book),
  'manuscript-semantic-continuity': data => data?.semantic?.continuity != null && data.semantic.continuity < 0.80,
};

export function isManuscriptReview(record, item) {
  return record.metadata.kind === 'manuscript' && Object.hasOwn(signals, item.reason)
    && Number.isSafeInteger(item.index) && record.files[item.index] && record.files[item.index].role !== 'cover';
}

export function assessManuscript(record, rows, findings) {
  if (record.metadata.kind !== 'manuscript') return findings;
  const documents = record.files.map((file, index) => ({ file, index })).filter(({ file }) => file.role !== 'cover');
  if (rows !== undefined && (!validDocumentMetrics(rows)
    || rows.some(row => !documents.some(({ index }) => index === row.index)))) return null;
  const combined = [...findings];
  for (const { file, index } of documents) {
    const data = rows?.find(row => row.index === index);
    if (data && Boolean(data.pages) !== file.name.endsWith('.pdf')) return null;
    if (data?.empty && !data.illustrated && file.name.endsWith('.docx')) {
      combined.push({ index, reason: 'manuscript-empty', state: 'rejected' });
      continue;
    }
    for (const [reason, matches] of Object.entries(signals)) {
      if (!matches(data)) continue;
      combined.push({ index, reason, state: 'review', ...(data && { words: data.words, pages: data.pages }) });
    }
  }
  return combined;
}
