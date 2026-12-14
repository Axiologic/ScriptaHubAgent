import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { applicationReaderAsset } from '../../scriptahub-tasks/shared/reader-assets.mjs';

const deployed = new URL('../../../reader/standalone.css', import.meta.url);
const checkout = new URL('../../../scriptahubAgent/site/reader/standalone.css', import.meta.url);

export async function applyApplicationReaderStyle(browser, document) {
  const links = await browser.evaluate(`[...document.querySelectorAll('link[rel~="stylesheet"][href]')]
    .map(link => link.getAttribute('href'))`);
  const selected = links.filter(href => applicationReaderAsset(document, href) === 'standalone.css');
  if (!selected.length) return null;

  let file = deployed, css;
  try { css = await fs.readFile(file, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    file = checkout;
    css = await fs.readFile(file, 'utf8');
  }
  const urls = await browser.evaluate(`(() => {
    const references = ${JSON.stringify(selected)}, css = ${JSON.stringify(css)}, replaced = [];
    for (const link of document.querySelectorAll('link[rel~="stylesheet"][href]')) {
      if (!references.includes(link.getAttribute('href'))) continue;
      const style = document.createElement('style');
      style.media = link.media;
      style.textContent = css;
      replaced.push(link.href);
      link.replaceWith(style);
      if (!style.sheet) throw Error('The application reader stylesheet could not be applied');
      style.sheet.disabled = link.disabled;
    }
    return replaced;
  })()`);
  return { file:fileURLToPath(file), urls };
}
