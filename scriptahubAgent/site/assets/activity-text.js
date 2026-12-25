import { i18n } from './i18n/languages.js';
import { renderNotice } from './i18n/notice.js';
import { activityMessages } from './i18n/locales/activity.js';
import { copy } from './intake-review-reason.js';

const messages = new Map(activityMessages.map(row => [row[0], row]));
export const activityText = (lang, key, values) => i18n.translate(messages, lang, key, values);

// Older notifications stored English labels. Match only application messages and numeric
// placeholders. A book title or the explanation for a missing translation is data.
const numeric = activityMessages.filter(([key]) => key.includes('{')).map(([key]) => {
  const pattern = key.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
    .replace('{date}', '(?<date>\\d{4}-\\d{2}-\\d{2})')
    .replace(/\{(days|count)\}/g, '(?<$1>\\d+)');
  return { key, pattern: new RegExp('^' + pattern + '$') };
});

function localLabel(source, lang) {
  if (messages.has(source)) return activityText(lang, source);
  for (const { key, pattern } of numeric) {
    const match = pattern.exec(source);
    if (match) return activityText(lang, key, match.groups);
  }
  return source;
}

function reviewMessage(source, lang) {
  const local = copy[lang] || copy.en;
  for (const group of ['reasons', 'details']) {
    for (const [key, english] of Object.entries(copy.en[group])) {
      source = source.replaceAll(english, local[group][key]);
    }
  }
  return source.replace(/\b(Words|Pages): (\d+)/g, (_, label, count) =>
    (label === 'Words' ? local.words : local.pages) + ': ' + count);
}

export function localizedNotice(item, lang) {
  if (item.i18n) {
    const content = renderNotice(item.i18n, lang);
    return content ? { ...item, ...content } : item;
  }
  // Existing messages in the inbox predate translation keys.
  const title = localLabel(item.title, lang);
  let message = item.message;
  if (!message || message === item.title) message = title;
  else if (/^(Manuscript|Book proposal|Submission|Your submission) /.test(item.title)) {
    message = reviewMessage(localLabel(message, lang), lang);
  } else if (item.title === 'Book published with incomplete translations') {
    message = message.replace(/^Partially completed\. Published languages:/, activityText(lang, 'Partially completed. Published languages:'))
      .replace('. Not published:', '. ' + activityText(lang, 'Not published:'));
  } else if (item.title === 'Request restored' || item.title === 'Animation suggestion declined') {
    const translated = localLabel(message, lang);
    message = translated !== message ? translated : message.split(/(?<=\.) /).map(part => localLabel(part, lang)).join(' ');
  } else if (!/^(Your book |Your animation is ready|You were added)/.test(item.title)
      || (item.title === 'You were added as a book collaborator' && message === 'Open My Books to see your books.')) {
    message = localLabel(message, lang);
  }
  return { ...item, title, message };
}
