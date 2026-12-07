import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

const origin = 'https://scriptahub.invalid';
export const isVersionedAsset = name => /^(?:assets|reader)\/.*\.(?:css|m?js)$/.test(name);

export function createAssetVersions(root, liveRoot) {
  const versions = new Map();
  function asset(relative) {
    if (liveRoot || !isVersionedAsset(relative)) return null;
    if (versions.has(relative)) return versions.get(relative);
    try {
      const file = realpathSync(path.join(root, relative));
      if (!file.startsWith(root + path.sep)) return null;
      const bytes = readFileSync(file);
      const value = { hash: createHash('sha256').update(bytes).digest('hex'), bytes };
      versions.set(relative, value);
      return value;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }
  }

  function linkVersions(html, relative) {
    return html.replace(/(<(?:script|link)\b[^>]*?\b(?:src|href)=")([^"]+)(")/gi, (match, start, href, end) => {
      if (/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(href)) return match;
      const resolved = new URL(href, `${origin}/${relative}`);
      const hash = asset(resolved.pathname.slice(1))?.hash;
      if (!hash) return match;
      resolved.searchParams.set('v', hash);
      return start + href.split(/[?#]/, 1)[0] + resolved.search.replace(/&/g, '&amp;') + resolved.hash + end;
    });
  }

  return { asset, linkVersions };
}
