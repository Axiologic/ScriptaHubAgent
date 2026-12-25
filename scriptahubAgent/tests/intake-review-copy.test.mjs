import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardLanguages } from '../site/assets/dashboard-copy.js';
import { details, labels, reasons } from '../site/assets/i18n/locales/intake-review.js';
import { findingMessage, intakeReviewDetail } from '../site/assets/intake-review-reason.js';

test('review messages cover every dashboard language', () => {
  for (const group of [details, labels, reasons]) {
    for (const [key, row] of Object.entries(group)) {
      assert.equal(row.length, dashboardLanguages.length, key);
      assert.ok(row.every(value => value.trim()), key);
    }
  }
  dashboardLanguages.forEach((lang, i) => {
    for (const [reason, row] of Object.entries(reasons)) {
      assert.equal(findingMessage({ reason }, lang), row[i]);
    }
    for (const [code, row] of Object.entries(details)) {
      assert.equal(intakeReviewDetail(code, lang), row[i]);
    }
  });
});

test('manuscript counts follow the UI language and omit unknown pagination', () => {
  const finding = { reason: 'manuscript-short', words: 125, pages: 2 };
  const expected = {
    en: 'Words: 125 · Pages: 2', ro: 'Cuvinte: 125 · Pagini: 2',
    fr: 'Mots: 125 · Pages: 2', de: 'Wörter: 125 · Seiten: 2',
    es: 'Palabras: 125 · Páginas: 2', pt: 'Palavras: 125 · Páginas: 2',
    it: 'Parole: 125 · Pagine: 2', pl: 'Słowa: 125 · Strony: 2',
  };
  for (const lang of dashboardLanguages) {
    assert.ok(findingMessage(finding, lang).endsWith(expected[lang]));
  }
  assert.match(findingMessage({ reason: 'manuscript-no-text', words: 0 }, 'de'), /Wörter: 0$/);
  assert.equal(findingMessage(finding, 'unknown'), findingMessage(finding, 'en'));
});
