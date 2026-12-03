export const artworkFields = {cover:'coverUrl', thumbnail:'thumbnailUrl'};
export const artworkPath = value => typeof value === 'string'
  && /\.(?:svg|webp|png|jpe?g)$/i.test(value)
  && value.split('/').every(part => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part));

export function artworkRequirement(task) {
  const cover = task.type === 'scriptahub.edit' ? task.editionCover : task.files?.find(file => file.role === 'cover');
  return {
    required: task.type === 'scriptahub.edit' || Boolean(cover) || ['generate','upload'].includes(task.values?.coverMode),
    sourceHash: cover?.sha256,
    exportCover: task.type === 'scriptahub.edit' && Boolean(cover)
  };
}
