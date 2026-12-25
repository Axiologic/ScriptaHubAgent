import { statusMessages } from './i18n/locales/status.js';
import { i18n } from './i18n/languages.js';
const translate = i18n.dictionary(statusMessages);
export const t = key => translate(document.documentElement.lang, key);
