import { i18n } from './languages.js';
import { activityLabels } from './locales/activity.js';
import { copy, findingMessage } from '../intake-review-reason.js';

const labels = new Map(Object.entries(activityLabels));

// Only known codes and counts may leave quarantine. Never send the excerpt or filename.
export function reviewParams(findings) {
  const unique = new Map();
  for (const { reason, detail, category, words, pages } of findings) {
    const safe = {};
    if (Object.hasOwn(copy.en.reasons, reason)) safe.reason = reason;
    if (Object.hasOwn(copy.en.details, detail)) safe.detail = detail;
    if (Object.hasOwn(copy.en.reasons, category)) safe.category = category;
    if (Number.isSafeInteger(words)) safe.words = words;
    if (Number.isSafeInteger(pages)) safe.pages = pages;
    unique.set(findingMessage(safe), safe);
  }
  return { findings: [...unique.values()] };
}

export function renderNotice({ key, params = {} }, language) {
  const t = name => i18n.translate(labels, language, name, params);
  const titleKey = ['contributionReward', 'correctionReward'].includes(key) ? 'awarded'
    : key === 'missingCredits' ? 'restored' : key;
  if (!labels.has(titleKey)) return null;
  const title = t(titleKey);
  let message = title;
  if (Array.isArray(params.findings)) {
    message = params.findings.map(item => findingMessage(item, language)).join(' ') || t('openDashboard');
  } else if (params.book) message = params.book;
  else if (key === 'collaborator') message = t('openBooks');
  else if (titleKey !== key) message = t(key);
  else if (key === 'partial') {
    message = [t('publishedLanguages'), params.published + '.', t('omittedLanguages'), params.omitted + '.'].join(' ');
  } else if (key === 'restored') {
    message = [t(params.cancelled ? 'processingCancelled' : 'processingFailed'), t('restoredText'),
      params.refunded && t('debitReversed'), t('retry')].filter(Boolean).join(' ');
  } else if (labels.has(key + 'Text')) {
    message = t(key + 'Text') + (params.refunded ? ' ' + t('refunded') : '');
  }
  return { title, message: message.slice(0, 4000) };
}

export function notice(key, params = {}) {
  const data = { key, params };
  return { ...renderNotice(data, 'en'), i18n: data };
}
