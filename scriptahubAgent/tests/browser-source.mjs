import { readFile } from 'node:fs/promises';

// vm.Script isolates the browser globals. Load its named ES imports with Node's
// module loader, using the same module URL as the entry point in the browser.
export async function browserSource(file, context) {
  const url = new URL('../site/assets/' + file, import.meta.url);
  let source = await readFile(url, 'utf8');
  for (const [statement, names, specifier] of source.matchAll(/^import \{([^}]+)\} from '([^']+)';/gm)) {
    const exports = await import(new URL(specifier, url));
    for (const item of names.split(',')) {
      const [name, alias = name] = item.trim().split(/\s+as\s+/);
      if (!Object.hasOwn(exports, name)) throw Error('Missing export ' + name);
      context[alias] = exports[name];
    }
    source = source.replace(statement, '');
  }
  return source.replaceAll('import.meta.url', JSON.stringify(url.href));
}
