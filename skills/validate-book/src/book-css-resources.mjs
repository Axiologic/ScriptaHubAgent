import fs from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

const cssEscape = /\\(?:([0-9a-f]{1,6})(?:\r\n|[\t\n\f\r ])?|(\r\n|[\n\f\r])|(.))/gi;
function unescapeCss(value) {
  return value.replace(cssEscape, (_, hex, newline, character) => {
    if (!hex) return newline ? '' : character;
    const point = parseInt(hex, 16);
    return String.fromCodePoint(point && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? point : 0xfffd);
  });
}

// Read URL tokens and string URLs from imports and image alternatives.
// Quoted declaration values and comments outside those contexts are inert.
export function* cssReferences(css) {
  const tokens = [...css.matchAll(/\/\*[\s\S]*?\*\/|(?<string>"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')|(?<word>(?:[-\w\u0080-\uFFFF]|\\(?:[0-9a-f]{1,6}(?:\r\n|[\t\n\f\r ])?|[^\r\n\f]))+)|(?<space>\s+)|(?<punctuation>[\s\S])/gi)]
    .filter(token => !token.groups.space && !token[0].startsWith('/*'));
  const functions = [];
  let importing = false;
  for (let index = 0; index < tokens.length; index++) {
    const {word, string, punctuation} = tokens[index].groups;
    const identifier = word && unescapeCss(word).toLowerCase();
    if (punctuation === '@' && unescapeCss(tokens[index + 1]?.groups.word ?? '').toLowerCase() === 'import') {
      importing = true;
      index++;
    } else if (identifier && tokens[index + 1]?.[0] === '(') {
      index++;
      if (identifier === 'url' || identifier === 'src') {
        const parts = [];
        while (tokens[++index] && tokens[index][0] !== ')') parts.push(tokens[index][0]);
        const value = parts.join('');
        yield {url:unescapeCss(/^["']/.test(value) ? value.slice(1,-1) : value), stylesheet:importing};
        importing = false;
      } else {
        importing = false;
        functions.push(identifier);
      }
    } else if (string) {
      if (importing || ['image-set','-webkit-image-set','image'].includes(functions.at(-1))) {
        yield {url:unescapeCss(string.slice(1,-1)), stylesheet:importing};
      }
      importing = false;
    } else {
      if (punctuation === '(') functions.push(null);
      if (punctuation === ')') functions.pop();
      importing = false;
    }
  }
}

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
