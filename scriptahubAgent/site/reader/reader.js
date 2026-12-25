import { readerMessages } from '../assets/i18n/locales/reader.js';
import { labels as bookLabels } from '../assets/i18n/locales/content-v2.js';
import { controlText, nextTheme, themeTitle } from '../assets/i18n/controls.js';
import { i18n, selectedLanguage, saveLanguage } from '../assets/i18n/languages.js';
import { homeLabels, accountLabels } from '../assets/i18n/locales/common.js';
const CDN = {
  pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.min.mjs',
  pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38/pdf.worker.min.mjs',
  jszip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
  epub: 'https://cdn.jsdelivr.net/npm/epubjs@0.3.93/dist/epub.min.js'
};

const app = document.querySelector('[data-reader-app]');
const stage = document.querySelector('[data-reader-stage]');
const loading = document.querySelector('[data-reader-loading]');
const titleNode = document.querySelector('[data-reader-title]');
const formatNode = document.querySelector('[data-reader-format]');
const statusNode = document.querySelector('[data-reader-status]');
const locationNode = document.querySelector('[data-reader-location]');
const originalLink = document.querySelector('[data-reader-original]');
const downloadLink = document.querySelector('[data-reader-download]');
const backLink = document.querySelector('[data-reader-back]');
const languageWrap = document.querySelector('[data-reader-language-wrap]');
const languageSelect = document.querySelector('[data-reader-language]');
const pdfControls = document.querySelector('[data-reader-pdf-controls]');
const readingControls = document.querySelector('[data-reader-reading-controls]');
const textControls = document.querySelector('[data-reader-text-controls]');
const zoomControls = document.querySelector('[data-reader-zoom-controls]');
const previousButton = document.querySelector('[data-reader-previous]');
const nextButton = document.querySelector('[data-reader-next]');
const pageInput = document.querySelector('[data-reader-page]');
const pageTotal = document.querySelector('[data-reader-page-total]');
const readingPreviousButton = document.querySelector('[data-reader-reading-previous]');
const readingNextButton = document.querySelector('[data-reader-reading-next]');
const virtualPageNode = document.querySelector('[data-reader-virtual-page]');
const seekInput = document.querySelector('[data-reader-seek]');
const textSmallerButton = document.querySelector('[data-reader-text-smaller]');
const textLargerButton = document.querySelector('[data-reader-text-larger]');
const zoomOutButton = document.querySelector('[data-reader-zoom-out]');
const zoomInButton = document.querySelector('[data-reader-zoom-in]');
const sizeButton = document.querySelector('[data-reader-text-size]');
const fitButton = document.querySelector('[data-reader-fit]');
const themeButton = document.querySelector('[data-reader-theme]');
const resetButton = document.querySelector('[data-reader-reset]');
const audioWrap = document.querySelector('[data-reader-audio]');
const audioPlayer = document.querySelector('[data-reader-audio-player]');

resetButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2.6 7M3 4v7h7"/></svg>';
downloadLink.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>';
originalLink.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7"/></svg>';

const query = new URLSearchParams(window.location.search);
const uiLanguage = i18n.resolve(query.get('lang'), query.get('language'), selectedLanguage());
document.documentElement.lang = uiLanguage;
const translate = i18n.dictionary(readerMessages);
const t = (key, values) => translate(uiLanguage, key, values);
const pageLabel = (page, total) => t('Page') + ' ' + page + ' ' + t('of {total}', { total });
const aliases = { 'Next reading page':'Next page', 'Previous reading page':'Previous page' };
for (const node of app.querySelectorAll('[aria-label]')) {
  const name = node.getAttribute('aria-label');
  const label = name === 'Download PDF' ? bookLabels[uiLanguage][2] : t(controlText(uiLanguage, aliases[name] || name));
  node.setAttribute('aria-label', label);
  if (node.title) node.title = label;
}
fitButton.textContent = t('Fit width');
statusNode.textContent = t('Finding the best available edition…');
loading.querySelector('p').textContent = t('Preparing your reading edition…');
document.querySelector('.reader-page-label').firstChild.textContent = t('Page') + ' ';
const homeLink = document.querySelector('[data-reader-home]');
if (homeLink) {
  const labels = homeLabels;
  const chosen = uiLanguage;
  homeLink.href = new URL(`../index.html?lang=${chosen}`, location.href).href;
  homeLink.title = labels[chosen];
  homeLink.setAttribute('aria-label', labels[chosen]);
}
const validTypes = ['html', 'epub', 'pdf'];
const preferenceKey = 'axiologic-reader:preferences:v1';
const siteThemeKey = 'scripta-site-theme';
const sourceFromParam = (name) => query.get(name) ? new URL(query.get(name), window.location.href).href : '';
const supplied = Object.fromEntries([...validTypes, 'audio'].map((type) => [type, sourceFromParam(type)]));
const title = query.get('title') || 'ScriptaHub · ' + t('Reader');
const readingMode = query.get('mode') === 'ten-minute' ? 'ten-minute' : 'full';
const sourceId = query.get('id') || supplied.html || supplied.epub || supplied.pdf || title;
const progressKey = `axiologic-reader:progress:v1:${sourceId}`;
const isLocalFilePreview = window.location.protocol === 'file:';

function sharedSiteTheme() {
  try { const theme=window.localStorage.getItem(siteThemeKey);return ['light','orange','nord','dark','dark-orange'].includes(theme)?theme:'light'; } catch { return 'light'; }
}

function saveSharedSiteTheme(theme) {
  try { window.localStorage.setItem(siteThemeKey, theme); } catch { /* Storage is optional. */ }
}
const defaultFontSize = 1.16;
const boundedFontSize = value => Math.max(defaultFontSize * .8, Math.min(defaultFontSize * 1.5, Number(value) || defaultFontSize));

const directory = query.get('book');
const bookContext = directory && !isLocalFilePreview
  ? import('../assets/catalogue-client.js').then(({ catalogue }) => catalogue('reader', { directory })).catch(() => null)
  : Promise.resolve(null);

function configureLanguageSelector(context) {
  const reading = globalThis.ScriptaReading;
  if (!context?.book || !languageWrap || !languageSelect || !reading) return;
  try {
    const { book, supportedLanguages } = context;
    const preferred = reading.locale(query.get('language'));
    const historicalEdition = query.get('pdf')?.match(/\/edition-files\/edition-(\d+)\//);
    downloadLink.download = reading.pdfDownloadName(reading.localized(book.title, preferred), historicalEdition?.[1]);
    const format = query.get('format') || (readingMode === 'ten-minute' ? 'short' : 'read');
    const words = reading.labels[uiLanguage];
    document.documentElement.lang = uiLanguage;
    languageSelect.setAttribute('aria-label', words.language);
    languageSelect.innerHTML = supportedLanguages.map(({ code, name }) => `<option value="${escapeHtml(code)}"${code === uiLanguage ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('');
    languageWrap.hidden = false;
    const notice = document.querySelector('[data-reader-translation-notice]');
    if (notice && !reading.available(book, uiLanguage, format)) {
      notice.textContent = reading.unavailableMessage(uiLanguage);
      notice.href = reading.requestUrl(book, uiLanguage, format, uiLanguage, new URL('../', location.href), preferred).href;
      notice.hidden = false;
    }

    languageSelect.addEventListener('change', () => {
      const url = reading.readingUrl(book, languageSelect.value, format, languageSelect.value, new URL('../', location.href), preferred);
      if (url && query.get('view') === 'suggest') url.searchParams.set('view', 'suggest');
      if (url) {
        saveLanguage(languageSelect.value);
        window.location.href = url.href;
      }
      else languageSelect.value = uiLanguage;
    });
  } catch {
    // The reader stays usable if the catalogue is unavailable.
  }
}

const state = {
  type: '',
  source: '',
  progress: readStored(progressKey, {}),
  preferences: { ...readStored(preferenceKey, {}), fontSize: boundedFontSize(readStored(preferenceKey, {}).fontSize), theme: sharedSiteTheme().startsWith('dark') ? 'night' : 'paper' },
  pdf: { document: null, page: 1, zoom: 1.15, fit: true, task: null, native: false, source: '' },
  epub: { book: null, rendition: null },
  htmlFrame: null,
  htmlSaveTimer: 0
};

function readStored(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function store(key, value) {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* Private browsing can deny storage. */ }
}

function saveProgress(update = {}) {
  state.progress = { ...state.progress, ...update, type: state.type, source: state.source, updatedAt: Date.now() };
  store(progressKey, state.progress);
}

function savePreferences() {
  store(preferenceKey, state.preferences);
}

function setStatus(message, location = '') {
  statusNode.textContent = t(message);
  locationNode.textContent = t(location);
}

function showLoading(message = t('Preparing your reading edition…')) {
  loading.hidden = false;
  loading.querySelector('p').textContent = message;
}

function hideLoading() { loading.hidden = true; }

function showError(message) {
  loading.hidden = true;
  stage.innerHTML = `<div class="reader-error"><p>${escapeHtml(t(message))}</p>${state.source ? `<p><a href="${escapeAttribute(state.source)}" target="_blank" rel="noreferrer">${escapeHtml(t('Open the original file'))} →</a></p>` : ''}</div>`;
  setStatus('This edition could not be opened here.');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' })[character]);
}

function escapeAttribute(value) { return escapeHtml(value); }

function candidateFor(source, extension) {
  if (!source) return '';
  const url = new URL(source);
  url.pathname = url.pathname.replace(/\.pdf$/i, extension);
  return url.href;
}

async function fetchWithTimeout(url, options = {}, timeout = 4500) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function exists(url, timeout = 4500) {
  if (!url) return false;
  try {
    const response = await fetchWithTimeout(url, { method: 'HEAD', cache: 'no-store' }, timeout);
    if (response.ok) return true;
    if (response.status !== 405 && response.status !== 501) return false;
    const fallback = await fetchWithTimeout(url, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' }, timeout);
    return fallback.ok || fallback.status === 206;
  } catch {
    return false;
  }
}

function publishedSource(source) {
  if (!source || !directory || !/^books\/[^/]+$/.test(directory)) return false;
  const url = new URL(source);
  const scope = new URL(`../${directory}/`, location.href);
  return url.origin === scope.origin && url.pathname.startsWith(scope.pathname);
}

async function resolveResources() {
  if (isLocalFilePreview) {
    return {
      html: supplied.html || candidateFor(supplied.pdf, '.html'),
      epub: supplied.epub,
      pdf: supplied.pdf
    };
  }
  const candidates = {
    html: supplied.html || candidateFor(supplied.pdf, '.html'),
    epub: supplied.epub || (directory ? '' : candidateFor(supplied.pdf, '.epub')),
    pdf: supplied.pdf
  };

  const tested = await Promise.all(Object.entries(candidates).map(async ([type, url]) => [type, url, publishedSource(url) || await exists(url)]));
  const available = Object.fromEntries(tested.map(([type, url, available]) => [type, available ? url : '']));

  // Some static hosts do not implement HEAD. A passed-in PDF is still worth attempting.
  if (!available.pdf && supplied.pdf) available.pdf = supplied.pdf;
  return available;
}

async function resolveAudio() {
  const candidates = (directory ? [supplied.audio] : [
    supplied.audio,
    candidateFor(supplied.pdf, '.m4a'),
    candidateFor(supplied.pdf, '.mp3'),
    candidateFor(supplied.pdf, '.ogg')
  ]).filter(Boolean);
  for (const candidate of candidates) {
    if (publishedSource(candidate) || await exists(candidate, 2500)) return candidate;
  }
  return '';
}

function setControls(type) {
  pdfControls.hidden = type !== 'pdf';
  readingControls.hidden = type === 'pdf';
  zoomControls.hidden = type !== 'pdf';
  textControls.hidden = type === 'pdf';
  formatNode.textContent = t(type === 'epub'
    ? 'Reflowable EPUB edition'
    : type === 'html'
      ? readingMode === 'ten-minute' ? 'Adaptable 10-minute synthesis' : 'Adaptable web edition'
      : 'PDF edition');
}

function updateReadingProgress(position, page, total) {
  const safePosition = Math.max(0, Math.min(1, Number(position) || 0));
  const safeTotal = Math.max(1, Math.round(Number(total) || 1));
  const safePage = Math.max(1, Math.min(safeTotal, Math.round(Number(page) || Math.ceil(safePosition * safeTotal) || 1)));
  seekInput.value = String(safePosition * 100);
  virtualPageNode.textContent = pageLabel(safePage, safeTotal);
  readingPreviousButton.disabled = safePosition <= 0;
  readingNextButton.disabled = safePosition >= .9999;
  return { position: safePosition, page: safePage, total: safeTotal };
}

function htmlScrollRoot() {
  return state.htmlFrame?.hasAttribute('srcdoc') ? state.htmlFrame.contentDocument?.scrollingElement : null;
}

function updateHtmlProgress(position, root) {
  const total = Math.max(1, Math.ceil(root.scrollHeight / Math.max(1, root.clientHeight)));
  const page = Math.min(total, Math.floor(root.scrollTop / Math.max(1, root.clientHeight)) + 1);
  return updateReadingProgress(position, page, total);
}

function applyTheme() {
  app.dataset.theme = state.preferences.theme;
  const appearance = sharedSiteTheme();
  document.documentElement.dataset.theme = appearance;
  app.dataset.appearance = appearance;
  app.dataset.accent = appearance;
  app.dataset.darkAccent = appearance;
  const icon = state.preferences.theme === 'night'
    ? '<path d="M20.5 13a8.5 8.5 0 0 1-9.5-9.5A8.5 8.5 0 1 0 20.5 13Z"/>'
    : '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>';
  themeButton.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>`;
  themeButton.title = themeTitle(uiLanguage, appearance);
  themeButton.setAttribute('aria-label', themeButton.title);
  postHtmlFrameSettings();
  if (state.type === 'epub' && state.epub.rendition) {
    state.epub.rendition.themes.override('color', getComputedStyle(app).getPropertyValue('--reader-ink').trim());
    state.epub.rendition.themes.override('background', getComputedStyle(app).getPropertyValue('--reader-paper').trim());
  }
}

function applyTextSize() {
  app.style.setProperty('--reader-font-size', `${state.preferences.fontSize}rem`);
  postHtmlFrameSettings();
  if (state.type === 'epub' && state.epub.rendition) state.epub.rendition.themes.fontSize(`${state.preferences.fontSize * 1.24}rem`);
  sizeButton.textContent = `${Math.round(state.preferences.fontSize / defaultFontSize * 100)}%`;
  textSmallerButton.disabled = Math.round(state.preferences.fontSize / defaultFontSize * 100) <= 80;
  textLargerButton.disabled = Math.round(state.preferences.fontSize / defaultFontSize * 100) >= 150;
}

function resetDisplay() {
  state.preferences.fontSize = 1.16;
  state.pdf.fit = true;
  applyTextSize();
  if (state.type === 'pdf') renderPdfPage(state.pdf.page);
  savePreferences();
}

function changeTextSize(delta) {
  if (state.type === 'pdf') {
    state.pdf.fit = false;
    state.pdf.zoom = Math.max(.55, Math.min(3, state.pdf.zoom + delta * .14));
    renderPdfPage(state.pdf.page);
  } else {
    state.preferences.fontSize = boundedFontSize(Number((state.preferences.fontSize + delta * .058).toFixed(4)));
    applyTextSize();
    savePreferences();
  }
}

function usableBackHref() {
  const explicitBack = query.get('back');
  if (explicitBack) return new URL(explicitBack, window.location.href).href;
  if (document.referrer && new URL(document.referrer).origin === window.location.origin) return document.referrer;
  return '../index.html';
}

function prepareBookDocument(sourceDocument, sourceUrl, embeddedBookCsp) {
  const {head, body, documentElement} = sourceDocument;
  sourceDocument.querySelectorAll('base, meta[http-equiv], script, iframe, object, embed').forEach(node => node.remove());
  for (const link of sourceDocument.querySelectorAll('link')) {
    if (!link.relList.contains('stylesheet')) link.remove();
  }
  const policy = sourceDocument.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = embeddedBookCsp;
  const base = sourceDocument.createElement('base');
  base.href = sourceUrl;
  const fallback = sourceDocument.createElement('style');
  const stylesheet = new URL('./reader.css?v=book-styles-4', location.href);
  fallback.textContent = `@import url("${stylesheet}") layer(scriptahubDefaults);`;
  head.prepend(policy, base, fallback);

  const content = body.querySelector('[data-reader-content], article, main, .edition-reading') || body;
  content.setAttribute('data-reader-book-content', '');
  body.classList.add('reader-html-content');
  documentElement.setAttribute('data-reader-app', '');
  documentElement.dataset.readerBookTheme = state.preferences.theme;
  const presentation = head.querySelector('meta[name="scriptahub-reader-presentation"]')?.content.split(/\s+/) ?? [];
  if (presentation.includes('reflow')) body.classList.add('reader-manuscript-reflow');
  if (presentation.includes('readable')) body.classList.add('reader-manuscript-readable');
  for (const marker of ['data-pdf-fidelity', 'data-validatebook-root', 'data-pdf-layout']) {
    if (content.hasAttribute(marker) && !body.hasAttribute(marker)) body.setAttribute(marker, content.getAttribute(marker));
  }
  return '<!doctype html>' + documentElement.outerHTML;
}

async function renderHtml(url) {
  showLoading(t('Loading {format}…', {format:'HTML'}));
  if (isLocalFilePreview || new URL(url).protocol === 'file:') {
    renderLocalHtml(url);
    return;
  }
  const [response, {embeddedBookCsp}] = await Promise.all([
    fetch(url), import('./book-document-policy.js')
  ]);
  if (!response.ok) throw new Error(`The HTML edition returned ${response.status}.`);
  const sourceUrl = response.url || url;
  const sourceDocument = new DOMParser().parseFromString(await response.text(), 'text/html');
  const frame = document.createElement('iframe');
  frame.className = 'reader-html-frame';
  frame.title = title;
  frame.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.srcdoc = prepareBookDocument(sourceDocument, sourceUrl, embeddedBookCsp);
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, {once:true}));
  state.htmlFrame = frame;
  stage.replaceChildren(frame);
  await loaded;
  const book = frame.contentDocument;
  const scrollRoot = htmlScrollRoot();
  const content = book?.querySelector('[data-reader-book-content]');
  if (!scrollRoot || !content) throw new Error('The HTML edition could not be displayed.');
  book.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link) return;
    const target = new URL(link.getAttribute('href'), sourceUrl);
    const fragment = target.hash;
    target.hash = '';
    if (fragment && target.href === new URL(sourceUrl).href.split('#')[0]) {
      event.preventDefault();
      let id = fragment.slice(1);
      try { id = decodeURIComponent(id); } catch { /* Use the literal identifier. */ }
      book.getElementById(id)?.scrollIntoView();
    }
  });
  for (const link of book.querySelectorAll('a[href]')) {
    try {
      const href = new URL(link.getAttribute('href'), sourceUrl);
      if (['http:', 'https:', 'mailto:', 'tel:'].includes(href.protocol)) {
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
        continue;
      }
    } catch { /* Invalid author link. */ }
    link.removeAttribute('href');
  }
  postHtmlFrameSettings();
  await book.fonts.ready;
  const restore = Number(state.progress.htmlPosition) || 0;
  scrollRoot.scrollTop = Math.max(0, (scrollRoot.scrollHeight - scrollRoot.clientHeight) * restore);
  setStatus(restore ? 'Resumed where you left off.' : 'Reading position is saved on this device.',
    restore ? `${Math.round(restore * 100)}%` : 'Beginning');
  updateHtmlProgress(restore, scrollRoot);
  highlightAnnotationPassage(content);
  book.addEventListener('scroll', scheduleHtmlSave, { passive: true });
  frame.contentWindow.addEventListener('resize', scheduleHtmlSave);
  stage.dispatchEvent(new Event('reader-content-ready'));
  hideLoading();
}

function renderLocalHtml(url) {
  const frame = document.createElement('iframe');
  frame.className = 'reader-html-frame';
  frame.src = url;
  frame.title = title;
  state.htmlFrame = frame;
  stage.replaceChildren(frame);
  frame.addEventListener('load', () => {
    postHtmlFrameSettings(true);
    hideLoading();
    const restored = Number(state.progress.htmlPosition) || 0;
    setStatus(restored > 0 ? 'Resumed where you left off.' : 'Reading position is saved on this device.', restored > 0 ? `${Math.round(restored * 100)}%` : 'Beginning');
  }, { once: true });
}

function postHtmlFrameSettings(includePosition = false) {
  if (!state.htmlFrame?.contentWindow) return;
  if (state.htmlFrame.hasAttribute('srcdoc')) {
    const root = state.htmlFrame.contentDocument?.documentElement;
    if (!root?.hasAttribute('data-reader-app')) return;
    root.dataset.readerBookTheme = state.preferences.theme;
    root.style.setProperty('--reader-book-scale', String(state.preferences.fontSize / defaultFontSize));
    return;
  }
  state.htmlFrame.contentWindow.postMessage({
    type: 'axiologic-reader-settings',
    fontSize: state.preferences.fontSize * 1.24,
    theme: state.preferences.theme,
    position: includePosition ? Number(state.progress.htmlPosition) || 0 : undefined
  }, '*');
}

function turnReadingPage(direction) {
  const root = htmlScrollRoot();
  if (root) {
    root.scrollBy({top: direction * root.clientHeight * .9, behavior: 'smooth'});
    return;
  }
  if (state.htmlFrame?.contentWindow) {
    state.htmlFrame.contentWindow.postMessage({ type: 'axiologic-reader-page', direction }, '*');
    return;
  }
  if (state.type === 'html') {
    stage.scrollBy({ top: direction * stage.clientHeight * .9, behavior: 'smooth' });
    return;
  }
  if (state.type === 'epub') {
    const action = direction < 0 ? 'prev' : 'next';
    state.epub.rendition?.[action]?.();
  }
}

function seekReading(position) {
  const safePosition = Math.max(0, Math.min(1, Number(position) || 0));
  if (state.type === 'pdf') {
    const total = state.pdf.document?.numPages || Number(pageInput.max) || state.pdf.page || 1;
    renderPdfPage(Math.max(1, Math.round(safePosition * Math.max(0, total - 1)) + 1));
    return;
  }
  const root = htmlScrollRoot();
  if (root) {
    root.scrollTo({top: (root.scrollHeight - root.clientHeight) * safePosition, behavior: 'smooth'});
    return;
  }
  if (state.htmlFrame?.contentWindow) {
    state.htmlFrame.contentWindow.postMessage({ type: 'axiologic-reader-seek', position: safePosition }, '*');
    return;
  }
  if (state.type === 'html') {
    stage.scrollTo({ top: (stage.scrollHeight - stage.clientHeight) * safePosition, behavior: 'smooth' });
    return;
  }
  if (state.type === 'epub' && state.epub.book?.locations?.length()) {
    state.epub.rendition.display(state.epub.book.locations.cfiFromPercentage(safePosition));
  }
}

function scheduleHtmlSave() {
  window.clearTimeout(state.htmlSaveTimer);
  state.htmlSaveTimer = window.setTimeout(() => {
    const root = htmlScrollRoot();
    if (!root) return;
    const available = root.scrollHeight - root.clientHeight;
    const position = available > 0 ? root.scrollTop / available : 0;
    saveProgress({ htmlPosition: Math.max(0, Math.min(1, position)) });
    const metrics = updateHtmlProgress(position, root);
    setStatus('Reading position saved.', `${Math.round(metrics.position * 100)}% · ${pageLabel(metrics.page, metrics.total)}`);
  }, 180);
}

function loadScript(url, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const finish = (callback, value) => {
      window.clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      callback(value);
    };
    script.src = url;
    script.async = true;
    script.onload = () => finish(resolve);
    script.onerror = () => finish(reject, new Error('The reading engine could not be loaded.'));
    const timer = window.setTimeout(() => {
      script.remove();
      finish(reject, new Error('The reading engine took too long to respond.'));
    }, timeout);
    document.head.append(script);
  });
}

async function renderEpub(url) {
  showLoading(t('Loading {format}…', {format:'EPUB'}));
  if (!window.JSZip) await loadScript(CDN.jszip);
  if (!window.ePub) await loadScript(CDN.epub);
  stage.innerHTML = '<div class="reader-epub" data-reader-epub></div>';
  const target = stage.querySelector('[data-reader-epub]');
  state.epub.book = window.ePub();
  await state.epub.book.open(url);
  state.epub.rendition = state.epub.book.renderTo(target, { width: '100%', height: '100%', manager: 'continuous', flow: 'scrolled-doc' });
  await state.epub.book.ready;
  applyTheme();
  applyTextSize();
  await state.epub.rendition.display(state.progress.epubCfi || undefined);
  state.epub.rendition.on('relocated', (location) => {
    const progress = state.epub.book.locations?.length() ? state.epub.book.locations.percentageFromCfi(location.start?.cfi) : location.start?.percentage;
    saveProgress({ epubCfi: location.start?.cfi, epubPosition: Number.isFinite(progress) ? progress : undefined });
    const label = Number.isFinite(progress) ? `${Math.round(progress * 100)}%` : 'Reading position saved.';
    updateReadingProgress(progress, Math.round((progress || 0) * 100) + 1, 101);
    setStatus('Reading position saved.', label);
  });
  if (state.progress.epubCfi) setStatus('Resumed where you left off.', state.progress.epubPosition ? `${Math.round(state.progress.epubPosition * 100)}%` : '');
  else setStatus('Reading position is saved on this device.', 'Beginning');
  hideLoading();
}

async function renderPdf(url) {
  showLoading(t('Loading {format}…', {format:'PDF'}));
  if (isLocalFilePreview || new URL(url).protocol === 'file:') {
    renderNativePdf(url);
    hideLoading();
    return;
  }
  const pdfjsLib = await Promise.race([
    import(CDN.pdf),
    new Promise((_, reject) => window.setTimeout(() => reject(new Error('The PDF engine took too long to respond.')), 10000))
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = CDN.pdfWorker;
  state.pdf.document = await pdfjsLib.getDocument({ url }).promise;
  state.pdf.page = Math.min(Math.max(1, Number(state.progress.pdfPage) || 1), state.pdf.document.numPages);
  pageInput.max = state.pdf.document.numPages;
  pageTotal.textContent = t('of {total}', {total:state.pdf.document.numPages});
  await renderPdfPage(state.pdf.page);
  hideLoading();
}

async function renderPdfPage(pageNumber) {
  if (state.pdf.native) {
    renderNativePdfPage(pageNumber);
    return;
  }
  const pdf = state.pdf.document;
  if (!pdf) return;
  const requestedPage = Math.max(1, Math.min(pdf.numPages, Number(pageNumber) || 1));
  state.pdf.task?.cancel?.();
  const page = await pdf.getPage(requestedPage);
  const unscaled = page.getViewport({ scale: 1 });
  const fitScale = Math.max(.3, (stage.clientWidth - 32) / unscaled.width);
  const scale = state.pdf.fit ? fitScale : state.pdf.zoom;
  const viewport = page.getViewport({ scale });
  const outputScale = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width * outputScale);
  canvas.height = Math.floor(viewport.height * outputScale);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  const pageView = document.createElement('div');
  pageView.className = 'reader-pdf-page';
  pageView.append(canvas);
  stage.replaceChildren(pageView);
  const context = canvas.getContext('2d', { alpha: false });
  state.pdf.task = page.render({ canvasContext: context, transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0], viewport });
  try { await state.pdf.task.promise; } catch (error) { if (error?.name !== 'RenderingCancelledException') throw error; return; }
  state.pdf.page = requestedPage;
  pageInput.value = requestedPage;
  previousButton.disabled = requestedPage <= 1;
  nextButton.disabled = requestedPage >= pdf.numPages;
  const location = pageLabel(requestedPage, pdf.numPages);
  const resumed = requestedPage === Number(state.progress.pdfPage);
  saveProgress({ pdfPage: requestedPage });
  seekInput.value = String(pdf.numPages > 1 ? ((requestedPage - 1) / (pdf.numPages - 1)) * 100 : 0);
  setStatus(resumed ? 'Resumed where you left off.' : 'Reading position saved.', location);
}

function renderNativePdf(url) {
  state.pdf.native = true;
  state.pdf.source = url;
  state.pdf.page = Math.max(1, Number(state.progress.pdfPage) || 1);
  pageInput.removeAttribute('max');
  pageTotal.textContent = '';
  renderNativePdfPage(state.pdf.page);
}

function renderNativePdfPage(pageNumber) {
  const requestedPage = Math.max(1, Number(pageNumber) || 1);
  const source = new URL(state.pdf.source);
  const zoom = state.pdf.fit ? 'page-width' : `${Math.round(state.pdf.zoom * 100)}`;
  source.hash = `page=${requestedPage}&zoom=${zoom}`;
  const frame = document.createElement('iframe');
  frame.className = 'reader-native-pdf';
  frame.src = source.href;
  frame.title = `${title}, PDF · ${t('Page')} ${requestedPage}`;
  stage.replaceChildren(frame);
  state.pdf.page = requestedPage;
  pageInput.value = requestedPage;
  previousButton.disabled = requestedPage <= 1;
  nextButton.disabled = false;
  saveProgress({ pdfPage: requestedPage });
  seekInput.value = '0';
  setStatus('This PDF has no adaptable HTML edition available.', `${t('Page')} ${requestedPage}`);
}

function setupAudio(url) {
  if (!url) return;
  audioWrap.hidden = false;
  audioPlayer.src = url;
  audioPlayer.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(Number(state.progress.audioTime)) && state.progress.audioTime > 0) audioPlayer.currentTime = state.progress.audioTime;
  }, { once: true });
  audioPlayer.addEventListener('timeupdate', () => saveProgress({ audioTime: audioPlayer.currentTime }), { passive: true });
  audioPlayer.addEventListener('pause', () => saveProgress({ audioTime: audioPlayer.currentTime }));
}

function resetProgress() {
  if (!window.confirm(t('Start this edition from the beginning? Your saved position will be cleared.'))) return;
  state.progress = {};
  try { window.localStorage.removeItem(progressKey); } catch { /* Storage is optional. */ }
  if (state.type === 'pdf') renderPdfPage(1);
  const root = htmlScrollRoot();
  if (root) root.scrollTo({top: 0, behavior: 'smooth'});
  else state.htmlFrame?.contentWindow?.postMessage({ type: 'axiologic-reader-reset' }, '*');
  if (state.type === 'epub') state.epub.rendition?.display();
  if (!audioPlayer.paused) audioPlayer.pause();
  audioPlayer.currentTime = 0;
  setStatus('Started again.', 'Beginning');
}

function bindControls() {
  previousButton.addEventListener('click', () => renderPdfPage(state.pdf.page - 1));
  nextButton.addEventListener('click', () => renderPdfPage(state.pdf.page + 1));
  pageInput.addEventListener('change', () => renderPdfPage(pageInput.value));
  readingPreviousButton.addEventListener('click', () => turnReadingPage(-1));
  readingNextButton.addEventListener('click', () => turnReadingPage(1));
  seekInput.addEventListener('input', () => seekReading(Number(seekInput.value) / 100));
  textSmallerButton.addEventListener('click', () => changeTextSize(-1));
  textLargerButton.addEventListener('click', () => changeTextSize(1));
  zoomOutButton.addEventListener('click', () => changeTextSize(-1));
  zoomInButton.addEventListener('click', () => changeTextSize(1));
  sizeButton.addEventListener('click', resetDisplay);
  fitButton.addEventListener('click', () => { state.pdf.fit = true; renderPdfPage(state.pdf.page); });
  themeButton.addEventListener('click', () => {
    const next = nextTheme(sharedSiteTheme());
    saveSharedSiteTheme(next);
    state.preferences.theme = next.startsWith('dark') ? 'night' : 'paper';
    applyTheme();
    savePreferences();
  });
  resetButton.addEventListener('click', resetProgress);
  document.addEventListener('keydown', (event) => {
    if (state.type !== 'pdf' || event.target.matches('input, textarea')) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); renderPdfPage(state.pdf.page - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); renderPdfPage(state.pdf.page + 1); }
  });
  window.addEventListener('resize', () => { if (state.type === 'pdf' && state.pdf.fit) renderPdfPage(state.pdf.page); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProgress(); });
  window.addEventListener('pagehide', () => saveProgress());
  window.addEventListener('message', (event) => {
    if (event.source !== state.htmlFrame?.contentWindow || event.data?.type !== 'axiologic-reader-progress') return;
    const position = Math.max(0, Math.min(1, Number(event.data.position) || 0));
    const metrics = updateReadingProgress(position, event.data.page, event.data.total);
    saveProgress({ htmlPosition: metrics.position });
    setStatus('Reading position saved.', `${Math.round(metrics.position * 100)}% · ${pageLabel(metrics.page, metrics.total)}`);
  });
}

async function start() {
  document.title = `${title} · ${t('Reader')} · ScriptaHub`;
  titleNode.textContent = title;
  backLink.href = usableBackHref();
  applyTheme();
  applyTextSize();
  bindControls();
  void bookContext.then(configureLanguageSelector);
  const resources = await resolveResources();
  const type = validTypes.find((candidate) => resources[candidate]);
  if (!type) {
    showError('No compatible HTML, EPUB or PDF edition was found for this reader link.');
    return;
  }
  state.type = type;
  state.source = resources[type];
  originalLink.href = resources.pdf || resources[type];
  if (resources.pdf) { downloadLink.href = resources.pdf; downloadLink.hidden = false; }
  else downloadLink.hidden = true;
  setControls(type);
  try {
    if (type === 'html') await renderHtml(state.source);
    else if (type === 'epub') await renderEpub(state.source);
    else await renderPdf(state.source);
    resolveAudio().then(setupAudio).catch(() => {});
  } catch (error) {
    console.error(`Reader could not load the ${type} edition.`, error);
    if (type !== 'pdf' && resources.pdf) {
      state.type = 'pdf';
      state.source = resources.pdf;
      setControls('pdf');
      setStatus('The adaptable edition was unavailable. Opening the PDF instead…');
      try {
        await renderPdf(resources.pdf);
        resolveAudio().then(setupAudio).catch(() => {});
        return;
      } catch (pdfError) {
        console.error('Reader could not load the PDF fallback.', pdfError);
      }
    }
    showError(error?.message === 'The HTML edition could not be displayed.' ? error.message : 'This edition could not be loaded.');
  }
}

start().catch((error) => {
  console.error('Reader could not start.', error);
  showError('The reader could not be started.');
});

// Keep account navigation available without loading the catalogue application shell.
const readerAccount = document.querySelector('[data-reader-account]');
if (readerAccount) {
  const language = uiLanguage;
  const labels = accountLabels;
  readerAccount.title = labels[language] || labels.en;
  readerAccount.setAttribute('aria-label', readerAccount.title);
  readerAccount.href = `../account/index.html?lang=${encodeURIComponent(language)}`;
}

// Review links keep passage context in the fragment, out of HTTP request logs.
function highlightAnnotationPassage(content) {
  const anchor=new URLSearchParams(location.hash.slice(1)), quote=anchor.get('quote');
  if(!quote)return;
  const doc = content.ownerDocument;
  const excluded = 'script,style,noscript,iframe,form,nav,header,footer';
  const walker = doc.createTreeWalker(content, NodeFilter.SHOW_TEXT, node => {
    const ignored = node.parentElement.closest(excluded);
    return ignored && ignored !== content && content.contains(ignored) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const text=nodes.map(node=>node.data).join(''),prefix=anchor.get('prefix')||'',suffix=anchor.get('suffix')||'';
  const matches=[];let offset=text.indexOf(quote);
  while(offset!==-1){if((!prefix||text.slice(Math.max(0,offset-prefix.length),offset)===prefix)&&(!suffix||text.slice(offset+quote.length,offset+quote.length+suffix.length)===suffix))matches.push(offset);offset=text.indexOf(quote,offset+1);}
  if(matches.length!==1){setStatus('The original passage cannot be identified uniquely in this edition. Review the saved quotation.','Passage changed');return;}
  const range=doc.createRange();let total=0,started=false;
  for(const node of nodes){const end=total+node.textContent.length;
    if(!started&&matches[0]<end){range.setStart(node,matches[0]-total);started=true;}
    if(started&&matches[0]+quote.length<=end){range.setEnd(node,matches[0]+quote.length-total);const selection=doc.getSelection();selection.removeAllRanges();selection.addRange(range);range.startContainer.parentElement.scrollIntoView({block:'center'});setStatus('Selected passage from the proposal.','Review');return;}total=end;
  }
}
