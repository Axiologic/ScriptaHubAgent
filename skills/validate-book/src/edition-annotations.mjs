// Reader textContent and offsets exclude the same elements as the annotation UI.
export function applyReaderAnnotations(root, annotations, trackReplacements = false) {
  const replacements = new Map();
  const excluded = 'script,style,noscript,iframe,form,nav,header,footer';
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments = [];
  let length = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const excludedParent = node.parentElement.closest(excluded);
    if (!node.length || (excludedParent !== root && root.contains(excludedParent))) continue;
    segments.push({node, start:length, end:length + node.length});
    length += node.length;
  }
  const text = segments.map(segment => segment.node.data).join('');
  const ordered = [...annotations].sort((a,b) => a.start - b.start);
  for (const [index, edit] of ordered.entries()) {
    const {id, start, end, quote, prefix = '', suffix = ''} = edit;
    if (text.slice(start, end) !== quote || !text.slice(0, start).endsWith(prefix)
        || !text.slice(end).startsWith(suffix)) throw Error('Approved passage differs from the baseline: ' + id);
    if (index && start < ordered[index - 1].end) throw Error('Approved passages overlap: ' + id);
  }

  for (const edit of ordered.reverse()) {
    let low = 0, high = segments.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (segments[middle].end <= edit.start) low = middle + 1;
      else high = middle;
    }
    // Keep the original elements, IDs and assets. Insert plain text at the
    // first selected position and remove only the selected characters.
    for (let index = low; index < segments.length && segments[index].start < edit.end; index++) {
      const {node, start, end} = segments[index];
      const from = Math.max(start, edit.start);
      const to = Math.min(end, edit.end);
      const replacement = index === low ? edit.replacement : '';
      node.replaceData(from - start, to - from, replacement);
      if (trackReplacements) {
        const ranges = replacements.get(node) ?? [];
        const shift = replacement.length - (to - from);
        // Edits are applied right to left, so the existing ranges move together.
        for (const range of ranges) {
          range.start += shift;
          range.end += shift;
        }
        if (replacement.length) ranges.push({start: from - start, end: from - start + replacement.length});
        if (ranges.length) replacements.set(node, ranges);
      }
    }
  }
  return replacements;
}
