import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { languages } from '../site/assets/i18n/languages.js';
import { sharedRows } from '../site/assets/i18n/shared.js';
import { renderLegalPage } from '../legal-page.mjs';

const site = new URL('../site/', import.meta.url);
const files = readdirSync(site, { recursive:true }).map(name => name.replaceAll('\\', '/'));
const read = file => readFileSync(new URL(file, site), 'utf8');

// Check direct UI assignments, accessible labels and the app's element helpers.
// Translation keys passed to t(), dynamic book data and CSS are not UI literals.
function literals(source) {
  const sink = /(?:\b(?:alert|confirm|prompt)\(\s*|\.(?:textContent|innerText|title|placeholder|ariaLabel)\s*=\s*|\.setAttribute\(\s*['"](?:aria-label|alt|placeholder|title)['"]\s*,\s*|\bel\(\s*['"](?:button|label|p|span|summary|h[1-6]|a|option)['"]\s*,\s*)(['"`])([^'"`\n]+)\1/gu;
  return [...source.matchAll(sink)].flatMap(match => {
    const value = match[2].trim();
    if (value === 'Aa' || value.includes('${') || !/\p{L}/u.test(value)) return [];
    return [source.slice(0,match.index).split('\n').length + ' ' + value];
  });
}

test('direct UI literals are detected outside i18n modules', () => {
  assert.deepEqual(literals("btn.textContent = 'Save';\nel('span', 'Adnotări');\nx.setAttribute('aria-label', 'Close');"),
    ['1 Save','2 Adnotări','3 Close']);
  assert.deepEqual(literals("btn.textContent = t('Save'); label.title = book.title;"), []);
  const errors = files.filter(file => file.endsWith('.js') && !file.startsWith('assets/i18n/'))
    .flatMap(file => literals(read(file)).map(value => file + ':' + value));
  assert.deepEqual(errors, []);
});

test('each static entry loads the shared localization modules', () => {
  for (const file of files.filter(file => file.endsWith('.html'))) {
    const html = read(file);
    const scripts = [...html.matchAll(/<script[^>]+src="([^"]+\.js)(?:\?[^"]*)?"/g)];
    const localized = scripts.some(([,src]) => {
      const url = new URL(src,new URL(file,site));
      return url.href.startsWith(site.href) && /from ['"][^'"]*\/i18n\//.test(readFileSync(url,'utf8'));
    });
    assert.ok(localized || /from ['"][^'"]*\/i18n\//.test(html), file);
  }
});

test('shared labels do not have a second independently maintained translation row', async () => {
  const keys = new Map(Object.entries(sharedRows));
  const sources = files.filter(file => file.startsWith('assets/i18n/locales/') && file.endsWith('.js') && !file.endsWith('/push.js'));
  for (const file of sources) {
    for (const group of Object.values(await import(new URL(file,site)))) {
      if (group.en) continue;
      for (const row of Object.values(group)) {
        const previous = keys.get(row[0]);
        if (previous) assert.equal(row,previous,file + ' / ' + row[0]);
        keys.set(row[0], row);
      }
    }
  }
});

test('legal pages preserve links and operator fields across all eight languages', async () => {
  for (const name of ['ai','notice','terms','privacy','cookies']) {
    const page = 'legal/' + name + '.html';
    const article = async lang => (await renderLegalPage(page,lang)).match(/<article[^]*?<\/article>/)[0];
    const english = await article('en');
    const markup = value => value.match(/<[^>]+>|\[[^\]]+\]/g);
    for (const lang of languages.slice(1)) {
      const localized = await article(lang);
      assert.deepEqual(markup(localized), markup(english), page + ' ' + lang);
      assert.notEqual(localized.match(/<h1>.*?<\/h1>/)[0], english.match(/<h1>.*?<\/h1>/)[0], page + ' ' + lang);
    }
  }
});

test('embedded account messages preserve addresses and counts', async () => {
  const {providerText} = await import('../site/assets/i18n/provider.js');
  const email = 'reader+profile@example.org';
  for (const language of languages.slice(1)) {
    for (const [source, value] of [
      ['We sent a code to ' + email + '.', email],
      [email + ' is now your verified sign-in email.', email],
      ['That code did not match. 3 attempts left.', '3'],
      ['Too many attempts. Wait 19 s and try again.', '19'],
      ['2 passkeys configured.', '2'],
      ['Use at least 12 characters.', '12'],
    ]) {
      const result = providerText(language, source);
      assert.notEqual(result, source);
      assert.ok(result.includes(value));
    }
  }
});

test('each language has the same creation preset positions', async () => {
  const {instructionOptions,coverOptions} = await import('../site/assets/i18n/locales/book-options.js');
  const sizes = lang => [...instructionOptions[lang].map(row => row.length),
    ...coverOptions[lang].map(row => row.split(';').length)];
  for (const lang of languages) assert.deepEqual(sizes(lang), sizes('en'));
});

test('player notices and reader statuses resolve to registered translation keys', async () => {
  const { playerMessages } = await import('../site/assets/i18n/locales/player.js');
  const { readerMessages } = await import('../site/assets/i18n/locales/reader.js');
  const keys = new Set([...playerMessages, ...readerMessages].map(row => row[0]));
  for (const file of ['assets/shf/shf-player.js', 'assets/animation.js', 'reader/reader.js']) {
    for (const [,args] of read(file).matchAll(/(?:\.notice|setStatus|showError)\(([^;]+?)\);/g)) {
      for (const [,label] of args.matchAll(/['"]([A-Z][^'"\n]+)['"]/g)) {
        assert.ok(keys.has(label), file + ' / ' + label);
      }
    }
  }
});
