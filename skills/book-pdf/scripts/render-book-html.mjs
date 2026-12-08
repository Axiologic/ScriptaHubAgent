import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {escapeHtml, inside} from '../../validate-book/src/storage.mjs';
import {openBrowser} from '../../validate-book/src/browser.mjs';
import {checkBookDocument, sanitizeBookChapters} from '../../validate-book/src/book-html-policy.mjs';
import {bookTypography} from './book-typography.mjs';

function renderBookHtml({title, language, chapters, stylesheet, boundary}) {
  if (!title?.trim() || !chapters?.trim()) throw Error('Provide the book title and the chapter HTML fragment');
  const lang = new Intl.Locale(language).toString();
  const heading = escapeHtml(title.trim());
  const customStyle = stylesheet ? `\n  <link rel="stylesheet" href="${escapeHtml(stylesheet)}">` : '';
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${heading}</title>
  <style data-scriptahub-book-typography>
${bookTypography}
  </style>${customStyle}
</head>
<body>
  <main data-reader-content>
    <h1 class="book-title">${heading}</h1>
${chapters.trim()}${boundary ? `\n    <template data-book-boundary="${boundary}"></template>` : ''}
  </main>
</body>
</html>
`;
}

export async function renderBookFile({input, output, title, language, stylesheet}) {
  const root = await fs.realpath(process.cwd());
  const directory = await fs.realpath(path.dirname(output));
  const destination = path.join(directory, path.basename(output));
  const fragment = await fs.realpath(input);
  if (!inside(root, directory) || !inside(directory, fragment) || fragment === destination
      || !/\.html?$/i.test(destination) || !/\.html?$/i.test(fragment)) {
    throw Error('Use distinct chapter and output HTML files in the same source directory of the current run');
  }

  let href;
  if (stylesheet) {
    const css = await fs.realpath(stylesheet);
    if (!inside(directory, css) || !/\.css$/i.test(css) || !(await fs.stat(css)).isFile()) {
      throw Error('Use a CSS file beside the output HTML or in its assets directory');
    }
    href = path.relative(directory, css).split(path.sep).map(segment => encodeURIComponent(segment)).join('/');
  }
  const chapters = await fs.readFile(fragment, 'utf8');
  const boundary = randomUUID();
  const draft = renderBookHtml({title, language, chapters, stylesheet:href, boundary});
  const browser = await openBrowser(process.env.VALIDATEBOOK_CHROMIUM || 'chromium-browser');
  let html;
  try {
    const cleaned = await browser.evaluate(`(${sanitizeBookChapters.toString()})(
      (${checkBookDocument.toString()})(${JSON.stringify(draft)}, ${JSON.stringify(boundary)}))`);
    html = renderBookHtml({title, language, chapters:cleaned, stylesheet:href});
    await browser.evaluate(`Boolean((${checkBookDocument.toString()})(${JSON.stringify(html)}))`);
  } finally { await browser.close(); }
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, html, {flag:'wx', mode:0o600});
    await fs.rename(temporary, destination);
  } finally { await fs.rm(temporary, {force:true}); }
}
