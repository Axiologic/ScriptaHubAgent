// No application or DOM dependencies. Dictionaries are loaded by the pages using them.
export function createI18n(languages, fallback = languages[0]) {
  const columns = new Map(languages.map((code, index) => [code, index]));
  if (!columns.has(fallback) || columns.size !== languages.length) throw Error('Invalid language list');

  function resolve(...choices) {
    for (const choice of choices) {
      const code = String(choice || '').toLowerCase().split('-')[0];
      if (columns.has(code)) return code;
    }
    return fallback;
  }

  function translate(messages, language, key, values = {}) {
    const row = messages.get(key);
    if (!row) return key;
    const template = row[columns.get(resolve(language))] ?? row[columns.get(fallback)];
    return template.replace(/\{(\w+)\}/g, (_, name) => Object.hasOwn(values, name) ? String(values[name] ?? '') : '');
  }

  function dictionary(rows) {
    const messages = new Map(rows.map(row => [row[0], row]));
    return (language, key, values) => translate(messages, language, key, values);
  }

  function plural(language, count, forms) {
    return forms[new Intl.PluralRules(resolve(language)).select(count)] ?? forms.other;
  }

  function render(root, attribute, translateKey) {
    for (const node of root.querySelectorAll('[' + attribute + ']')) {
      node.textContent = translateKey(node.getAttribute(attribute));
    }
  }

  function formatter(Type) {
    const cache = new Map();
    return (language, options) => {
      const locale = resolve(language);
      const key = JSON.stringify([locale, options]);
      if (!cache.has(key)) cache.set(key, new Type(locale, options));
      return cache.get(key);
    };
  }

  const dates = formatter(Intl.DateTimeFormat);
  function date(language, value, options) {
    if (value == null || value === '') return '';
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? dates(language, options).format(instant) : '';
  }

  return { resolve, dictionary, translate, plural, render, date, numbers: formatter(Intl.NumberFormat) };
}
