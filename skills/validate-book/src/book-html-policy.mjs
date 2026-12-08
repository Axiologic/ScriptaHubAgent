// Runs in Chromium with page scripts and network requests disabled.
export function checkBookDocument(html, boundary = null) {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const root = document.body.firstElementChild;
  const roots = document.querySelectorAll('main');
  const extraContent = [...document.body.childNodes].some(node =>
    (node.nodeType === Node.ELEMENT_NODE && node !== root)
    || (node.nodeType === Node.TEXT_NODE && node.textContent.trim()));
  if (roots.length !== 1 || root !== roots[0] || !root.hasAttribute('data-reader-content')
      || !root.firstElementChild?.matches('h1.book-title') || extraContent
      || (boundary && root.lastElementChild?.getAttribute('data-book-boundary') !== boundary)) {
    throw Error('All chapters must remain inside the single main[data-reader-content] element. Correct the chapter fragment.');
  }
  return root;
}

// Rebuild the model fragment with only passive book elements and attributes.
export function sanitizeBookChapters(root, verifyOnly = false) {
  const document = root.ownerDocument;
  const safe = document.createElement('template');
  const tags = new Set(('section article div header footer nav h2 h3 h4 h5 h6 p br hr span strong b em i u s small mark ' +
    'sup sub abbr bdi bdo wbr cite q blockquote pre code kbd samp ol ul li dl dt dd figure figcaption picture img source ' +
    'a table caption colgroup col thead tbody tfoot tr th td time ruby rp rt').split(' '));
  const drop = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'textarea', 'select']);
  const global = new Set(['id', 'class', 'lang', 'dir', 'title', 'role', 'hidden']);
  const attributes = {
    a:['href','hreflang'], img:['src','srcset','sizes','alt','width','height','loading'],
    source:['srcset','sizes','media','type','width','height'],
    td:['colspan','rowspan','headers'], th:['colspan','rowspan','scope','headers','abbr'],
    col:['span'], colgroup:['span'], ol:['start','reversed','type'], li:['value'], time:['datetime'],
  };
  const raster = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=]+$/i;
  function localUrl(value) {
    return Boolean(value) && !/[\u0000-\u0020\u007f\\]/.test(value)
      && !value.startsWith('/') && !/^[^/?#]*:/.test(value);
  }
  function keepAttribute(tag, name, value) {
    if (global.has(name) || /^aria-[a-z-]+$/.test(name)) return true;
    if (!attributes[tag]?.includes(name)) return false;
    if (name === 'src') return raster.test(value) || localUrl(value);
    if (name === 'srcset') {
      return value.split(',').every(candidate => {
        const [url, descriptor, ...extra] = candidate.trim().split(/\s+/);
        return localUrl(url) && !extra.length && (!descriptor || /^(?:\d+w|\d+(?:\.\d+)?x)$/.test(descriptor));
      });
    }
    if (name === 'href') return localUrl(value) || /^(?:https?:\/\/|mailto:|tel:)[^\s]+$/i.test(value);
    return true;
  }
  function append(source, target) {
    if (source.nodeType === Node.TEXT_NODE) {
      if (!verifyOnly) target.append(source.textContent);
      return;
    }
    if (source.nodeType !== Node.ELEMENT_NODE) return;
    const tag = source.localName;
    const html = source.namespaceURI === 'http://www.w3.org/1999/xhtml';
    if (verifyOnly && (!html || !tags.has(tag))) throw Error('Generated HTML has a disallowed element: ' + tag);
    if (!html || drop.has(tag)) return;
    let parent = target;
    if (tags.has(tag)) {
      if (!verifyOnly) parent = document.createElement(tag);
      for (const {name, value} of source.attributes) {
        if (keepAttribute(tag, name, value)) {
          if (!verifyOnly) parent.setAttribute(name, value);
        } else if (verifyOnly) throw Error('Generated HTML has a disallowed attribute: ' + tag + ' ' + name);
      }
      if (!verifyOnly) target.append(parent);
    }
    for (const child of source.childNodes) append(child, parent);
  }
  // The title and the temporary boundary are controlled by the template.
  for (const child of [...root.childNodes]) {
    if (child === root.firstElementChild || (!verifyOnly && child === root.lastElementChild)) continue;
    append(child, safe.content);
  }
  if (verifyOnly) return;
  if (!safe.content.textContent.trim() && !safe.content.querySelector('img[src]')) {
    throw Error('The chapter fragment has no readable content after sanitization');
  }
  return safe.innerHTML.trim();
}

export function inspectGeneratedBook(root, inspectChapters) {
  const {head, body, documentElement} = root.ownerDocument;
  const title = root.firstElementChild;
  const attributes = (node, allowed) => {
    for (const {name} of node.attributes) {
      if (!allowed.includes(name)) throw Error('Generated HTML has a disallowed attribute: ' + node.localName + ' ' + name);
    }
  };
  attributes(documentElement, ['lang', 'dir']);
  attributes(head, []);
  attributes(body, []);
  attributes(root, ['data-reader-content']);
  attributes(title, ['class']);
  if (title.children.length) throw Error('Generated book title must be plain text');

  let defaults = '';
  const stylesheets = [];
  for (const element of head.children) {
    const tag = element.localName;
    if (tag === 'title' && !element.children.length) attributes(element, []);
    else if (tag === 'meta' && element.hasAttribute('charset')) attributes(element, ['charset']);
    else if (tag === 'meta' && /^(?:viewport|translation-(?:generator|source-language|target-language|source-sha256))$/.test(element.name)) {
      attributes(element, ['name','content']);
    } else if (tag === 'style' && element.hasAttribute('data-scriptahub-book-typography') && !defaults) {
      attributes(element, ['data-scriptahub-book-typography']);
      defaults = element.textContent;
    } else if (tag === 'link' && element.rel === 'stylesheet' && element.getAttribute('href')) {
      attributes(element, ['rel','href']);
      stylesheets.push(element.getAttribute('href'));
    } else throw Error('Generated HTML has a disallowed head element: ' + tag);
  }
  if (!defaults.trim()) throw Error('Generated HTML is missing its template stylesheet');
  inspectChapters(root, true);
  return {stylesheets, defaults};
}
