// Shared by the browser forms and the server. MB denotes decimal bytes.
export const contributionAgreementVersion = '2026-12-09';
export const contributionLicence = 'CC0-1.0';
export function isPendingBookRequest(item) {
  return ['manuscript', 'book-proposal', 'fork'].includes(item.kind) && !item.bookId && !item.duplicateOf
    && ['waiting_for_security_firewall', 'review'].includes(item.state);
}

export const documentExtensions = Object.freeze(['.pdf', '.docx']);
export const documentFormatMessage = 'Only PDF and DOCX manuscripts are accepted';
const duplicateMessages = {
  en: 'You already submitted an identical request.',
  ro: 'Ai trimis deja o cerere identică.',
  fr: 'Vous avez déjà envoyé une demande identique.',
  de: 'Du hast bereits eine identische Anfrage eingereicht.',
  es: 'Ya enviaste una solicitud idéntica.',
  pt: 'Já enviaste um pedido idêntico.',
  it: 'Hai già inviato una richiesta identica.',
  pl: 'Takie samo zgłoszenie zostało już wysłane.',
};
export const duplicateContributionMessage = language => duplicateMessages[language] || duplicateMessages.en;

export const uploadLimits = Object.freeze({ count: 8, fileBytes: 50_000_000, totalBytes: 100_000_000 });
export const coverImageBytes = 10_000_000;
export const submissionBodyLimit = uploadLimits.totalBytes + coverImageBytes + 1024 * 1024;
export function hasRevisionInstructions(values) {
  return ['generate','upload'].includes(values.coverMode) || ['feedback','instructions','prompt','description'].some(field => values[field]?.trim());
}

export function validateCoverImage(file) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > coverImageBytes) {
    throw new Error('The cover image must contain data and be no larger than 10 MB.');
  }
  if (!/\.(png|jpe?g|webp)$/i.test(file.name || '')) throw new Error('Choose a PNG, JPG or WebP cover image.');
}

export function validateDocuments(files) {
  if (files.length > uploadLimits.count) throw new Error('Up to 8 documents are allowed.');
  let total = 0;
  for (const file of files) {
    if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > uploadLimits.fileBytes) {
      throw new Error('Each document must contain data and be no larger than 50 MB.');
    }
    const extension = /\.[^.]+$/.exec(file.name || '')?.[0].toLowerCase();
    if (!documentExtensions.includes(extension)) throw new Error(documentFormatMessage);
    total += file.size;
  }
  if (total > uploadLimits.totalBytes) throw new Error('Documents must not exceed 100 MB in total.');
}

export function newSubmissionId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
