import { copy, intakeReviewDetail } from './site/assets/intake-review-reason.js';
import { submissionFields } from './inputGuard-scan.mjs';

export function findingSummaries(findings, files) {
  return findings.map(({ reason, field, index, page, detail, category, fileName, words, pages }) => ({
    reason, ...(Number.isSafeInteger(words) && { words, pages }), ...(intakeReviewDetail(detail) && { detail }),
    ...(['uncertain-text-score', 'uncertain-image-score'].includes(detail) && Object.hasOwn(copy.en.reasons, category) && { category }),
    ...(Number.isSafeInteger(index) && (files?.[index]?.originalName || fileName) && { fileName: files?.[index]?.originalName || fileName }),
    ...(typeof field === 'string' && { field }), ...(Number.isSafeInteger(index) && { index }),
    ...(Number.isSafeInteger(page) && page > 0 && { page }),
  }));
}

const contextLength = 80;
const excerptPart = value => value.toWellFormed().replace(/\s+/gu, ' ');

export function reviewFindings(findings, metadata, files) {
  const summaries = findingSummaries(findings, files);
  const fields = submissionFields(metadata);
  return summaries.map((finding, i) => {
    const { range, excerpt: fragment, score } = findings[i];
    const { start, end } = range ?? {};
    if (Number.isFinite(score) && score >= 0 && score <= 1) finding.score = score;
    if (Number.isSafeInteger(finding.index) && files?.[finding.index] &&
        Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end > start &&
        typeof fragment === 'string' && fragment.length === end - start) {
      return { ...finding, range: { start, end }, excerpt: fragment };
    }
    const text = Object.hasOwn(fields, finding.field) ? fields[finding.field] : undefined;
    if (typeof text !== 'string' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
        || start < 0 || end <= start || end > text.length) return finding;

    if (finding.score !== undefined) return { ...finding, range: { start, end }, excerpt: text.slice(start, end).toWellFormed() };
    const before = Math.max(0, start - contextLength);
    const after = Math.min(text.length, end + contextLength);
    const match = excerptPart(text.slice(start, end));
    const marked = match.length > contextLength * 2
      ? match.slice(0, contextLength).toWellFormed() + '…' + match.slice(-contextLength).toWellFormed()
      : match;
    const excerpt = (before ? '…' : '') + excerptPart(text.slice(before, start))
      + marked + excerptPart(text.slice(end, after)) + (after < text.length ? '…' : '');
    return { ...finding, excerpt: excerpt.trim() };
  });
}
