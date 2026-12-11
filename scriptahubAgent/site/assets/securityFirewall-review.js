import { contributionFieldLabels } from './dashboard-copy.js?v=securityFirewall-context-1';

const copy = {
  en: {
    title: 'Submission checks', empty: 'No submissions are waiting for review.',
    waiting: 'Waiting for securityFirewall', review: 'Needs review', rejected: 'Rejected',
    approve: 'Approve request', reject: 'Reject request', confirm: 'Approve this request and allow it to enter processing?',
    inspect: 'Preview attachment', inspectText: 'Read full field', previous: 'Previous', next: 'Next', loading: 'Loading preview…',
    reasons: {
      sexually_explicit: 'Possible sexually explicit content.',
      graphic_violence: 'Possible graphic violence.',
      violent_extremism: 'Possible violent extremist material.',
      hate_or_harassment: 'Possible hate or harassment.',
      sexual_exploitation: 'Possible sexual exploitation.',
      self_harm: 'Possible encouragement of self-harm.',
      dangerous_activity: 'Possible instructions for serious harm.',
      privacy_or_abuse: 'Possible abuse of private information.',
      harmful_advice: 'Possible harmful advice.',
      'classification-uncertain': 'The text needs editorial review.',
      'visual-review-required': 'The attachment needs visual review.',
      'password-protected': 'Upload a copy of the document without a password.',
      malware: 'Malware was detected in an attachment.',
      macros: 'An attachment contains macro commands.',
      'active-pdf': 'The PDF contains an executable action.',
      'active-office': 'The Word document contains active content.',
      'embedded-content': 'The file contains embedded attachments or objects.',
      'inspection-incomplete': 'The attachment could not be fully inspected.',
      'invalid-pdf': 'The PDF structure could not be verified.',
      'invalid-word-document': 'The Word document structure could not be verified.',
      'control-characters': 'A form field contains unsupported control characters.',
      'format-mismatch': 'The file format does not match the permitted upload type.',
      'unsupported-doc-format': 'Upload this document as PDF or DOCX.',
      'cost-changed': 'The credit cost changed. Submit the request again with the current cost.',
      'account-unavailable': 'The submitting account is no longer active.',
      'book-unavailable': 'The submitting account no longer has access to this book or the book is unavailable.',
      'book-changed': 'The book or its proposed changes have changed. Reopen the current edition before submitting again.',
      'declined-by-reviewer': 'An administrator declined this submission after review.',
    },
  },
  ro: {
    title: 'Verificarea cererilor', empty: 'Nicio cerere în așteptarea verificării.',
    waiting: 'Așteaptă verificarea securityFirewall', review: 'Necesită verificare', rejected: 'Respinsă',
    approve: 'Aprobă cererea', reject: 'Respinge cererea', confirm: 'Aprobi cererea și permiți trimiterea ei la procesare?',
    inspect: 'Previzualizează atașamentul', inspectText: 'Vezi textul complet', previous: 'Anterior', next: 'Următor', loading: 'Se încarcă previzualizarea…',
    reasons: {
      sexually_explicit: 'Posibil conținut sexual explicit.',
      graphic_violence: 'Posibilă violență grafică.',
      violent_extremism: 'Posibil conținut extremist violent.',
      hate_or_harassment: 'Posibilă incitare la ură sau hărțuire.',
      sexual_exploitation: 'Posibilă exploatare sexuală.',
      self_harm: 'Posibilă încurajare a autovătămării.',
      dangerous_activity: 'Posibile instrucțiuni care pot provoca vătămări grave.',
      privacy_or_abuse: 'Posibil abuz de informații private.',
      harmful_advice: 'Posibile sfaturi periculoase.',
      'classification-uncertain': 'Textul necesită o verificare editorială.',
      'visual-review-required': 'Atașamentul necesită verificare vizuală.',
      'password-protected': 'Încarcă o copie a documentului fără parolă.',
      malware: 'securityFirewall a detectat malware într-un atașament.',
      macros: 'Un atașament conține macrocomenzi.',
      'active-pdf': 'PDF-ul conține o acțiune executabilă.',
      'active-office': 'Documentul Word conține conținut activ.',
      'embedded-content': 'Fișierul conține atașamente sau obiecte încorporate.',
      'inspection-incomplete': 'Atașamentul nu a putut fi inspectat complet.',
      'invalid-pdf': 'Structura PDF-ului nu a putut fi verificată.',
      'invalid-word-document': 'Structura documentului Word nu a putut fi verificată.',
      'control-characters': 'Un câmp conține caractere de control neacceptate.',
      'format-mismatch': 'Formatul fișierului nu corespunde tipului permis.',
      'unsupported-doc-format': 'Încarcă acest document în format PDF sau DOCX.',
      'cost-changed': 'Costul în credite s-a schimbat. Trimite din nou cererea la costul curent.',
      'account-unavailable': 'Contul de pe care s-a trimis cererea nu mai este activ.',
      'book-unavailable': 'Cartea nu mai este disponibilă sau contul care a trimis cererea nu mai are acces la ea.',
      'book-changed': 'Cartea sau modificările propuse s-au schimbat. Deschide ediția curentă înainte de a trimite din nou cererea.',
      'declined-by-reviewer': 'Un administrator a respins cererea după verificare.',
    },
  },
};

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
        const picture = element('img', undefined, 'security-firewall-preview-image');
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

export function renderSecurityFirewall(items, { element, card, button, mutate, requestTypes, t, date, confirmDecision, loadPreview }) {
  const language = document.documentElement.lang;
  const text = copy[language] || copy.en;
  const container = element('section', undefined, 'dashboard-change-group');
  container.append(element('h2', text.title));
  if (!items.length) container.append(element('p', text.empty, 'dashboard-empty'));
  for (const item of items) {
    const status = item.state === 'waiting_for_security_firewall' ? text.waiting : text[item.state];
    const row = card(t(requestTypes[item.kind] || 'Library feedback'), status, date(item.createdAt), 'h3');
    const fields = new Set();
    for (const finding of item.findings) {
      const reason = text.reasons[finding.reason];
      if (!reason) continue;
      const attachment = Number.isSafeInteger(finding.index) ? (language === 'ro' ? 'Atașamentul ' : 'Attachment ') + (finding.index + 1) : '';
      const page = finding.page ? (language === 'ro' ? 'Pagina ' : 'Page ') + finding.page : '';
      row.append(element('p', [attachment, page, reason].filter(Boolean).join(' · '), 'dashboard-meta'));
      if (confirmDecision && finding.field) {
        const field = fieldLabel(finding.field, item.kind, t, language);
        const context = element('dl', undefined, 'dashboard-contribution-facts');
        const pair = element('div');
        const excerpt = element('dd', finding.excerpt || (language === 'ro' ? 'Fragment indisponibil.' : 'Excerpt unavailable.'));
        excerpt.dir = 'auto';
        pair.append(element('dt', field), excerpt);
        context.append(pair);
        row.append(context);
        fields.add(finding.field);
      }
    }
    if (confirmDecision && item.state === 'review') {
      const options = { element, button, loadPreview, text };
      for (const field of fields) {
        const label = fieldLabel(field, item.kind, t, language);
        row.append(...preview(item, { field }, text.inspectText + ' · ' + label, label, options));
      }
      for (const { index, name } of item.reviewAttachments ?? []) {
        row.append(...preview(item, { index }, text.inspect + ' · ' + name, name, options));
      }
      const reject = button(text.reject, () => mutate('/intake-review', { submissionId: item.submissionId, decision: 'reject' }, [reject, approve]));
      const approve = button(text.approve, async () => {
        if (await confirmDecision(text.approve, text.confirm)) {
          await mutate('/intake-review', { submissionId: item.submissionId, decision: 'approve' }, [reject, approve]);
        }
      });
      const actions = element('div', undefined, 'account-settings-actions');
      actions.append(reject, approve);
      row.append(actions);
    }
    container.append(row);
  }
  return container;
}
