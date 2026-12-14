// Imported catalogue readers link back to the application's standalone reader.
// Only recognise its two exact names when the URL climbs out of the content root.
export function applicationReaderAsset(document, reference) {
  const parts = document.split('/');
  const books = parts.indexOf('books', parts.includes('tasks') && parts.includes('package') ? parts.indexOf('package') + 1 : 0);
  if (books === -1 || books >= parts.length - 2 || !/\.html?$/i.test(parts.at(-1))) return null;
  const match = /^((?:\.\.\/)+)reader\/(standalone\.(?:css|js))(?:[?#].*)?$/.exec(reference.trim());
  return match && match[1].length / 3 > parts.length - books - 1 ? match[2] : null;
}
