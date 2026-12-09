import fs from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {cssReferences} from '../../scriptahub-tasks/shared/css-references.mjs';

export async function auditBookStyles({documentFile, defaults, stylesheets, local, remember}) {
  const resources = new Map(), inspected = new Set();
  async function visit(ref, owner, stylesheet) {
    const url = ref.trim();
    if ((!url || url.startsWith('#')) && !stylesheet) return;
    if (!stylesheet && /^data:(?:image\/(?:png|jpeg|gif|webp|avif|svg\+xml)|font\/(?:woff2?|ttf|otf)|application\/(?:font-woff|vnd\.ms-fontobject|x-font-(?:ttf|otf)))[;,]/i.test(url)) return;
    if (!url || /^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(url)) {
      throw Error('Generated reader CSS requires a local resource: ' + ref);
    }
    const resolved = new URL(url, pathToFileURL(owner));
    resolved.search = '';
    resolved.hash = '';
    let file;
    try {
      file = await local(fileURLToPath(resolved));
      if (!(await fs.stat(file)).isFile()) throw Error('Expected a file');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw Error('Generated reader is missing a CSS resource: ' + fileURLToPath(resolved));
    }
    if (!resources.has(file)) resources.set(file, await remember(file));
    if (stylesheet && !inspected.has(file)) {
      inspected.add(file);
      await inspect(await fs.readFile(file, 'utf8'), file);
    }
  }
  async function inspect(css, owner) {
    for (const {url, stylesheet} of cssReferences(css)) await visit(url, owner, stylesheet);
  }
  await inspect(defaults, documentFile);
  for (const stylesheet of stylesheets) await visit(stylesheet, documentFile, true);
  return [...resources].map(([file, sha256]) => ({file, sha256}));
}
