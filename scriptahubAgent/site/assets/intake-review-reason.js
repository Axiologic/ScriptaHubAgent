const details = {
  'antivirus-limit': ['ClamAV reached its scan limit before checking the entire file.', 'ClamAV a atins limita de scanare înainte de a verifica tot fișierul.'],
  'pdf-text-unavailable': ['The PDF text could not be extracted in full.', 'Textul din PDF nu a putut fi extras integral.'],
  'pdf-structure-limit': [
    'The PDF structure is too large to be inspected in full.',
    'Structura PDF-ului este prea mare pentru a fi verificată integral.',
  ],
  'uncertain-image-score': ['Image classification was inconclusive.', 'Clasificarea imaginii a fost neconcludentă.'],
  'image-format': ['The image format could not be classified.', 'Formatul imaginii nu a permis clasificarea.'],
  'no-page-text': ['No selectable text was found on this PDF page.', 'Pagina PDF nu conține text selectabil.'],
  'page-render': ['The PDF page could not be rendered for inspection.', 'Pagina PDF nu a putut fi randată pentru verificare.'],
  'image-unavailable': ['The image classifier could not complete its check.', 'Clasificatorul de imagini nu a putut termina verificarea.'],
  'document-unavailable': ['The document could not be processed for classification.', 'Documentul nu a putut fi procesat pentru clasificare.'],
  'classifier-unavailable': ['The classification process did not complete.', 'Procesul de clasificare nu s-a încheiat.'],
  'uncertain-text-score': [
    'The text classifier could not reach a confident verdict.',
    'Clasificatorul nu a avut suficientă încredere pentru a decide asupra textului.',
  ],
  'text-window-too-large': [
    'A section of text exceeds the classifier’s input capacity.',
    'Un fragment de text depășește capacitatea de analiză a clasificatorului.',
  ],
  'word-text-unavailable': [
    'Word text extraction did not produce text that the classifier could inspect.',
    'Extragerea din documentul Word nu a furnizat text care să poată fi verificat.',
  ],
  'text-classification-unavailable': [
    'The text classifier could not finish its check.',
    'Clasificatorul de text nu a putut termina verificarea.',
  ],
};

export function intakeReviewDetail(code, language = 'en') {
  return Object.hasOwn(details, code) ? details[code][language === 'ro' ? 1 : 0] : undefined;
}

export const copy = {
  en: {
    empty: 'No submissions are waiting for review.',
    review: 'Needs review',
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
      'classification-uncertain': 'Text classification was inconclusive. The specific cause was not recorded.',
      'visual-review-required': 'The attachment needs visual review.',
      'password-protected': 'This document is password protected. Upload a copy without a password.',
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
    empty: 'Nicio cerere în așteptarea verificării.',
    review: 'Necesită verificare',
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
      'classification-uncertain': 'Clasificarea textului a fost neconcludentă. Motivul exact nu a fost înregistrat.',
      'visual-review-required': 'Atașamentul necesită verificare vizuală.',
      'password-protected': 'Documentul este protejat cu parolă. Încarcă o copie fără parolă.',
      malware: 'Input Guard a detectat malware într-un atașament.',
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

export function findingMessage(finding, language = 'en') {
  const { reasons } = language === 'ro' ? copy.ro : copy.en;
  const detail = intakeReviewDetail(finding.detail, language);
  const category = Object.hasOwn(reasons, finding.category) ? reasons[finding.category] : '';
  if (detail) return [detail, category].filter(Boolean).join(' ');
  return Object.hasOwn(reasons, finding.reason) ? reasons[finding.reason]
    : language === 'ro' ? 'Motivul exact nu a fost înregistrat.' : 'The exact reason was not recorded.';
}
