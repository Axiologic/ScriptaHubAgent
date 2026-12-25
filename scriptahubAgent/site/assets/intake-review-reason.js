import { languages as dashboardLanguages } from './i18n/languages.js';
import { labels, reasons, details } from './i18n/locales/intake-review.js';

function column(messages, index) {
  return Object.fromEntries(Object.entries(messages).map(([key, row]) => [key, row[index]]));
}

export const copy = Object.fromEntries(dashboardLanguages.map((lang, index) => [lang, {
  ...column(labels, index),
  reasons: column(reasons, index),
  details: column(details, index),
}]));

export function intakeReviewDetail(code, language = 'en') {
  const local = (copy[language] || copy.en).details;
  return Object.hasOwn(local, code) ? local[code] : undefined;
}

export function findingMessage(finding, language = 'en') {
  const text = copy[language] || copy.en;
  const { reasons } = text;
  if (finding.reason?.startsWith('manuscript-') && Object.hasOwn(reasons, finding.reason) && Number.isSafeInteger(finding.words)) {
    const counts = [text.words + ': ' + finding.words];
    if (finding.pages) counts.push(text.pages + ': ' + finding.pages);
    return reasons[finding.reason] + ' ' + counts.join(' · ');
  }
  const detail = intakeReviewDetail(finding.detail, language);
  const category = Object.hasOwn(reasons, finding.category) ? reasons[finding.category] : '';
  if (detail) return [detail, category].filter(Boolean).join(' ');
  return Object.hasOwn(reasons, finding.reason) ? reasons[finding.reason] : text.unknown;
}
