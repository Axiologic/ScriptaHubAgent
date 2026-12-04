import {access} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {publicationTarget} from './publication-policy.mjs';
import {publishedFileUrl, responseText} from './published-content.mjs';
import {RUNTIME_PATH} from './processing-source.mjs';

export function exactPassage(text, item) {
  const {quote, prefix = '', suffix = ''} = item;
  if (!quote) return null;
  let match = null;
  for (let start = text.indexOf(quote); start !== -1; start = text.indexOf(quote,start + 1)) {
    const end = start + quote.length;
    if (text.slice(Math.max(0,start - prefix.length),start) !== prefix || text.slice(end,end + suffix.length) !== suffix) continue;
    if (match) return null;
    match = {start,end};
  }
  return match;
}

function readerText(html) {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const root = document.querySelector('[data-reader-content], article, main, .edition-reading') || document.body;
  root.querySelectorAll('script, style, noscript, iframe, form, nav, header, footer').forEach(node => node.remove());
  return root.textContent;
}

export async function publishedEditionReaders(publication, bookId, languages, fetchImpl = fetch) {
  const unavailable = () => Object.assign(new Error('The published edition could not be verified. Try again.'), {status:503});
  const {commit} = publication?.receipt ?? {};
  const {catalogue,branch} = publication?.manifest ?? {};
  if (!/^[a-f0-9]{40}$/.test(commit || '') || !catalogue || !branch) throw unavailable();
  const target = publicationTarget(catalogue,branch);
  const repository = new URL(target.remote).pathname.slice(1,-4);
  const base = `https://raw.githubusercontent.com/${repository}/${commit}/`;
  const read = async file => {
    const response = await fetchImpl(publishedFileUrl(base,file), {redirect:'error',signal:AbortSignal.timeout(30000)});
    if (!response.ok) {
      await response.body?.cancel();
      throw unavailable();
    }
    return responseText(response,32 * 1024 * 1024);
  };
  const index = JSON.parse(await read(target.collection));
  const book = index.books.find(item => item.id === bookId);
  if (!book) throw unavailable();
  const modern = index.schemaVersion === 2;
  let document;
  if (modern) {
    const metadata = await read(target.root + book.path);
    if (createHash('sha256').update(metadata).digest('hex') !== book.sha256) throw unavailable();
    document = JSON.parse(metadata);
  }
  const metadata = document?.metadata ?? book;
  const editionId = metadata.currentEdition || document?.history.currentEdition || 'edition-1';
  const readers = new Map();
  let browser;
  try {
    for (const language of languages) {
      const reader = metadata.editions?.[language]?.fullContent;
      const resource = reader && (modern ? document.resources[reader] : reader);
      if (!resource) continue;
      const html = await read(target.root + resource);
      if (!browser) {
        const installed = `${RUNTIME_PATH}/skills/validate-book/src/browser.mjs`;
        const browserModule = await access(installed).then(() => pathToFileURL(installed),
          () => new URL('../skills/validate-book/src/browser.mjs',import.meta.url));
        const {openBrowser} = await import(browserModule.href);
        browser = await openBrowser(process.env.VALIDATEBOOK_CHROMIUM || 'chromium-browser');
      }
      readers.set(language,{edition:`${bookId}:${editionId}:${language}:read`,
        path:'../' + (modern ? document.legacyDirectory + '/' + reader : reader),
        text:await browser.evaluate(`(${readerText.toString()})(${JSON.stringify(html)})`)});
    }
    return readers;
  } finally {
    await browser?.close();
  }
}
