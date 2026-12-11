import { documentExtensions, documentFormatMessage } from './submission-policy.js';

const signatures = {
  '.pdf': [[0, [37, 80, 68, 70, 45]]],
  '.docx': [[0, [80, 75, 3, 4]]],
  '.png': [[0, [137, 80, 78, 71, 13, 10, 26, 10]]],
  '.jpg': [[0, [255, 216, 255]]],
  '.webp': [[0, [82, 73, 70, 70]], [8, [87, 69, 66, 80]]],
};

export function fileFormat(filename, bytes, cover = false) {
  const extension = /\.[^.]+$/.exec(filename)?.[0].toLowerCase().replace(/^\.jpeg$/, '.jpg');
  const formats = cover ? ['.png', '.jpg', '.webp'] : documentExtensions;
  if (formats.includes(extension) && signatures[extension].every(([offset, signature]) =>
    signature.every((byte, index) => bytes[offset + index] === byte))) return extension;
  const message = cover ? 'Choose a valid PNG, JPG or WebP cover image.' : documentFormatMessage;
  throw new Error(message + ' (' + filename + ')');
}

export async function inspectFileHeader(file, cover = false) {
  return fileFormat(file.name, new Uint8Array(await file.slice(0, 12).arrayBuffer()), cover);
}

export function inspectFormText(values) {
  // Free-form fields are plain text. Ordinary code examples and punctuation are valid.
  for (const [field, value] of Object.entries(values || {})) {
    if (typeof value !== 'string') continue;
    if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/u.test(value)) {
      throw new Error('Remove unsupported control characters from the field: ' + field);
    }
  }
}
