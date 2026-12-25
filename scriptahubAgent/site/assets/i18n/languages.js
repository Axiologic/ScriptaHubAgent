import { createI18n } from './index.js';

// Column order for the ScriptaHub dictionaries.
export const languages = Object.freeze(['en', 'ro', 'fr', 'de', 'es', 'pt', 'it', 'pl']);
export const i18n = createI18n(languages);
const preference = 'scripta-language';

export function selectedLanguage() {
  let stored;
  try { stored = localStorage.getItem(preference); } catch { /* Optional storage. */ }
  return i18n.resolve(new URL(location.href).searchParams.get('lang'),
    document.body?.dataset.bookLanguage, stored, ...(navigator.languages || [navigator.language]));
}

export function currentLanguage() {
  return i18n.resolve(document.documentElement.lang);
}

export function saveLanguage(language) {
  try { localStorage.setItem(preference, i18n.resolve(language)); } catch { /* Optional storage. */ }
}
