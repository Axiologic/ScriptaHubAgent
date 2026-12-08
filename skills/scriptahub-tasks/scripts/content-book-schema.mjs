export const LANGUAGES = { en: 'English', fr: 'Français', de: 'Deutsch', es: 'Español', pt: 'Português', it: 'Italiano', ro: 'Română', pl: 'Polski' };

export function readingEditionEntries(editions) {
  return Object.entries(editions || {}).filter(([, edition]) => edition?.fullContent);
}

export function missingEditionFormat(previous, candidate) {
  for (const [language, formats] of Object.entries(previous || {})) {
    for (const format of Object.keys(formats)) {
      if (typeof candidate?.[language]?.[format] !== 'string' || !candidate[language][format]) {
        return {language, format};
      }
    }
  }
}

export function contentPath(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || /[\\\0?#%]/.test(value) || value.split('/').some(p => !p || p === '.' || p === '..')) throw new Error(`Invalid content path: ${value}`);
  return value;
}

export function contentKeywords(metadata) {
  const {id, keywordIds = [], keywords = {}} = metadata;
  if (!Array.isArray(keywordIds) || new Set(keywordIds).size !== keywordIds.length
    || keywordIds.some(value => typeof value !== 'string' || !value.trim())
    || !keywords || typeof keywords !== 'object' || Array.isArray(keywords)) {
    throw new Error(`Invalid keyword catalogue for ${id}`);
  }
  for (const [language, labels] of Object.entries(keywords)) {
    if (!Array.isArray(labels) || labels.length !== keywordIds.length
      || labels.some(label => typeof label !== 'string' || !label.trim())) {
      throw new Error(`Invalid keyword catalogue for ${id} (${language})`);
    }
  }
  const fallback = keywords.en ?? Object.values(keywords)[0] ?? [];
  if (fallback.length !== keywordIds.length) throw new Error(`Missing keyword labels for ${id}`);
  return {keywordIds, keywords:Object.fromEntries(Object.keys(LANGUAGES).map(language => [language, keywords[language] ?? fallback]))};
}

export function validateContentBook(document) {
  if (!document || document.schemaVersion !== 2 || !/^bk-[a-z0-9]+$/.test(document.id || '') || document.metadata?.id !== document.id) throw new Error('Invalid content book identity');
  if (!document.history || document.history.bookId !== document.id || !Array.isArray(document.history.editions)) throw new Error('Invalid edition history');
  if (!document.resources || Array.isArray(document.resources) || typeof document.resources !== 'object') throw new Error('Missing book resources');
  const contentDirectory = contentPath(document.contentDirectory);
  if (!/^books\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(contentDirectory)) throw new Error('Invalid content directory');
  for (const [alias, resource] of Object.entries(document.resources)) {
    contentPath(alias); contentPath(resource);
    if (!resource.startsWith('assets/shared/') && !resource.startsWith(contentDirectory + '/')) {
      throw new Error(`Invalid book resource: ${resource}`);
    }
  }
  contentKeywords(document.metadata);
  const editions = document.metadata.editions;
  if (!editions || !Object.keys(editions).length) throw new Error('At least one book edition is required');
  for (const [language, edition] of Object.entries(editions)) {
    if (!edition?.book) throw new Error('Each edition needs a book page');
    if (!LANGUAGES[language]) throw new Error('Unsupported metadata language');
    for (const [key, value] of Object.entries(edition)) {
      contentPath(value);
      if (key !== 'book' && !document.resources[value]) throw new Error(`Unmapped edition resource: ${value}`);
    }
  }
  return document;
}
