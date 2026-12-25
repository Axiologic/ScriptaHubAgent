import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { dashboardLanguages, dashboardText } from '../site/assets/dashboard-copy.js';
import { activityMessages } from '../site/assets/i18n/locales/activity.js';
import { localizedNotice } from '../site/assets/activity-text.js';
import { findingMessage } from '../site/assets/intake-review-reason.js';
import { statusMessages } from '../site/assets/i18n/locales/status.js';

const source = path => readFileSync(new URL('../site/' + path, import.meta.url), 'utf8');
const fields = text => (text.match(/\{\w+\}/g) || []).sort();

test('progress and notification dictionaries cover all languages and preserve fields', () => {
  for (const rows of [activityMessages, statusMessages]) {
    assert.equal(new Set(rows.map(row => row[0])).size, rows.length);
    for (const row of rows) {
      assert.equal(row.length, dashboardLanguages.length, row[0]);
      for (const text of row) {
        assert.ok(text.trim(), row[0]);
        assert.deepEqual(fields(text), fields(row[0]), text);
      }
    }
  }
  const keys = new Set(statusMessages.map(row => row[0]));
  for (const file of ['assets/status.js', 'assets/book-release-status-view.js', 'status.html']) {
    for (const [,key] of source(file).matchAll(/(?:\bt\('|data-progress-text=")([^'"]+)['"]/g)) {
      assert.ok(keys.has(key), key);
    }
  }
});

test('notifications preserve titles and localize review findings, dates and amounts', () => {
  const finding = { reason: 'manuscript-short', words: 125, pages: 2 };
  const reminders = new Set();
  for (const lang of dashboardLanguages) {
    const local = (title, message) => localizedNotice({title, message}, lang);
    assert.equal(local('Your book update was published', 'Corrections approved').message, 'Corrections approved');
    assert.equal(local('Manuscript needs review', findingMessage(finding)).message, findingMessage(finding, lang));
    const reminder = local('Points expiration reminder (3 days)',
      '10 contribution points expire on 2026-03-03 (UTC). Check your points balance in My account.');
    reminders.add(reminder.message);
    assert.match(reminder.title, /3/);
    assert.ok(reminder.message.includes('2026-03-03') && reminder.message.includes('10'));
    assert.match(local('Points awarded','Your contribution earned 42 points.').message, /42/);
    assert.match(dashboardText(lang, '{first}–{last} of {total} users', {first:1,last:5,total:20}), /1–5.*20/);
  }
  assert.equal(reminders.size, dashboardLanguages.length);
});

test('browser notifications follow the site language even on an English browser', () => {
  const worker = source('notification-worker.js');
  const prompts = new Set();
  for (const lang of dashboardLanguages) {
    const self = { location: {href:'https://example.org/notification-worker.js?lang=' + lang},
      navigator: {language:'en-US'}, installNotificationWorker: options => prompts.add(options.text) };
    runInNewContext(worker, { self, URL, importScripts(path) {
      if (path.startsWith('./')) runInNewContext(source(path), { self });
    } });
  }
  assert.equal(prompts.size, dashboardLanguages.length);
});

test('shared library resolves regional variants, substitutions, fallback and Polish plurals', async () => {
  const {createI18n} = await import('../site/assets/i18n/index.js');
  const i18n = createI18n(['en','pl']);
  const t = i18n.dictionary([['{n} books','Książki: {n}'], ['Only English']]);
  assert.equal(i18n.resolve('de','PL-pl'), 'pl');
  assert.equal(t('pl-PL','{n} books',{n:2}), 'Książki: 2');
  assert.equal(t('pl','Only English'), 'Only English');
  assert.equal(t('de','{n} books',{n:4}), '4 books');
  assert.equal(i18n.date('pl', undefined), '');
  assert.equal(i18n.date('en', 'invalid'), '');
  assert.ok(i18n.date('en', 0, {timeZone:'UTC'}).includes('1970'));
  assert.equal(i18n.numbers('pl').format(1.5), '1,5');
  const forms = {one:'kredyt', few:'kredyty', other:'kredytów'};
  assert.deepEqual([1,2,12,22].map(n=>i18n.plural('pl',n,forms)),['kredyt','kredyty','kredytów','kredyty']);
});

test('translation keys work independently of the fallback text and preserve user content', async () => {
  const {notice, reviewParams} = await import('../site/assets/i18n/notice.js');
  const finding = {reason:'manuscript-short', words:125, pages:2, excerpt:'private excerpt', fileName:'sensitive.pdf'};
  const review = notice('manuscriptReview', reviewParams([finding,finding]));
  assert.doesNotMatch(JSON.stringify(review), /sensitive|private/);
  const title = 'Corrections approved';
  const award = notice('contributionReward', {count:42});
  for (const language of dashboardLanguages) {
    const local = item => localizedNotice({...item,title:'fallback',message:'old wording'},language);
    assert.equal(local(review).message, findingMessage(finding,language));
    assert.equal(local(notice('published',{book:title})).message,title);
    assert.equal(local(award).message, localizedNotice({title:award.title,message:award.message},language).message);
    assert.match(local(notice('expiry',{days:3,date:'2027-01-02',count:10})).message,/2027-01-02/);
    assert.ok(local(notice('partial',{published:'en',omitted:'ro — reason'})).message.includes('ro — reason'));
    assert.equal(local({i18n:{key:'unknown'}}).title,'fallback');
  }
});

test('all feature dictionaries have eight translations and matching keys', async () => {
  const { readdirSync } = await import('node:fs');
  const root = new URL('../site/assets/i18n/locales/', import.meta.url);
  for (const file of readdirSync(root)) {
    if (!file.endsWith('.js') || file === 'push.js') continue;
    const dictionaries = await import(new URL(file, root));
    for (const [name, group] of Object.entries(dictionaries)) {
      const label = file + ' / ' + name;
      if (Object.hasOwn(group, 'en')) {
        for (const lang of dashboardLanguages) {
          const value = group[lang];
          assert.ok(value, label + ' / ' + lang);
          if (typeof value === 'object') assert.deepEqual(Object.keys(value).sort(), Object.keys(group.en).sort(), label);
        }
      } else {
        for (const row of Object.values(group)) {
          assert.equal(row.length, dashboardLanguages.length, label);
          for (const value of row) {
            assert.ok(value.trim(), label);
            assert.deepEqual(fields(value), fields(row[0]), label);
          }
        }
      }
    }
  }
});
