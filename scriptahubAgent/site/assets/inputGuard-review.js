import { copy, findingMessage } from './intake-review-reason.js';
import { contributionFieldLabels } from './dashboard-copy.js?v=ethics-safety-2';

const holdCopy = {
  en: { held: 'Security check on hold', retry: 'Your files are saved. The next processing run will check again.', check: 'Verification needs attention. Check the scanner version and availability before retrying.',
    retryCheck: 'Retry check',
    unscanned: 'Input Guard could not check this submission. Retry asks for a new check. Reject declines the request and deletes its files. A submission that was not checked cannot be approved.',
    requested: 'A new check was requested. The next processing run will collect the result. You can still reject the request.' },
  ro: { held: 'Verificarea de securitate este suspendată', retry: 'Fișierele tale sunt păstrate. Verificarea se va relua la următoarea procesare.', check: 'Verificarea necesită atenție. Verifică versiunea și disponibilitatea scanerului înainte de a reîncerca.',
    retryCheck: 'Reia verificarea',
    unscanned: 'Input Guard nu a putut verifica această cerere. Reluarea cere o nouă verificare. Respingerea refuză cererea și îi șterge fișierele. O cerere neverificată nu poate fi aprobată.',
    requested: 'S-a cerut o nouă verificare. Următoarea procesare va prelua rezultatul. Poți în continuare să respingi cererea.' },
};
export function pendingStatus(item) {
  return item.holdReason ? (holdCopy[document.documentElement.lang] || holdCopy.en).held : 'Pending';
}

function fieldLabel(field, kind, t, language) {
  const annotation = /^annotations\.(\d+)\.(\w+)$/.exec(field);
  if (annotation) {
    const labels = { quote: 'Original passage', feedback: 'Suggested correction', sources: 'Notes' };
    const prefix = language === 'ro' ? 'Adnotarea ' : 'Annotation ';
    return prefix + (Number(annotation[1]) + 1) + ' · ' + t(Object.hasOwn(labels, annotation[2]) ? labels[annotation[2]] : annotation[2]);
  }
  if (kind === 'edit' && field === 'prompt') return t('General changes');
  return t(Object.hasOwn(contributionFieldLabels, field) ? contributionFieldLabels[field] : field);
}

function preview(item, query, label, name, { element, button, loadPreview, text }) {
  const panel = element('div');
  panel.hidden = true;
  const trigger = button(label, () => {
    panel.hidden = !panel.hidden;
    trigger.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) void show(0);
  });
  trigger.setAttribute('aria-expanded', 'false');
  async function show(unit) {
    panel.replaceChildren(element('p', text.loading, 'dashboard-meta'));
    try {
      const { text: content, image, count } = await loadPreview('/intake-preview?' + new URLSearchParams({
        submissionId: item.submissionId, ...query, unit,
      }));
      panel.replaceChildren();
      if (content) panel.append(element('p', content, 'dashboard-meta'));
      if (image) {
        const picture = element('img', undefined, 'input-guard-preview-image');
        picture.src = 'data:image/png;base64,' + image;
        picture.alt = name;
        panel.append(picture);
      }
      if (count > 1) {
        const controls = element('div', undefined, 'account-settings-actions');
        const previous = button(text.previous, () => show(unit - 1));
        const next = button(text.next, () => show(unit + 1));
        previous.disabled = unit === 0;
        next.disabled = unit + 1 === count;
        controls.append(previous, element('span', (unit + 1) + ' / ' + count, 'dashboard-meta'), next);
        panel.append(controls);
      }
    } catch (error) {
      panel.replaceChildren(element('p', error.message, 'dashboard-meta'));
    }
  }
  return [trigger, panel];
}

export function renderInputGuard(items, { element, card, button, mutate, requestTypes, t, date, confirmDecision, loadPreview }) {
  const language = document.documentElement.lang;
  const text = { ...(copy[language] || copy.en), ...(holdCopy[language] || holdCopy.en) };
  const container = element('section', undefined, confirmDecision ? 'dashboard-change-group' : 'dashboard-book-list');
  if (confirmDecision) {
    container.append(element('h2', t('Ethics & safety')));
    if (!items.length) container.append(element('p', text.empty, 'dashboard-empty'));
  }
  for (const item of items) {
    const status = item.holdReason ? text.held : item.state === 'rejected' ? t('Rejected')
      : confirmDecision && item.state === 'review' ? text.review : t('Pending');
    const row = card(item.title || t(requestTypes[item.kind] || 'Library feedback'), status, date(item.createdAt), 'h3', item);
    if (item.holdReason) {
      const { submissionId, holdId, retryRequested } = item;
      const explanation = holdId ? retryRequested ? text.requested : text.unscanned : text.check;
      row.append(element('p', confirmDecision ? explanation : text.retry, 'dashboard-meta'));
      if (confirmDecision && holdId) {
        const decide = decision => () => mutate('/intake-hold', { submissionId, holdId, decision });
        const actions = element('div', undefined, 'account-settings-actions');
        if (!retryRequested) actions.append(button(text.retryCheck, decide('retry')));
        actions.append(button(text.reject, decide('reject')));
        row.append(actions);
      }
      container.append(row);
      continue;
    }
    const fields = new Set();
    for (const finding of item.findings) {
      const reason = findingMessage(finding, language);
      const attachment = Number.isSafeInteger(finding.index)
        ? (language === 'ro' ? 'Atașamentul ' : 'Attachment ') + (finding.index + 1) : '';
      const page = finding.page ? (language === 'ro' ? 'Pagina ' : 'Page ') + finding.page : '';
      const score = confirmDecision && Number.isFinite(finding.score)
        ? (language === 'ro' ? 'Scor MiniLM ' : 'MiniLM score ') +
          finding.score.toLocaleString(language, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) : '';
      row.append(element('p', [attachment, finding.fileName, page, reason, score].filter(Boolean).join(' · '), 'dashboard-meta'));
      if (confirmDecision && finding.range && finding.excerpt) {
        const { start, end } = finding.range;
        const field = finding.field ? fieldLabel(finding.field, item.kind, t, language) + ' · ' : '';
        const label = field + (language === 'ro' ? 'Fragment analizat · caracterele ' : 'Text assessed · characters ');
        row.append(element('strong', label + (start + 1) + '–' + end + (page ? ' · ' + page : ''), 'dashboard-meta'));
        const passage = element('blockquote', finding.excerpt, 'input-guard-excerpt');
        passage.dir = 'auto';
        row.append(passage);
      }
      if (confirmDecision && finding.field) {
        const field = fieldLabel(finding.field, item.kind, t, language);
        fields.add(finding.field);
        if (finding.range) continue;
        const context = element('dl', undefined, 'dashboard-contribution-facts');
        const pair = element('div');
        const excerpt = element('dd', finding.excerpt || (language === 'ro' ? 'Fragment indisponibil.' : 'Excerpt unavailable.'));
        excerpt.dir = 'auto';
        pair.append(element('dt', field), excerpt);
        context.append(pair);
        row.append(context);
      }
    }
    if (confirmDecision && item.state === 'review' && item.reviewId) {
      const options = { element, button, loadPreview, text };
      for (const field of fields) {
        const label = fieldLabel(field, item.kind, t, language);
        row.append(...preview(item, { field }, text.inspectText + ' · ' + label, label, options));
      }
      for (const { index, name } of item.reviewAttachments ?? []) {
        row.append(...preview(item, { index }, text.inspect + ' · ' + name, name, options));
      }
      const request = { submissionId: item.submissionId, reviewId: item.reviewId };
      const controls = [button(text.reject, () => mutate('/intake-review', { ...request, decision: 'reject' }, controls))];
      controls.push(button(text.approve, async () => {
        if (await confirmDecision(text.approve, text.confirm)) {
          await mutate('/intake-review', { ...request, decision: 'approve' }, controls);
        }
      }));
      const actions = element('div', undefined, 'account-settings-actions');
      actions.append(...controls);
      row.append(actions);
    }
    container.append(row);
  }
  return container;
}
