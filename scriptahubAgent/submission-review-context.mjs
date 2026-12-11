import { submissionFields } from './securityFirewall-scan.mjs';

export function findingSummaries(findings) {
  return findings.map(({ reason, field, index, page }) => ({
    reason, ...(typeof field === 'string' && { field }), ...(Number.isSafeInteger(index) && { index }),
    ...(Number.isSafeInteger(page) && page > 0 && { page }),
  }));
}

const contextLength = 80;
const excerptPart = value => value.toWellFormed().replace(/\s+/gu, ' ');

export function reviewFindings(findings, metadata) {
  const summaries = findingSummaries(findings);
  const fields = submissionFields(metadata);
  return summaries.map((finding, i) => {
    const { start, end } = findings[i].range ?? {};
    const text = Object.hasOwn(fields, finding.field) ? fields[finding.field] : undefined;
    if (typeof text !== 'string' || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
        || start < 0 || end <= start || end > text.length) return finding;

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
