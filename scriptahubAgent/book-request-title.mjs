import path from 'node:path';

const wordSegments = new Intl.Segmenter(undefined, { granularity: 'word' });

export function suppliedTitle(values) {
  return values.titles?.trim() || values.title?.trim();
}

export function provisionalTitle({ metadata, files = [] }) {
  const { kind, values } = metadata;
  const document = files.find(file => file.role !== 'cover' && file.originalName);
  const filename = document && path.basename(document.originalName.replaceAll('\\', '/'))
    .replace(/\.(pdf|docx?)$/iu, '').replace(/_+/gu, ' ');
  const brief = values.description?.trim() || values.prompt?.trim() || filename;
  const label = brief?.trim().replace(/\s+/gu, ' ') || (kind === 'manuscript' ? 'Manuscript' : 'Book proposal');
  const characters = Array.from(label);
  let title = label;
  if (characters.length > 72) {
    const limit = characters.slice(0, 72).join('').length;
    const segment = wordSegments.segment(label).containing(limit);
    const end = segment?.isWordLike && segment.index > 0 ? segment.index : limit;
    title = label.slice(0, end).trimEnd() + '…';
  }
  return title;
}
