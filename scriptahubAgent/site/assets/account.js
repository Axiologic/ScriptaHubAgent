import { localizeProvider } from './i18n/provider.js';
import { accountLabels, homeLabels } from './i18n/locales/common.js';
import { selectedLanguage } from './i18n/languages.js';
import { accountLogoutPath } from './account-context.js';
(() => {
  'use strict';
  const root = new URL('../', import.meta.url);
  let language = selectedLanguage();
  function localize() {
    document.documentElement.lang = language;
    document.title = accountLabels[language] + ' · ScriptaHub';
    const homeLabel = document.querySelector('[data-account-text="home"]');
    if (homeLabel) homeLabel.textContent = homeLabels[language];
  }
  localize();
  const frame = document.querySelector('.account-security-frame');
  function syncAccountTheme() {
    try {
      const document = frame.contentDocument;
      const expected = new URL(frame.getAttribute('src'), location.href);
      const actual = new URL(frame.contentWindow.location.href);
      if (!document?.head || expected.origin !== location.origin || actual.origin !== expected.origin
        || !actual.pathname.startsWith(expected.pathname)) return;
      localizeProvider(document, language);
      document.documentElement.dataset.scriptaEmbedded = 'true';
      for (const signOut of document.querySelectorAll('.account-sign-out')) {
        signOut.setAttribute('href', accountLogoutPath(root, location.href));
        signOut.setAttribute('target', '_top');
      }
      let stylesheet = document.querySelector('[data-scriptahub-account-theme]');
      if (!stylesheet) {
        stylesheet = document.createElement('link');
        stylesheet.rel = 'stylesheet';
        stylesheet.href = new URL('assets/account-provider.css?v=uniform-controls-2', root).href;
        stylesheet.dataset.scriptahubAccountTheme = '';
      }
      // The first call may run while the iframe is still parsing its own styles.
      // Restore cascade order on load and on every application theme update.
      if (document.head.lastElementChild !== stylesheet) document.head.append(stylesheet);
      const style = getComputedStyle(window.document.documentElement);
      for (const name of ['ink', 'content', 'muted', 'panel', 'surface', 'field', 'line', 'green', 'button-bg', 'button-hover', 'button-ink', 'action-font-size', 'control-height', 'control-radius', 'control-font-size']) {
        document.documentElement.style.setProperty(`--scripta-${name}`, style.getPropertyValue(`--${name}`));
      }
      document.documentElement.style.setProperty('--scripta-font-family', style.fontFamily);
      document.documentElement.style.setProperty('--scripta-font-size', style.fontSize);
      document.documentElement.style.colorScheme = style.colorScheme;
    } catch (error) {
      // An external identity redirect cannot be styled by the embedding page.
      if (error.name !== 'SecurityError') throw error;
    }
  }
  document.addEventListener('scriptahub:language', event => {
    language = event.detail.language;
    localize();
    frame.title = accountLabels[language];
    syncAccountTheme();
  });
  frame.title = accountLabels[language];
  frame.addEventListener('load', syncAccountTheme);
  window.addEventListener('resize', syncAccountTheme);
  new MutationObserver(syncAccountTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
  syncAccountTheme();
})();
