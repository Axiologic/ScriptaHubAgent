import { labels, unavailableLabels, languageNames, preparationLabels } from './i18n/locales/reading.js';
/* Shared reading routing: prefer the requested language, then English or another available edition. */
(() => {
  "use strict";
  const supported = Object.keys(labels);
  const locale = (value) => supported.includes(value) ? value : "en";
  const formatName = (value) => value === "short" ? "short" : "read";
  const available = (book, language, format = "read") => Boolean(book?.editions?.[language]?.[formatName(format) === "short" ? "shortContent" : "fullContent"]);
  const editionLanguage = (book, language, key = "book") => [language, "en", ...Object.keys(book.editions || {})].find(code => book.editions?.[code]?.[key]);
  const localized = (value, language) => value?.[language] || value?.en || Object.values(value || {}).find(Boolean) || "";
  const requestUrl = (book, language, format, uiLanguage, siteRoot, source = "") => {
    const url = new URL("translate/index.html", siteRoot);
    url.search = new URLSearchParams({ book: book.directory, target: locale(language), format: formatName(format), lang: locale(uiLanguage) }).toString();
    if (supported.includes(source)) url.searchParams.set("source", source);
    return url;
  };
  const readingUrl = (book, language, format, uiLanguage, siteRoot, source = "") => {
    language = locale(language);
    uiLanguage = locale(uiLanguage);
    format = formatName(format);
    language = editionLanguage(book, language, format === "short" ? "shortContent" : "fullContent");
    if (!available(book, language, format)) return null;
    const edition = book.editions[language];
    const url = new URL("reader/index.html", siteRoot);
    url.search = new URLSearchParams({ id: `${book.id}:${book.currentEdition || "edition-1"}:${language}:${format}`, book: book.directory, language, lang: uiLanguage, format, mode: format === "short" ? "ten-minute" : "full", title: `${localized(book.title, language)} · ${format === "short" ? labels[uiLanguage].short : labels[uiLanguage].full}`, html: `../${edition[format === "short" ? "shortContent" : "fullContent"]}`, back: `../${book.editions[editionLanguage(book, uiLanguage)].book}?lang=${uiLanguage}` }).toString();
    if (edition.pdf) url.searchParams.set("pdf", `../${edition.pdf}`);
    return url;
  };
  const unavailableMessage = (language, uiLanguage = language) => unavailableLabels[locale(uiLanguage)].replace('{language}', languageNames[locale(language)]);
  const pdfDownloadName = (title, editionNumber) => {
    const stem = String(title || 'book').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'book';
    return `${stem}${editionNumber ? `-edition-${editionNumber}` : ''}.pdf`;
  };
  globalThis.ScriptaReading = { labels, preparationLabels, supported, locale, formatName, available, editionLanguage, localized, requestUrl, readingUrl, unavailableMessage, pdfDownloadName };
})();
