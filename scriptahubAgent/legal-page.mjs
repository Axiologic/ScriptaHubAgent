import { i18n } from './site/assets/i18n/languages.js';
import { legalMessages } from './site/assets/i18n/locales/legal.js';
import { text as librarianLabels } from './site/assets/i18n/locales/librarian.js';
import { homeLabels, allBooksLabels, createLabels, legalFooterLabels, loginLabels } from './site/assets/i18n/locales/common.js';
import { readFile } from 'node:fs/promises';
import { LANGUAGES } from './content-book-schema.mjs';

const legalText = i18n.dictionary(legalMessages);
function localizeArticle(source, lang) {
  if (lang === 'en') return source;
  const labels = new Map([
    ['AI Librarian', librarianLabels[lang].kicker],
    ['AI transparency', legalFooterLabels[lang].ai],
    ['Legal notice', legalFooterLabels[lang].notice],
  ]);
  // Static templates only. Keep markup and link destinations unchanged.
  return source.replace(/>([^<>]+)</g, (original, text) => {
    const key = text.trim();
    const value = labels.get(key) ?? legalText(lang, key);
    if (value === key) return original;
    return original.replace(key, () => value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'));
  });
}

const pages = ['terms', 'privacy', 'cookies', 'notice', 'ai'];


const icon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const homeIcon = icon('<path d="m3 10 9-7 9 7M5 9v12h5v-7h4v7h5V9"/>');
const booksIcon = icon('<path d="M3 4h4v16H3zM9 4h4v16H9zM15 5l4-1 4 15-4 1z"/>');
const createIcon = icon('<path d="M12 5v14M5 12h14"/>');
const themeIcon = icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>');

export async function renderLegalPage(relative, requestedLanguage) {
  const page = pages.find(name => relative === `legal/${name}.html`);
  if (!page) return null;
  const source = await readFile(new URL(`./legal-content/${page}.html`, import.meta.url), 'utf8');
  const code = requestedLanguage?.toLowerCase().split('-')[0];
  const lang = Object.hasOwn(LANGUAGES, code) ? code : 'en';
  const article = localizeArticle(source, lang);
  const [, title, description] = article.match(/<h1>([^<]+)<\/h1>\s*<p>([^<]+)<\/p>/);
  const home = homeLabels[lang], books = allBooksLabels[lang], create = createLabels[lang];
  const footer = pages.map(key => legalFooterLabels[lang][key]);
  const homeUrl = `../index.html?lang=${lang}`;
  const links = pages.map((page, index) =>
    `<a data-footer-${page} data-legal-link href="${page}.html?lang=${lang}">${footer[index]}</a>`).join('');
  const options = Object.entries(LANGUAGES).map(([value, name]) =>
    `<option value="${value}"${lang === value ? ' selected' : ''}>${name}</option>`).join('');

  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <script data-site-theme-bootstrap>try{const t=localStorage.getItem("scripta-site-theme");document.documentElement.dataset.theme=["light","orange","nord","dark","dark-orange"].includes(t)?t:"light"}catch{document.documentElement.dataset.theme="light"}try{const s=Number(localStorage.getItem("scripta-site-scale-v2")||1);document.documentElement.style.setProperty("--site-scale",String(Number.isFinite(s)?Math.max(.8,Math.min(1.5,s)):1));document.documentElement.dataset.largeText=String(Number.isFinite(s)&&s>=1.25)}catch{}</script>
  <meta name="description" content="${description.replaceAll('"', '&quot;')}">
  <title>${title} · ScriptaHub</title>
  <link rel="stylesheet" href="../assets/site.css?v=uniform-controls-2">
  <link rel="stylesheet" href="../assets/controls.css?v=uniform-controls-2">
  <link rel="icon" href="../favicon.ico?v=3815ef18f3ed" sizes="16x16 32x32 48x48">
  <link rel="icon" type="image/svg+xml" href="../assets/librarian-icon.svg?v=e8ae7ba5bc92">
</head>
<body data-app-page="true" data-workflow-page="legal">
  <main class="site-shell legal-page">
    <header class="site-header header-unified">
      <a class="wordmark" href="${homeUrl}"><img class="brand-icon" src="../assets/librarian-icon.svg?v=e8ae7ba5bc92" width="34" height="34" alt="">ScriptaHub<span>.com</span></a>
      <div class="header-tools">
        <nav class="header-navigation" aria-label="${home}">
          <a class="header-home" data-home-link href="${homeUrl}" title="${home}" aria-label="${home}">${homeIcon}<span class="sr-only">${home}</span></a>
          <a class="header-all-books" data-all-books-link href="../all-books/index.html?lang=${lang}" title="${books}" aria-label="${books}">${booksIcon}<span class="sr-only">${books}</span></a>
        </nav>
        <div class="header-preferences">
          <div class="header-text-size">
            <button type="button" class="header-text-toggle" aria-label="Text size" title="Text size" aria-expanded="false" aria-controls="header-text-size-1">Aa</button>
            <div class="site-scale" id="header-text-size-1" aria-label="Site text size">
              <button type="button" data-site-smaller aria-label="Decrease site size">A−</button>
              <button type="button" data-site-size aria-label="Reset site size">100%</button>
              <button type="button" data-site-larger aria-label="Increase site size">A+</button>
            </div>
          </div>
          <div class="theme-switcher"><button type="button" data-theme-toggle aria-label="Appearance">${themeIcon}</button></div>
          <label class="language-picker"><span class="sr-only">Language</span><select data-language-select>${options}</select></label>
        </div>
        <div class="header-actions">
          <a class="header-create" data-create-link href="../create/index.html?lang=${lang}" title="${create}" aria-label="${create}">${createIcon}<span>${create}</span></a>
          <div class="header-account-menu is-pending"><a class="header-login" hidden>${loginLabels[lang][0]}</a></div>
        </div>
      </div>
    </header>
    ${article}
    <footer class="site-footer">
      <a class="footer-wordmark" href="${homeUrl}">ScriptaHub.com</a>
      <nav aria-label="Legal">${links}</nav>
      <span class="footer-status">© ${new Date().getUTCFullYear()} ScriptaHub</span>
    </footer>
  </main>
  <script type="module" src="../assets/site.js?v=i18n-1"></script>
</body>
</html>
`;
}
