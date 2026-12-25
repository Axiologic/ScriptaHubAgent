import { selectedLanguage, i18n } from './i18n/languages.js';
import { t } from './status-copy.js';

const language = selectedLanguage();
document.documentElement.lang = language;
document.title = t('Book and presentation progress') + ' · ScriptaHub';
i18n.render(document, 'data-progress-text', t);

(() => {
  const root = document.querySelector('[data-book-release-status]');
  if (!root) return;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const started = entry => entry.englishPdfReady || entry.enFullSegmentCount || entry.enShortSegmentCount || entry.roFullSegmentCount || entry.roShortSegmentCount ||
    ['en','ro'].some(lang => entry.readers?.[lang]?.['full_content.html'] || entry.readers?.[lang]?.['short_content.html']);
  const stepsDone = entry => [entry.readers?.en?.['full_content.html'], entry.readers?.en?.['short_content.html'],
    entry.readers?.ro?.['full_content.html'], entry.readers?.ro?.['short_content.html'],
    entry.englishPdfReady, entry.coverReady, entry.keywordsRefreshed].filter(Boolean).length;
  const progress = entry => {
    const translation = (locale, kind) => {
      const prefix = locale + kind;
      const total = entry[prefix + 'SegmentCount'];
      const done = entry[prefix + 'SegmentsComplete'] || 0;
      const label = t(kind === 'Full' ? 'Full translation' : 'Short translation');
      return label + ' ' + locale.toUpperCase() + ' · ' + Math.min(done, total) + '/' + total + ' · ' +
        t(done >= total ? 'Assembly and checks next' : 'Segments');
    };
    if (!entry.readers?.en?.['full_content.html']) return entry.enFullSegmentCount
      ? translation('en', 'Full') : t('Full English text conversion next');
    if (entry.roFullSegmentCount && !entry.readers?.ro?.['full_content.html']) return translation('ro', 'Full');
    if (!entry.readers?.en?.['short_content.html']) return entry.enShortSegmentCount
      ? translation('en', 'Short') : t('Ten-minute edition next') + ' · EN';
    if (!entry.readers?.ro?.['full_content.html']) return t('Full Romanian translation next');
    if (!entry.readers?.ro?.['short_content.html']) return entry.roShortSegmentCount
      ? translation('ro', 'Short') : t('Ten-minute edition next') + ' · RO';
    if (!entry.englishPdfReady) return t('New English PDF next');
    if (!entry.coverReady) return t('Cover check next');
    if (!entry.keywordsRefreshed) return entry.keywordReviewCount
      ? t('Reviewed phrases') + ': ' + entry.keywordReviewCount + ' · ' + t('Metadata and keywords') + ': 100'
      : t('Metadata and keywords') + ': ' + (entry.keywordCount || 0) + '/100';
    return t('Final checks and publication');
  };
  function render() {
    const data = window.SCRIPTA_BOOK_RELEASE_STATUS;
    if (!data) { root.textContent = t("No book progress data yet."); return; }
    const oldSearch = root.querySelector('[data-release-search]');
    const query = oldSearch?.value || '';
    const focus = document.activeElement === oldSearch;
    const openGroups = new Set([...root.querySelectorAll('details[data-release-group][open]')].map(node => node.dataset.releaseGroup));
    const rows = data.releases || [];
    const incoming = rows.filter(row => row.source?.startsWith('income/'));
    const excluded = data.excludedSources || [];
    const alreadyInstalled = excluded.filter(row => row.status === 'already-installed');
    const historicalReview = excluded.filter(row => row.status === 'historical-precursor-review');
    const installed = incoming.filter(row => row.status === 'installed');
    const preparing = incoming.filter(row => row.status !== 'installed');
    const focusSet = new Set(data.currentFocus || []);
    const active = preparing.filter(row => focusSet.has(row.source)).sort((a,b) => stepsDone(b) - stepsDone(a) || a.title.localeCompare(b.title));
    const startedOther = preparing.filter(row => started(row) && !focusSet.has(row.source));
    const waiting = preparing.filter(row => !started(row) && !focusSet.has(row.source));
    installed.sort((a,b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')));
    const completion = incoming.length ? Math.round(installed.length / incoming.length * 100) : 0;
    const item = entry => {
      const state = entry.status === 'installed' ? t("Published") : focusSet.has(entry.source) ? t("In progress now") : started(entry) ? t("Conversion started") : t("Pending");
      return `<li data-release-title="${escape(entry.title.toLocaleLowerCase(language))}"><a href="${escape(entry.bookPage)}?lang=${language}">${escape(entry.title)}</a><span class="release-state">${state}</span><small>${escape(entry.status === 'installed' ? t("EN/RO editions, cover and PDF published.") : progress(entry))}</small>${entry.status === 'installed' ? '' : `<div class="release-progress" role="meter" aria-label="${t('Steps ready')}" aria-valuemin="0" aria-valuemax="7" aria-valuenow="${stepsDone(entry)}"><span style="width:${Math.round(stepsDone(entry)/7*100)}%"></span></div><small>${stepsDone(entry)}/7 ${t('Steps ready')}</small>`}</li>`;
    };
    root.innerHTML = `<p class="status-updated">${t('Updated')}: ${escape(new Date(data.updatedAt).toLocaleString(language))} · ${t('Checked every minute')}</p>
      <div class="status-counts"><div><strong>${installed.length}</strong><span>${t('Published from income')}</span></div><div><strong>${preparing.length}</strong><span>${t('Awaiting publication')}</span></div><div><strong>${active.length}</strong><span>${t('In progress now')}</span></div><div><strong>${startedOther.length}</strong><span>${t('Other conversions started')}</span></div><div><strong>${waiting.length}</strong><span>${t('Conversion not started')}</span></div><div><strong>${incoming.length}</strong><span>${t('Total titles')}</span></div></div>
      <div class="release-overall"><strong>${t('Published share')}: ${completion}%</strong><span>${installed.length} / ${incoming.length}</span><div class="release-progress" role="meter" aria-label="${t('Published from income')}" aria-valuemin="0" aria-valuemax="${incoming.length}" aria-valuenow="${installed.length}"><span style="width:${completion}%"></span></div></div>
      <p class="status-note">${t('Sources excluded from automatic conversion')} · ${t('Already installed')}: ${alreadyInstalled.length} · ${t('Possible historical edition')}: ${historicalReview.length}</p>
      <label class="status-search">${t('Search this batch')}<input type="search" placeholder="${t('Title')}" data-release-search></label>
      <section class="status-group"><h2>${t('In progress now')} <small>${active.length}</small></h2><ul class="release-list">${active.map(item).join('') || '<li>' + t('No active conversions.') + '</li>'}</ul></section>
      <details class="status-group release-fold" data-release-group="started"><summary>${t('Other conversions started')} (${startedOther.length})</summary><ul class="release-list">${startedOther.map(item).join('')}</ul></details>
      <details class="status-group release-fold" data-release-group="waiting"><summary>${t('Conversion not started')} (${waiting.length})</summary><ul class="release-list">${waiting.map(item).join('')}</ul></details>
      <details class="status-group release-fold" data-release-group="installed"><summary>${t('Published from income')} (${installed.length})</summary><ul class="release-list">${installed.map(item).join('')}</ul></details>
      <details class="status-group release-fold" data-release-group="excluded"><summary>${t('Sources excluded from automatic conversion')} (${excluded.length})</summary><ul class="release-list">${excluded.map(entry => `<li data-release-title="${escape(entry.title.toLocaleLowerCase(language))}"><strong>${escape(entry.title)}</strong><span class="release-state">${entry.status === 'already-installed' ? t("Already installed") : t("Possible historical edition")}</span><small>${escape(entry.source)}</small></li>`).join('')}</ul></details>`;
    const search = root.querySelector('[data-release-search]');
    const applySearch = () => {
      const value = search.value.toLocaleLowerCase(language).trim();
      root.querySelectorAll('[data-release-title]').forEach(node => { node.hidden = !node.dataset.releaseTitle.includes(value); });
      if (value) root.querySelectorAll('.release-fold').forEach(node => { node.open = true; });
    };
    root.querySelectorAll('details[data-release-group]').forEach(node => { node.open = openGroups.has(node.dataset.releaseGroup); });
    search.addEventListener('input', applySearch);
    search.value = query;
    applySearch();
    if (focus) search.focus({preventScroll:true});
  }
  render();
  let refreshing = false;
  const refresh = () => {
    if (refreshing) return;
    refreshing = true;
    const script = document.createElement('script');
    script.src = `assets/book-release-status.js?t=${Date.now()}`;
    script.onload = () => { refreshing = false; script.remove(); render(); };
    script.onerror = () => { refreshing = false; script.remove(); };
    document.head.append(script);
  };
  setInterval(refresh, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
