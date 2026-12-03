export function creditedEditions(book) {
  return (book.contributions || []).filter(edition => edition.entries?.length);
}

export async function revealCollaboratorManagement(link, siteRoot, bookId, language) {
  const context = new URL('api/dashboard/book-context', siteRoot);
  context.searchParams.set('bookId', bookId);
  try {
    const response = await fetch(context, { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
    if (!response.ok || (await response.json()).canManageBook !== true) return;
    const destination = new URL('account/dashboard.html', siteRoot);
    destination.search = new URLSearchParams({ tab:'books', book:bookId, dialog:'collaborators', lang:language });
    link.href = destination.href;
    link.hidden = false;
  } catch {
    // Keep management hidden while permissions are unavailable.
  }
}
