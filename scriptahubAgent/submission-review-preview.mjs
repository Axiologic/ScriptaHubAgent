import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { prepareReviewUnits } from './content-moderation.mjs';

export async function attachmentPreview({ dataDir, directory, record, index, unit, prepare = prepareReviewUnits }) {
  const attachment = record.files[index];
  if (!attachment || path.basename(attachment.name) !== attachment.name) return null;
  const target = path.join(directory, 'review-preview-' + index);
  const numberOfUnits = path.join(target, 'count');
  let count = await fs.readFile(numberOfUnits, 'utf8').then(Number, error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (count === null) {
    const bytes = await fs.readFile(path.join(directory, attachment.name));
    if (createHash('sha256').update(bytes).digest('hex') !== attachment.sha256) throw Error('Attachment changed after verification');
    const staging = await fs.mkdtemp(path.join(directory, '.review-preview-'));
    try {
      const result = await prepare({
        taskId: record.id, dataDir,
        consumeUnits(units) {
          let count = 0;
          for (const { text, image } of units) {
            writeFileSync(path.join(staging, String(count++)), JSON.stringify({
              text, ...(image && { image: image.toString('base64') }),
            }), { mode: 0o600 });
          }
          return count;
        },
      }, [{ path: 'attachment' + path.extname(attachment.name), bytes }]);
      count = result.review;
      if (!Number.isSafeInteger(count) || count < 1) {
        throw Object.assign(Error('The attachment cannot be previewed.'), { status: 422 });
      }
      await fs.writeFile(path.join(staging, 'count'), String(count), { mode: 0o600 });
      await fs.rename(staging, target);
    } finally { await fs.rm(staging, { recursive: true, force: true }); }
  }
  if (unit >= count) return null;
  const preview = JSON.parse(await fs.readFile(path.join(target, String(unit)), 'utf8'));
  return { ...preview, unit, count };
}
